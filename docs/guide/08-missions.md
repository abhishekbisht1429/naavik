# Running missions: here, over SSH, or on a cluster

The launcher (`naavik`) runs a **mission**: a mission file and every **launch** of it, each a set
of experiments, launched on a **host**: this machine, a machine you reach
over SSH, or a Slurm cluster. A mission file groups its experiments into
**jobs** (experiments that need the same allocation, GPUs and time, run as one scheduler job:
one runner of naavik's builtin scheduler, or a Slurm job array); a job's **recipes** say which
experiments to make; each **experiment** is one session, run by the engine
on a single node (with DDP inside the node if configured). Everything is decided on your
workstation; the host only checks and executes. The same mission file runs
on every host -- pick one with `--host` -- unless a job gives
`scheduler_options`, which tie it to that scheduler (see
[the mission file](#2-the-mission-file-committed)).

```bash
pip install naavik
naavik validate missions/sweep.yaml
naavik render   missions/sweep.yaml --output /tmp/preview
naavik launch   missions/sweep.yaml
naavik launch --session configs/model/base.yaml   # one session file as a launch of one experiment, followed
naavik launches --live        # all your launches and what they are doing
naavik status   <launch-id>   # one launch, experiment by experiment
naavik resume   <launch-id>   # continue unfinished experiments from their checkpoints
naavik fetch    <launch-id>   # download results, logs, latest checkpoints
naavik logs     <launch-id>  <experiment> --follow   # an experiment's log
naavik events   <launch-id>  <experiment> --follow   # its session's events
naavik cancel   <launch-id>  [--experiment <name>]   # stop jobs, or some experiments
```

Every key is described in the references for [the hosts
file](../reference/hosts-file.md) and for [mission files and the project
file](../reference/mission-files.md).

**Earlier names still work.** `naavik` (also `navik`) is installed with the
package; `python -m naavik.hpc <command>` runs the same
commands. Files and flags written with earlier names (`hpc.yaml` or
`targets.yaml`, `--target`, `submit`, `batches`, a mission file's `groups`,
`matrix`, ...) are still read; each launch warns once and lists every
`old -> new` to rename by hand ([earlier names](../reference/earlier-names.md)).
A mission file was called an *experiment file*, and before that a
*manifest*; checkpoints have a `manifest.json` of their own, which is a
different thing.

Launches always run one exact tree. By default it is a commit you made, so
uncommitted or untracked files are an error; with `code_to_run:
{working_tree: {}}` it is your working tree as it is (see
[Uncommitted work](#uncommitted-work-code_to_run-working_tree)).

For a first run on Big Red 200, follow the staged checklist in
[First runs on Big Red 200](09-big-red-200.md).

## 1. The hosts file (your machines, on your machine)

`~/.config/naavik/hosts.yaml` (or `--hosts-file PATH`) holds
everything specific to the machines you run on, so the committed mission
file runs unchanged on any host whose scheduler its jobs accept. Pick a host
with `--host NAME`, else `default_host`. The same file tells `naavik launch --session`
and `naavik runs sync` where your hosts are. Every key is described in the
[hosts file reference](../reference/hosts-file.md).

The smallest hosts file runs missions on this machine, in the environment
that runs `naavik`:

```yaml
default_host: here
hosts:
  here:
    connection: local
    scheduler: {builtin: {}}   # gpus: all, the default: any free GPU of the machine
    missions_directory: /data/me/naavik/missions
    datasets_directory: /data/me/naavik/datasets
    python_environment: {existing: {path: /data/me/envs/training}}
```

### Hosts: this machine, an SSH machine, or a cluster

A host says how it is reached and what schedules the jobs there:

```yaml
default_host: here
hosts:
  here:                          # this machine
    connection: local
    scheduler: {builtin: {gpus: 4}}   # at most 4 GPUs at once, whichever are free
    missions_directory: /data/me/naavik/missions
    datasets_directory: /data/me/naavik/datasets
    python_environment: {existing: {path: /data/me/envs/training}}   # e.g. the IDE's interpreter's
  gpubox:                        # a machine reached over SSH
    connection: {ssh: gpubox}
    scheduler: {builtin: {gpus: [0, 1, 2, 3]}}   # only these GPUs
    missions_directory: /data/me/missions
    datasets_directory: /data/me/datasets
    python_environment: {existing: {path: /opt/envs/train}}
  bigred200:                     # a Slurm cluster
    connection: {ssh: bigred200}  # an alias from ~/.ssh/config
    scheduler:
      slurm:
        sbatch_options: {account: r00000}
        partitions: {gpu_jobs: gpu, cpu_jobs: general}
        max_array_size: 1000      # the site's MaxArraySize
    missions_directory: /scratch/me/missions
    datasets_directory: /scratch/me/datasets
    shell_commands_before:        # shell lines, per phase
      everything: ["module load python/3.12"]
    python_environment:
      venv:                       # a managed environment from the site's Python
        directory: /scratch/me/envs
        base_python: {on_host: {identity: ...}}   # printed by show-site-interpreter (below)
        build_on: login_node      # when compute nodes lack internet
```

[First runs on Big Red 200](09-big-red-200.md) walks through a complete
cluster host.

- **How it is reached:** `connection: {ssh: ...}` (over SSH and rsync) or
  `connection: local` (this machine: no `ssh` or `rsync` needed, nothing is
  copied to fetch).
- **What runs the jobs:** `slurm`, or `builtin` for a machine
  without a scheduler. With `builtin`, each job is a small runner process
  started detached on the host (it outlives your SSH connection), and it is
  the scheduler: it runs a job's experiments at most
  `max_parallel_experiments` at a time, gives each the GPUs its mission file
  asks for (`per_experiment.gpus`) when they are free, sends the same early
  stop signal before the walltime that Slurm does, and kills an experiment
  at the walltime. Without a walltime an experiment runs until it ends.
- **The GPU pool:** `scheduler.builtin.gpus` is `all` (the default: any free GPU of
  the machine), a count (`4`: any 4 at once, whichever are free), or a list
  of indices (only those). It is also the limit on GPUs in use at once by
  all your experiments on the machine. A job asking for more than the pool
  allows is refused before staging. While an experiment waits for GPUs,
  `naavik status` and `naavik launch --session` (following it) say why: `waiting for GPUs: needs 4; 2
  free now (limit 4; 2 held by your experiments)`.
- **GPUs on a builtin host:** an experiment sees only its own GPUs
  (`CUDA_VISIBLE_DEVICES` holds their UUIDs, numbered from 0 inside the
  experiment, so use `device: cuda` in the config); an experiment of a job
  without GPUs sees none. The pool's GPUs are shared by every launch on the
  machine and never given to two experiments at once. With `when_gpus_busy:
  wait` (default) a GPU someone else is using is skipped until it is free:
  one with a compute process `nvidia-smi` lists, or with memory in use
  (other containers' processes are not listed, but their memory is);
  `when_gpus_busy: use_anyway` ignores other users.
- **What a host is doing (`naavik hosts`):** `naavik hosts` lists the hosts
  of your hosts file; `naavik hosts HOST` shows what that host is doing for
  you now: each GPU with its memory and who holds it (which of your
  experiments, linked to its launch; `busy outside naavik` for anything
  your runners did not start, whose processes are never named), the pool
  and limit, and your queued and running jobs with why those waiting wait.
  A Slurm host lists your jobs only (a cluster's GPUs are not yours to
  list), each pending one with Slurm's own reason (`waiting in the queue:
  Resources`), which `naavik status` now shows too. The control room's
  Hosts window shows the same of the host chosen in it, refreshed while it is open.
- **Never limited by `builtin`:** CPUs and memory. `per_experiment.cpus`,
  `memory`, and `walltime` may be left out for a builtin host (no limit);
  given, `cpus` and `memory` are recorded, with a note saying so. A Slurm
  host requires all three.
- **Before staging,** `launch` checks the host: `python3` 3.8 or newer for
  the runner and, when a job asks for GPUs or the pool lists indices,
  `nvidia-smi`, the listed GPUs, and enough GPUs for the largest request.

SSH uses your own OpenSSH configuration, agent, and control connections; no
credentials are stored and MFA is never automated (`BatchMode=yes` fails fast
instead of prompting). Open a control connection first if your site needs MFA.
For a host whose configuration sets no control connection (`ControlPath`),
naavik opens one itself, and every command to that host shares it instead of
logging in again (closed when its process exits, or after 10 minutes unused;
if it cannot be opened, each command logs in as before). While `naavik bridge`
runs, other naavik commands on the same machine (`naavik status`, a launch from
the terminal) use the bridge's connection to a host instead of logging in: the
bridge records its connections folder in `~/.local/state/naavik/ssh/connections.json`,
and a command uses it only when that record is from this machine and boot, the
bridge is still running, and the folder is a private one of yours; otherwise it
opens its own. When the bridge stops, commands already running through its
connection finish.
Where the configuration sets no `ConnectTimeout` or `ServerAliveInterval`, a
host that does not answer fails after 15 seconds instead of waiting.

For a managed environment built from the host's own Python
(`base_python: {on_host: ...}`), record that interpreter's identity once and
paste the output into the host:

```bash
naavik show-site-interpreter
```

If the site later changes its Python, `launch` stops with the new block to
paste; the new identity gives a new, separate environment.

Results, logs, `status`, `resume`, `cancel`, and `fetch` are the same on
every host. A launch that ran on this machine is already here: `fetch`
prints its directory (`--dest` copies it).

A launch made with `connection: local` records this machine's hostname. A new
container has another hostname; where it uses the same volume at the same
path, the launch is still here: its directory names it (`plan.json`), so its
results and checkpoints are read as before, and the recorded hostname is only
shown as where it ran. A directory that is gone, or that does not name the
launch, is not read, and the error says which. Only files can be told this
way: the jobs of the earlier container are not seen from the new one, so do
not resume a launch here while that container still runs it.

### Uncommitted work: `code_to_run: working_tree`

With `code_to_run: {working_tree: {}}` in the project or mission file,
`validate`, `render`, and `launch` take your working tree as it is: tracked changes, and untracked
files that `.gitignore` does not exclude (the mission file and configs too).
They become a commit on HEAD, made with a temporary index, so your index,
branch, and files are untouched; the same tree on the same HEAD always gives
the same commit. Before confirming, `launch` prints `note: snapshot of the
working tree on <HEAD>: N modified, M untracked file(s)`.

`--code-from working_tree` on `validate`, `render` or `launch` does the same
for that command whatever `code_to_run` says, and `--code-from commit` runs
the commit of a project that takes the working tree. Every launch prints
which code runs and who says so.

`launch` keeps the commit as `refs/naavik/snapshots/<launch-id>`, so what
ran stays in your repository: `git diff <HEAD> refs/naavik/snapshots/<launch-id>`.
`validate` and `render` keep nothing. Plans, receipts, and experiment
records carry `base_sha` (the HEAD it was taken on) besides `sha`.

Refused, with the reason: untracked files above
`code_to_run.working_tree.untracked_limit` (default `50M`; the error names the largest,
so a stray dataset never goes into Git), and changed submodules.

## 2. The mission file (committed)

A mission file belongs to a [campaign](../concepts/campaigns.md) and runs
only that campaign's sessions (and what they include from the repository's
shared components): `naavik campaigns new-mission NAME --session PATH...`
writes one in the campaign's `missions/`, and the control room's **New
mission** on a campaign's page starts one from its sessions: its one job
is `job_0` (a job added in the builder takes the next, `job_1`, ...). In a
repository made before campaigns, mission files outside campaigns run
sessions outside them, as before.

```yaml
format_version: 1
name: vit-fine-tuning
code_to_run: {commit: {ref: HEAD, transfer: git_bundle}}   # or working_tree
code:
  framework_from: installed             # this_repository when this repo *is* naavik
  python_paths: ["."]                   # PYTHONPATH entries in the checkout
python_packages:
  requirements_file: requirements/missions.txt   # fully pinned (see section 4)
  python_version: "3.12"
base:
  config_file: configs/fine-tuning.yaml   # one session per file
jobs:
  probes:
    per_experiment: {walltime: "02:00:00", gpus: 1, cpus: 8, memory: 64G}
    max_parallel_experiments: 4
    recipes:
      - name: frozen-backbone
        overrides:
          - {component: backbone_with_head, path: frozen, value: ["module.*"]}
        vary:
          - {component: optimizer, path: optimizer.kwargs.lr, values: [0.001, 0.0001]}
          - {path: session_config.rng_seed, values: [41, 42]}
```

- An address is `{component?, path}`: a component's entry wherever it is
  listed (top level or a `resources`/`hooks`/`steps` group), or a path in the
  session. Use a list path when a key contains a dot.
- Each experiment is: the base config, then the recipe's `overrides`, then
  one combination of its `vary` values (the last entry varies fastest). The
  example gives four experiments, `probes/frozen-backbone/000` to `003`.
- To run only some of the combinations, give the recipe `selection_rules`.
  A rule names settings of `vary` (`component:path`, as `--override` writes
  them) and the value each has:

  ```yaml
  vary:
    - {component: optimizer, path: optimizer.kwargs.lr, values: [0.001, 0.0001]}
    - {path: session_config.rng_seed, values: [41, 42]}
  selection_rules:
    skip_combinations_with:      # all but this one: three experiments
      - {optimizer:optimizer.kwargs.lr: 0.001, session_config.rng_seed: 42}
  ```

  `select_only_with` does the reverse: only what matches one of its rules
  runs. With both, a combination must be selected and not skipped. A rule
  that names a setting or value `vary` does not have is refused before
  launch ([every rule](../reference/mission-files.md#selection_rules)).
- A recipe may have its own session config, for a change of structure
  (other components or wiring) rather than of values:
  `{name: attnpool, config_file: configs/model/vit-attnpool.yaml, vary: [...]}`.
  Its overrides and `vary` are checked against its own session. When any recipe sets `config_file:`, every
  experiment records the file it was made from, and `summarize` compares it
  as `config`, so two structures are never one seed group.
- To compare several structures on the same sweep, one recipe can list them:
  `config_files: [configs/model/vit-base.yaml, configs/model/vit-attnpool.yaml]`.
  Each file gets every combination of the recipe's `vary` values (the file
  is the slower axis), and its `overrides` and `vary` are checked against
  every file; an error ends with `(in <file>)`. With three files and the
  four combinations above, the recipe is twelve experiments. `status`
  shows each experiment's file.
- `per_experiment` resources are portable; partitions, QoS, and account come
  from the host. Scheduler-specific options go under `scheduler_options:
  {slurm: {...}}`; they tie the job to that scheduler, so validation refuses
  the job on a host with another one (the `builtin` scheduler takes no
  options at all).
- `ddp.world_size` must be set explicitly: with `nccl` it must equal `gpus`;
  with `gloo` it must fit in `cpus`.
- `base.engine_options` accepts `--heartbeat-timeout`,
  `--stop-sync-grace-period`, `--stop-sync-poll-interval`, and
  `--process_timeout_on_join`; config changes belong in overrides.
- `note` (optional) says why the mission runs; it is kept in the receipt and
  in each experiment's run record.

### Building a mission file in the control room

`naavik bridge`'s **Missions** page (`/missions`) lists the repository's
mission files, each with how many launches it has and its newest: the
regular ones, and the **generated** ones (marked so: a session file
launched by itself from here, named by its path); the files launches were
made from that are no longer in the repository; and, under **New from a
session file**, its session files. The **All launches** window (on the right
edge) and page (`/launches`) list every launch. Each launch shows at once as
last observed (see `--live` below); while a launches view is open (these,
a campaign's **Launches** tab, a mission's page, or a graph with launches:
Home's, the map, a page's own), the bridge asks every
host at once about its launches that are not final, every 10 seconds (a host
that cannot be read: after 1, 2, 5, then every 10 minutes), and each launch is
shown afresh as its host answers; until then it says how long ago it was
seen, with a spinner. The bridge stops asking 30 seconds after the last view
closes. `GET /api/v1/launch-states/events` says each time a host was asked
about which launches (`launch.states_observed`, `launch.observing_failed`);
`GET /api/v1/missions` then gives each as last observed (`observed_at`,
`state_is_final`), asking no host. A campaign's **New mission** asks for the session to start
from in a picker: the session types on the left (each with how many sessions match), that type's
sessions as cards under their folders (from the campaign's folder), pinned ones first, and on the right
the one chosen (its path, when it changed, its components, the missions that run it). The search
looks through every type by name or folder; the arrow keys move the choice, Enter or a double-click
takes it. A session's **New mission from it** starts from that session. A new mission file begins as
one job that says no resources yet (0 GPUs, no limits), one recipe running the session as it is.
Then, as forms:

- the mission's `name` and `note`;
- jobs, added, renamed and removed, each with its recipes first, then its
  **Job resources** (its `per_experiment` resources, which every experiment
  of the job gets, each its own: those the host picked requires are marked;
  a time limit is picked, or typed as days, hours and minutes), then,
  optional, `max_parallel_experiments` and `stop_grace_period`;
- each recipe's sessions: none runs the mission's base, one is written as
  its `config_file`, two or more as its `config_files`;
- recipes, added and removed, each with its `overrides` (set in each of its
  experiments) and `vary` rows (an experiment per combination of their
  values). A row's address is picked from the session's places, written as
  the mission file needs it (`{component, path}` inside a component listed
  in a group); a value is typed as JSON (`2`, `0.1`, `[1, 2]`), a plain word
  as a string (`relu`), and a vary row's values separated by commas.
  Below the vary rows, **All 9 combinations run** opens a list of them, a
  tick box each. Untick what should not run (a rule of that one combination
  is added to the recipe's `selection_rules`; ticking it again takes the rule
  out), or press **Choose only some** to start from none and tick what
  should. **Run all** removes every rule. A rule of more than one
  combination, written by hand in the file, is never changed here: what it
  drops says so, and × beside it removes it. When a vary row changes and a
  rule no longer fits it, the rule stays and says what is wrong;
- under **Advanced**, what the project file would otherwise say, each left
  blank to take the project file's value (else naavik's default): the project
  file itself; **Code to run** (`code_to_run`), asked as a launch asks it --
  the commit (which one, and whether it reaches the host as a Git bundle or
  a clone the host makes from a URL) or the working tree as a snapshot (with
  its untracked-files limit); **naavik and your code** (`code`): where
  naavik comes from and your folders on `PYTHONPATH`; **Python packages**:
  the requirements file, Python version and conda packages; **Engine
  options**, one field each; and **Data sources**, written as YAML (said
  when it does not read as YAML yet). A key a section's fields do not show
  (an earlier name, say) is shown with that section as YAML.

As typing settles, its **Preview** shows the experiments the mission would
make (**Experiments preview**, scrolling inside when it is long) on the **Preview host** and every problem, each on the row it is about (an
address the session refuses, for one). It checks the file with your files as
they are: that it is not committed yet matters only to launching it, which
its mission page does. **Create mission** writes a new mission file; for
one already written it is **Save mission** (**Save mission as** under
another path); an existing one keeps its comments and the text of what you
did not change, and is written over only when it is as you opened it.
A new mission's file follows its name until it is first written (a mission
drafted from a session starts with that session's name); once written, its
file keeps its path. Saved with a name its file does not have, while the file
still has its earlier name or its base session's, it offers **Rename the
file…** (the rename, reviewed, follows its launches) or **Keep its name**.
**Back to its mission page** (**Back to missions** for a file not saved yet)
leaves the editor.

**A mission's page.** A mission is its file and every launch of it. Opening
a mission file (the **Missions** page, `/missions`, or a campaign's
**Missions** tab, each file with how many launches it has and its newest)
shows its page, `/missions/PATH`, where nothing is compiled until asked.
While it is open it follows its launches as the launches views do: its
overview is read again when one of them is launched, resumed or stands
otherwise, and every minute while a run goes on (its scores).
It is one page: its overview (below), with the list of its launches folded
under **Mission history**, then its **Mission summary**. **New launch**, in
the header, brings the summary into view, as the ring's middle does. An
address that named a tab still opens its part: `?tab=launches` with the list
unfolded, `?tab=file` with the summary in view. A mission never launched has
no overview yet: its page is its **Launches** (none) and its summary.
Its **Mission summary** says what the file runs: its **Session file** (the
base session config), its **Jobs**, each with the resources every
experiment of it gets and, as a tree always open, the experiments its
recipes make: under each recipe the session it runs, each setting it
changes with its value, each setting it varies with its values (every
combination an experiment: `2 × 3 = 6 combinations`) and the launch whose
checkpoints it analyses; what
it runs after, and its YAML. Its header tags the file's version now (**v2 ·
current file**, or *not launched yet (edited since v2)*), with **Version
history** (each version a launch ran: when it was first launched, how many
launches ran it, its file shown or compared with the file now) and **Edit
mission**, which opens the builder above (`/missions/PATH?edit=true`).
At its end, **Preview launch** opens one box, **New launch**: the host and
the code to run; the experiments it would launch and every problem,
previewed as it opens; once the preview has no problem, the **planned
actions** (what launching would do, checked again at start); and **Launch**,
which runs it as shown, with no second box to confirm in (the commit runs
the file once it is committed, and the control room never commits; the
working tree runs it as it is, and the preview says what its snapshot takes:
see [Uncommitted work](#uncommitted-work-code_to_run-working_tree)). A
choice changed there leaves what is shown as it was, held, until **Preview
again**, which also reads the same choices anew (after a commit made in a
terminal, say). The launch is followed in the same box; closing it leaves the
launch running. Data this machine lacks is downloaded from the same box
(**Review downloads**), and the launch is planned again once it is there.
The mission's **Launches**, under **Mission history**, say of each the
version of the file it ran (v1, v2, … in the order each was first launched,
marked **current file** or **edited since**); one picked shows the file it
ran or compares it with the file now, and two picked compare their files.

**A mission's overview.** Its page draws all of a mission's
launches as one picture. A *configuration* is the settings an experiment ran
with, its seed left out; the experiments of one configuration are its runs,
whichever launch made them. **Mission history** puts each experiment at
its outcome under its launch, with the best so far as a line. The **mission
ring** puts a dot per configuration: the settings every session file shares
in the middle, a first dot per session file as written, and each further ring
one more setting changed from that file. An arrow joins two configurations
that differ the least. The ring writes no change at rest, so its text never
piles up: hover a dot and its arrows say what each changes; hover an arrow
and it lights up, its tip saying what changed and by how much the outcome
moved. An arrow's head stops short of the dot it points at, clear of the
marks round it. The path to
the best is lit in gold, the colour of its ★ best (white is the selected
one's, page-wide), its arrows pointing along it from the session file's dot
out to the best, scored or not; under the ring it is said a step a line
(*A0 → A2 · lr → 1e-4 · the step's verdict*), and a step clicked selects the
configuration it leads to. A run is read as a report reads it: one whose last
value is not a number has no score by it.

**Tree** draws the same configurations as a tree: a column per setting they
differ in, a leaf per configuration that ran, its ring at the left edge of the
scores, which stay in view as the columns scroll. A session file as written
that no experiment ran is where the ring starts from, not a leaf: a value it
leaves to the launch (`ask_at_launch`) is shown as each run was given it. A
run with no value of a setting (it ran before the setting was added, or
without its component) is under *not set* in that column.

**Add column** (the button beside a tree's headings; over a launch's and an
analysis's trees too) lists what else a tree may be split by: first the
settings varied or overridden that are no column (hidden, or given the same
value in every run), then what the runs recorded of their code, environment
and devices where they differ, then **More…**, every other setting of the
configurations, searched by name, with the value its runs share. One chosen
is the last column of that tree until its × takes it out. A column's heading,
clicked, offers its runs compared by it, its place among the columns, and to
hide it.

A component one configuration has and another lacks is one change (*the
`other_model` entry*), however many settings it brings; one that took
another's place where a binding names it (`role_bindings.model`) is one too.

**When a difference counts.** A difference is *better* only past its margin:
the noise of the difference times the 5% point of Student's t. The noise comes
from how far runs of one configuration lie apart (their seeds), pooled over
every configuration of the overview, so a pair with one run a side is judged
by what the others' seeds show; a side whose own runs lie wider apart counts
by its own. Over equal configurations about one verdict in twenty says
*better*, whatever the number of runs. When no configuration ran twice there
is no noise to judge by, and a verdict only says whose mean is ahead. Runs of
unequal length are compared at the step both reached. A verdict also says
what else may explain it: the two ran **different code** (more than one
commit: an orange mark on the arrow, and on a dot whose own runs are of
several), **a step is not the same amount of data** (the batch size or the
processes differ), **a side has failed or stopped runs** (left out of its
score), or **a side has one run** (its noise is borrowed from the others).
The ★ best is the best mean; when it is not clearly better than some others,
its panel names them. A step of the path counts as better by the same rule. **Outcome** picks what scores the dots (a tag of
its sessions, the last value or the best, which way is better), and **Graph
| Tree** draws the same configurations as a tree: its thick branch leads to the
selected configuration (white; gold when that is the best), wherever on the page
it was selected, and the tree scrolls to it. Clicking a dot shows that
configuration: its score, what differs from its session file, its runs and
curves, **Compare with…** and **Launch again with…**. Below: **What each
setting does** (the pairs that differ in one setting only: the value ahead in
most of them, in how many past the noise, and its gain at the median), **Every experiment**
(a line per experiment across its settings, then the step its outcome was read
at, *step read*: its last point's, or its best point's when read by the best;
*checkpoint iteration* when an analysis of the checkpoints scores it, so runs
compared at unlike steps show; drag an axis' name sideways to move it, the
outcome staying last; every axis grows upwards) and, when the mission's
checkpoints were analysed, **Training vs analysis**.

The ring and the tree zoom with Ctrl (⌘ on a Mac) and the wheel, or a pinch;
a plain wheel still scrolls the page. Drag to move round, double-click (or
**Fit the whole**) to see it all again. The bar between the drawing and the
selected configuration drags to share the width (double-click: back to its
first share). Inside a dot is its score, coloured from deep violet for the
worst to gold for the best, lighter all the way (in the tree, a longer bar
along its track is a larger score, and the heading says which way is better);
the same colours mark a score wherever the overview draws one. Round a dot are its runs' states, in Home's colours (green done, blue
running, yellow waiting, orange stopped, red failed; an arc each when they
differ), and a wave round a dot still running. The state pills over the drawing hide runs by their
states: on the ring and the tree a dot's arcs, its wave, its launches and its tip are then of its shown runs alone
(the tip says how many are hidden), and a configuration none of whose runs is shown stays faint where it is. Its
score stays what it is, over its finished runs; the selected configuration's panel and **Mission history** list
every run, whatever is hidden. On **Mission
history** a run running or stopped part way (interrupted, preempted,
cancelled) is a diamond, and one that failed a cross. Each run
opens its experiment page (↗). **Compare with…** and a second dot compare the
two in place: their scores, the verdict (by the arrows' rule, whether an
arrow joins them or not) and what they differ in, with their curves; **Open in Comparisons ↗** takes the pair to the Comparisons page. A
path to the best that goes through configurations with no score yet is
drawn dashed and says so.

An analysis mission whose `from_mission` reads this mission's launches is
listed in the header (*analysed by probes.yaml*), and **Outcome** offers
what its analyses recorded (*probe/acc · probes.yaml · depth 12*): the dots
are then scored at each configuration's latest checkpoint analysed (or its
best), and the ones never analysed are grey. An analysis mission's own
overview places its configurations on the training configurations it read
(a training session file × its own as the starting dots, the training's
settings named *source lr*), scores them by what its analyses recorded, and
shows below **What its analyses recorded**: every quantity at each checkpoint
analysed, a family's or tensor's entries as a grid. Analyses not fetched to
this machine are read once fetched.

A checkpoint an analysis read is named by its launch and run, not its path:
*#1 sweep/003* (launch #1's run `sweep/003`), with its iteration (*@12k*), or
when it was saved, only where two of one run are named; the whole path is its
tooltip. Two analysis
missions made in the builder from one draft (`launch-analysis/…-20261221T060128Z.yaml`)
are told apart by the day they were made, *(Dec 21)*, with the time where
the day is shared. The selected configuration's charts are the figures of
the other pages (zoom, a read-out under the pointer, a legend that hides
lines): what scores the page first, each as wide as the panel and side by
side only where both have room. Scored by an analysis, the chart is of that
quantity at the configuration's checkpoints analysed, and its own sessions'
metric is not drawn. Scored by its own sessions' metric, that is drawn first,
then what its analyses recorded. Values at a single checkpoint are no chart: they are said in its
place (*one checkpoint is no curve*), as is a configuration not analysed, in
the pair compared too; no other metric is drawn for them. A single run is
one line, with no mean of one beside it. **Results** links each training
launch's analysis results page, read by the session file its analyses ran.

The address says what is shown (`?tab=overview&configuration=…&launch=…`,
and the outcome), so a copied link opens the same view. Every name that has a
page links to it: a launch's number (*#3*, on the timeline too) to the launch,
a run to its experiment page, a session file to its page, an analysis mission
to its overview. Under the timeline, a line says how many launches there are
and how the newest stands; **show the list** unfolds the list of them, which
numbers each launch as the overview does (#1 the oldest). A row hovered
lights that launch's configurations, and its number keeps it lit. The list
does not wait for the overview: where that cannot be read, it stands for the
history. A launch's page, a run's page
and a launch compared in Comparisons link up to their mission's overview, and
a campaign's launches grouped by mission file link to theirs.

**A host per job.** Every job runs on the launch host unless **Hosts per
job** (on a mission of several jobs) gives it another. The jobs on one host
are launched together, and each host's as a launch of its own, as `naavik
launch FILE --host H --job J ...` launches them: the page says what Launch
makes (*2 launches: train on cluster; eval on workstation.*), and each is
previewed and launched by itself (**Launch train on cluster**), so one can
start while another fails. A job cannot wait (`after`) for a job on another
host. **Remember these choices** keeps each job's host too.
A launch's page (`/launches/LAUNCH`) says the mission it is of and the
version of its file it ran.

**An analysis launch's page.** A launch whose every experiment analyses a
checkpoint is titled **Analysis launch** and leads with what an analysis is
looked at for. Under its title, a line links each launch it analysed and
says how many runs and checkpoints, the analysis session file and the host.
**Results** is this launch's results, here and nowhere else: **Runs** is
the tree of the training runs it read, with every checkpoint it analyses on
it from the moment the launch exists. A checkpoint whose analysis has
results is bright and can be selected (all are, at first), and the charts
under the tree are of those selected (described below, where **Analyses
run** is); until then its dot says
where its analysis stands: queued (a ring), running (a dashed ring), failed
(a cross) or stopped (a bar), named in the tree's legend and on hover. Under
the tree a line counts the analyses by state (*8 analyses · 5 done · 1
running · 1 queued · 1 failed*), names each failed one with what it analysed
and a link to its log, and **Each analysis** unfolds them all, each with its
state and its page (one whose checkpoint is chosen when it starts says so).
Until something is recorded the charts' place says *This launch has recorded
nothing yet.* An experiment the launch names no checkpoint for is listed
under the results, so each of its experiments is on the page. Where other
launches analysed the same launch with the same session file, a line says
how many and **view their results together** opens them on one page.
Everything a training launch's page shows -- the Launch, Setup and
Experiment Run phases with its runs, Usage, Action history, its chain, and
the actions an analysis rarely needs (Resume or restart, Compare sessions,
Cancel some; an analysis runs one pass, so there is no Extend) -- is under
**Run details**, above the results. Its **Runs** there are drawn by the stages a run
goes through and not along training: the scale is a run's strip -- *setup*,
then each step and hook of its one iteration, or *pass over the data* when
it goes through a `data_manager`'s batches, then *wrap-up* -- named once
where every run has the same stages, each row is its run's line to where it
stands, and **now** says it in words (*batch 57 of 157 ·
segmentation_scores*, *failed in setup: trained_model*, *done*). There is
nothing to zoom and no choice of iteration or fraction of training. Run
details are closed
until you open it, which the browser remembers, and it opens by itself when
something in it needs you: a setup step that failed or is blocked, a launch
that reports a problem, or a link to a setup step's log. A launch that
trains, or that mixes training and analysis, has the page described here
unchanged.

**An analysis experiment's page.** An experiment of such a launch is
titled by what it analysed (*Analysis: RUN at iteration N*), with its own
name under it and links to the launch it analysed and to its own launch.
Its page has no tabs: **Recorded** shows its numbers (a table of the values
it recorded, or their charts) and its recorded data, then **Log**, folded, holds its
run's log: opened, the browser remembers it, and it opens by itself when the
run failed. While it runs, a strip under its title shows where it stands
among its stages: *setup*, each step and hook of its one iteration (or
*pass over the data*, with the batch it is at, how fast, about how long is
left, and the chain each batch runs with the step running now in bold),
then *wrap-up*; what it runs now is said under it. Once it ended the strip
is in **Run details**, below, with where it stopped if it stopped short
(*failed in setup: trained_model*), beside the rest a training experiment's
page has: checkpoints and attempts, its files, its records and **View
config**. An analysis has no loss, grad norm or learning rate boxes. A run
from before sessions said their stages shows its iteration instead. Run
details open by themselves when the experiment failed before it recorded
anything or a setup prerequisite failed. **Retry**, **Cancel** and
**Resume** stay beside its title.

**A generated mission's page.** A session file launched by itself is
launched as the mission file naavik generates from it, so it has a
mission page too (`/missions/SESSION-PATH`, marked **generated**; a
session's bar links it). Its **Mission summary** is the mission file a
launch with no choices of its own would generate now (the project's run
defaults); its version is the session file's. **Edit session file** opens
the session, and **Save as a mission file** starts a regular one from it
(`/missions/new?from=PATH`): a generated mission file is not edited, and
`?edit=true` says so. **Launch**, at the end of its summary, launches the
session file by itself, as the session's **Launch** does, in one box: its
host, GPUs, time limit and code; **Preview**, which shows under them what
launching with them would do; and **Launch**, which runs it as shown and is
followed there (a choice changed since holds it until **Preview again**). A
launch of it picked under **Launches** shows the mission file it
generated, then the session file it was generated from as it was then (a
launch from before naavik kept the generated text shows only the latter).

**Analysing a launch's checkpoints from the control room.** A launch's
page shows, in its **Experiment Run** phase, its checkpoints, read as
`naavik checkpoints` reads them
(where the launch ran, read-only, or from its fetched copy here), drawn as
the tree of its runs: the launch at the left, a column per setting the
launch varies (the one with the fewest values first, the seed last; a job
and a recipe first where it has several), each branch a value of it, and
the runs at the right ends. The columns are the same in every branch: a run
has its value in each, also of a setting its own experiment did not vary
(its jobs sweep different settings: each run's value of the others', as the
launch's plan records it; a launch compiled before plans recorded them, its
varied values only). Settings are named as reports name them
(`optimizer:optimizer.kwargs.lr`). To the right of each run, its checkpoints are
rings along training: by **fraction of training** when the runs differ in
length, else by **iteration** (switch above it; the slider shows a part of
training only). A launch of a few runs opens whole; a larger one with its
branches closed, each a row with a strip of where its runs have
checkpoints -- open the branches you need, or **Expand all**. Hover a
column's heading for the handle at its right edge: drag it (or use the arrow
keys) to make the column narrower, its values cut to fit, or wider;
double-click it to fit the values again. The handle between the tree and
the checkpoints (shown while the tree is hovered, just before the
checkpoints) gives one more room against the other: dragged left, the
tree's columns narrow alike; dragged right, the checkpoints narrow (down to a
width they keep); a double-click puts it back. After each
run's name, its star and a link to its experiment's page; hover the link
for how the run stands (its state and attempt, why it waits or how it
failed, its tags). While the checkpoints are listed, or when they cannot
be, the tree shows the runs alone (with their links and status).

**What a run started from.** Runs that start from the checkpoints of other
runs (a fine-tuning launch) are often apart by the checkpoint alone. What the
runs behind those checkpoints differ in are then columns too, from the start:
*source lr*, *source batch_size*. At most six are (those a recipe gave come
first); **Add column** offers every other setting of those runs under **Of
the run it started from** (**Of the run it analyses**, over an analysis's
runs). A run that starts from several checkpoints has a column for each place
one was given (*backbone source lr*). The checkpoint itself is written as the
run that saved it, its mission first (*pretraining sweep/007*); hover it for
its path. It is the run started from directly: not the one that run started
from in its turn. The × hides such a column in every tree, as any other; a
button over the tree shows it again. More columns than fit scroll sideways,
the checkpoints and what is after them held in place.

**How each run scored.** The **score** column, after the status, has each
run's score as a bar and a number, in the colours of the mission's page, the
best with a ★; a closed branch has its best run's. A run that has not
finished has its score so far (hover it), and is not the best while one that
finished has a score. **Outcome**, over the tree, picks what the score is, as
on the mission's page: a metric and how it is read, or what analyses
recorded. It is one choice for a mission file, the same on its page, on each
of its launches' and in the dialog that chooses a checkpoint. While a run
goes on the scores are read again every half minute. Where the metrics are on
another machine the column says *not here* and **Fetch its metrics** brings
them. It is a run's score, not a checkpoint's. The results of an analysis
have the columns and no score: their charts are what the analysis found.

**Cancel all** (under More actions) stops every active job of the launch.
To stop only some experiments, as `naavik cancel <launch-id> --experiment
<name>` does, tick them in **Cancel some…** beside it, or use **Cancel** on an
active experiment's own page: each one's job is cancelled alone, and the
launch's other experiments keep running. A cancelled experiment's page
offers **Resume** (or **Restart**, when it has no checkpoint: it runs again
from its config), which goes ahead once its own job has ended, while the
others keep running.

The tree is live: each run's row says how far it is, read from the runs'
own session events where they run (every run of the launch in one read,
every two seconds, while the page is open). While a run trains, a green
line grows along its row to its current iteration, moving on evenly
between readings (it jumps where reduced motion is asked), toward a dim
tick at its last iteration; when its total is not known yet there is no
tick, and the line's head pulses. Each checkpoint a run saved is a ring in
the tree's light (neon in the neon appearance); one analysed has a dot at
its centre. A checkpoint it saves appears at once, a dim ring until the
listing has read it (it is read again by itself), then it can be selected. The **status** column, after the lines, shows how each
run stands: a hollow ring while queued, a green triangle while it runs, two
amber bars while it stops, a green flag once completed, a red cross if it
failed, a grey square if it was cancelled; hover the icon for its state
and iteration in words. A run that stopped short is also marked where its
line stopped (the red cross or grey square). A run still queued has no
line. A launch that has ended shows how each run
ended; runs written before naavik recorded their progress show their
checkpoints only.

Hover a ring for its path, when it was written and what analysed it (an
analysed one is a hollow lit ring; one analysed but since removed is a
dashed ring; the legend beside the tree says which is which). Click a ring
to select that checkpoint; drag across the rings of some runs to select
their checkpoints in that part of training (with Alt, to deselect them).
Clicking a branch focuses it: **Select the latest of each** then selects
the newest checkpoint of each of its runs, and **Select by rule** starts
with its runs (**Select in every run** goes back to all). **Select by rule**
takes a rule (an iteration a multiple of n, from and to an iteration, only
each experiment's newest few; of every experiment or the ones named), says
how many checkpoints it matches, and **Select matching** selects them (to
adjust by hand). The keyboard moves through the tree too: the arrows go up,
down, into and out of branches and along a run's checkpoints; Enter opens
or closes a branch, Space focuses it or selects a checkpoint. What is
selected is kept with the launch while the control room is open.

Below the tree, **New analysis**: pick its **Analysis session file** (the repository's
analysis session files, those analysed with first, then those of the
launch's campaign); the page says how many checkpoints it analysed before,
and how many of the selected ones, and its checkpoints are lit among the
runs' checkpoints. It is checked against the selected checkpoints -- or, none
selected, the rule's -- as a launch would be: its draft previewed on the host the
training ran on, saying how many experiments it would launch, or each
problem (a checkpoint missing, a session check failing, the host unable to
read the training's checkpoints), a problem of many experiments said once
with how many, at most five listed. Only what this page decides is
checked: how it is launched -- its GPUs, CPUs and walltime, its code -- is
its launch box's, so it is left out here. **Analyse selected checkpoints**
opens the launch box of the analysis session file (the box a session file
launched by itself has: host, GPUs, time limit, code, a note; **Preview**,
then **Launch**, followed there) on exactly those checkpoints: a recipe per
set of iterations (more than three named by how many and their range,
`at-19-from-2000-to-38000`), each
with its [`from_mission`](#analysing-another-missions-checkpoints-from_mission)
(`checkpoint: [iterations]`). With the rule open, **Analyse matching**
opens it on the checkpoints the rule matches when it is launched (one
recipe, `checkpoint: {multiple_of: ...}`, see
[the rule](../reference/mission-files.md#from_mission)).

Such an analysis is a launch of the session file's own mission, the one
generated from it (as `naavik launch --session` makes): what it analyses is
a choice of that launch, beside its host and GPUs, and no mission file is
written or committed. So an analysis session file has one mission, however
many launches and checkpoints it analysed: analysing other checkpoints, or
another launch, with it is one more launch of that mission, and its page's
launches each say what they analysed (the launch, how many checkpoints,
with their results). The box also has the **Overrides** and **Vary** rows
of a mission file's recipe, of the session file's places: an override is
set in every experiment of this launch, and a vary row makes an experiment
per combination of its values, of each checkpoint analysed (two seeds on
three checkpoints: six experiments), or of those you leave ticked in the
list under the rows, as in the mission builder. A place the session file leaves to its
launch (`ask_at_launch`) is given by either. The box suggests the host the training launch ran on
(where its checkpoints are) unless you remembered another, and, where
neither you nor the project says its GPUs, gives each experiment the GPUs
the session needs, so the checkpoints are analysed side by side rather than
each holding the host's whole pool in turn. On a host that takes no session
file by itself (a scheduler that needs an allocation, see
[launching a session file](#one-session-file-followed-naavik-launch---session)), the box
says so and links the mission builder on a mission file for the same
analysis, whose job says the allocation; a sweep over the analysis's own
settings is likewise a mission file you write, its recipes'
`from_mission` naming the checkpoints. An analysis whose
session file the repository no longer has (as an analysis session file)
keeps its card, to see its results, but cannot be picked for another.

While the launch runs, **Analyse when it ends** opens the same box on an
analysis that runs after it, on each experiment's newest checkpoint then.

Then **Analyses run**: a card for each analysis launched on
these checkpoints, the newest first. A card names its launch (linked), its
state while it has not ended, when it was launched, the session files it
analysed with and how many checkpoints of how many runs it analysed (known
once it has ended, whether or not it recorded a metric);
**Mission YAML as it ran** shows the mission file as that launch ran it
(not the file as it is now), and **View results** opens that launch's own
page, where its results are.

An experiment's page links here: **Analyse**, under **Checkpoints and
attempts**, opens its launch's page with that experiment's newest complete
checkpoint selected (an address of the analysis page this tree replaced,
`/launches/<launch>/analysis`, opens it too).

**View results** on a card opens what that analysis found: the analysis
launch's own page, under **Results**. The results page
(`/launches/<launch>/analysis/results?file=…`) is for several analysis
launches at once: **View the results of its N analyses together** shows the
results of every launch that analysed with its session file (found as
`naavik launches --analysing` finds them, read as the Comparisons page
reads them; one that ran elsewhere and is not fetched here is offered to
fetch). Each experiment records the session file it ran; for one launched
before (2026-12-10) its launch's mission file says it, and when that
cannot be read either, its launch is an analysis of its own ("session file
not recorded"). Together, a checkpoint analysed by several shows the newest
one's result, and each analysis is named and linked to its own page. An
address of that page that names one analysis launch (or whose file has but
one) leads to that launch's page; a launch that trains too, or one launched
before launches recorded what they run, has no results on its own page and
keeps its results on this one.

Both places hold **selections**, in tabs: each its own selected checkpoints on the tree, its overview and its
charts (and whether seeds are averaged), in the same tab strip as the control room's pages. **+** adds an empty one;
a tab's copy icon duplicates it (its selected checkpoints and charts); double-click a tab to rename it; its × closes it
(never the last), and right-click offers the same. Only the open selection's charts ask for data. Where checkpoints
are placed is the page's, for every selection alike.

**Runs** is the launch's own tree, as on its page (its levels and
their order kept with it), each run split by the settings of the analysis
under it, and each run's checkpoints along it, the analysed ones bright.
Nothing is selected at first on the page of several launches (on an analysis launch's own, all it analysed is): click an analysed checkpoint to select it, drag
to select a range of training across runs (Alt deselects), or **Select all analysed**; with a branch
focused (clicked), both buttons act on it alone (**Clear selection in …**). A selected checkpoint is filled in the
highlight color within its glowing ring, and the lines leading to it are lit (brightest in the neon look); a closed
branch shows where its selected checkpoints are. The charts show the selection, and each asks the bridge for
those checkpoints alone. Checkpoints are placed by **iteration**
or by **fraction of training** (the checkpoint over its run's length), which
the page opens on when the runs trained for different lengths; past 40
places, shares are put into twenty equal parts; by share only when the analyses record how long their
runs trained (else by iteration, which the page says). A branch with nothing analysed stays closed and
dimmed ("none analysed"). Along training only the analysed checkpoints are drawn, their places evenly
apart (not to scale): wherever a run has checkpoints not analysed, its row shows a break (//) there, and
hovering it says what it hides ("lr1/s1: 3 checkpoints not analysed (iterations 6–10)"); the scale shows
a break where any run has some. Zooming spreads the analysed places apart; it never shows the others.
Each run is placed by its training values as the analyses' reports have them: of runs of launches that
varied different settings (one the seed, one not), each in every column, its value read from the config its
checkpoint was trained with (see [comparing analysis launches](12-comparing-sessions.md#analysis-launches-compared-by-their-training);
analyses run before tasks kept that config: their varied values only).
Runs that differ only in their seed can be shown each or averaged.

First are the **Recorded values**: a tree round its root of the names of what the analyses recorded, split at
`/`, a dict's entries its leaves. Out from each leaf goes a line along training, the first checkpoint selected
inmost: a line per run on the leaf's own scale, a ring per checkpoint. At its end is its value, combined over each
analysis's batches (of several, the lowest and the highest), and which strategy combined it (**no combine**: it has
none, and nothing is assumed; a tensor says its axes). Drag to move the tree; Ctrl or ⌘ and the wheel, a pinch, or
its buttons zoom. A branch clicked closes or opens. A leaf clicked adds its chart under the tree;
clicked again, the chart goes. The page opens with the first value charted, unless that is a dict. A leaf's chart is:

- a number, against iteration; with every selected checkpoint at one iteration, its **Table**, a row per run;
- a tensor of one axis, as a heatmap of iteration and that axis; at one iteration, its values along the axis;
- a tensor of more axes, as a heatmap of its first two at one checkpoint, chosen on the chart (the last at first).

Any other chart of them, a dict's entries as a heatmap or surface too, is made with **Add chart**.
Tables recorded are named under the tree; they are shown on each analysis's own page.
The recorded values collapse but are never removed.
Below it are the **Charts**, none at first.

Charts are named as *y vs x*: `acc vs iteration`, `acc vs lr × wd`, `norm[fc1] vs iteration`,
`Δacc (vs previous) vs iteration`, `loss vs acc`, `acc distribution`. A hyperparameter is called by its short
name (as the tree's columns: `lr` for `optimizer:optimizer.kwargs.lr`), its full key on hover.

**Add chart** opens the chart editor, which sets the chart's *encoding*: on the left, every field the
analyses offer (**Filter fields** by name), grouped as **Training** (`iteration` or `fraction of training`),
**Hyperparameters** (those the runs or the analyses differ in; seeds are averaged when grouped),
**Metric dimensions** (a metric's entry axes, its layers say) and **Metrics** (each metric; one with
entries both as `norm[layer]`, every entry, and as `norm[layer=…]`, one at a time). On the right are
the channels **x**, **y**, **z** and **color**: press a row's x, y, z or c, drag it onto a channel
(**Drop a field here**), or click its name to put it in the first channel it fits; ⇅ swaps x and y. Any
channel takes any field as long as the whole still makes a chart, whatever the order: a field that
cannot go in a channel is greyed and says why, as the framework decides it
(`naavik.presentation.check_chart`), and the editor names the chart and its form (`acc vs iteration —
line`). A metric in a channel is set further there: its **Combine over batches** control (the
quantity's own strategy, the same on every chart of it: see
[Analysis sessions](07-analysis-sessions.md#combine-over-batches-on-the-pages)), all
entries or one, and **transform**: none, **Δ vs previous checkpoint** or **Δ vs final checkpoint**
(as **‖Δ‖₂ (L2)** or **‖Δ‖₂ / ‖x‖₂ (relative L2)**). With nothing placed, **Suggestions** offers a few
metrics against iteration.

| Encoding | Form |
|---|---|
| a metric alone | **distribution** over the selected analyses: **Strip** (a row per run) or **Histogram** per run |
| two or three metrics | **scatter**, a run's points joined in order of training; three make it 3-D |
| training (or a hyperparameter, a dimension) and a metric | **line** (categorical for unordered values), a line per run (against iteration, also as a **Heatmap** or a **Table**: each run against each checkpoint, ★ on the best of a column as **Better** says (higher or lower), sorted by a column when clicked) |
| one coordinate and two metrics | **3-D trajectory** |
| two coordinates, a metric in color | **heatmap** per run (a hyperparameter down, another across; or iteration and a metric's layers); in z instead of color, a **surface** |

Color takes a hyperparameter (each run's color by its value) or a metric (a
scale). Whatever is on no axis is set on the chart: training is held at
one checkpoint (`= 4`, the last at first), and each hyperparameter is **split** (a line each), **average**d,
or held at one value (`= 0.1`). **Edit chart…** in a chart's ⋮ menu opens the editor on its encoding.

Each chart zooms alone, and each chart of lines with nothing in color is colored by a hyperparameter of its own
(**color by**). On a chart of
lines, the pointer reads every line where it is; its toolbar's pointer button reads the nearest point
alone (its run, place, value, and how many runs it averages), and clicking a point opens its numbers in
the side panel, as **Table** does. Its ⋮ menu moves or duplicates it, **Reset size** puts it back to the
layout's size, and **Freeze to this selection** holds its checkpoints while the tree's selection changes
(**Follow selection** lets them go). The charts are laid out in a grid of twelve
columns: drag a chart's bottom right corner to make it wider (a quarter, a
third, a half, two thirds, three quarters or the whole row; the others move
along) or taller (in steps of 40 pixels), or use the arrow keys on it; a
double-click puts it back. **Layout** (**Grid**, two a row; **List**, one a
row; **Compact**, three a row and shorter) sizes every chart, those resized
too. What is not drawn is said under its chart.
**Open these launches in Comparisons** shows everything else Comparisons
shows of them.

A value in **Table** opens a side panel: what it says over its
samples (samples, excluded non-finite or missing weight, mean, sample std, min and max), **Same run,
other checkpoints**, a link to its analysis experiment (its logs
and recorded data), and **Mark as A** / **Mark as B**. To compare what two
analyses recorded with
[`data_recorder`](07-analysis-sessions.md#recording-results) -- say an
attention map at two checkpoints -- mark one result as A and another as B
(a third mark replaces B; the letter shows in its cell) and open **Compare
their recorded data**. For a value both recorded at an iteration both recorded
it, tensors are drawn side by side on one scale with A − B centred on zero
(and how much they differ: the largest and mean |A − B|); tensors of other
shapes are shown, not subtracted. Tables are joined row by row, by a column
of unique names when both have one, else by row number, each column of
numbers with A − B. What only one of them recorded is listed.

### Analysing another mission's checkpoints: `from_mission`

An [analysis session](07-analysis-sessions.md) evaluates one trained
checkpoint. To evaluate every checkpoint a training launch wrote, a recipe
takes its experiments from that launch:

```yaml
# missions/eval-arch.yaml
format_version: 1
name: eval-arch
project_file: naavik-project.yaml
base: {config_file: configs/analysis/test-set.yaml}   # session_type: analysis
jobs:
  eval:
    per_experiment: {walltime: "00:30:00", gpus: 1, cpus: 8, memory: 32G}
    recipes:
      - name: test-set
        from_mission:
          id: arch-20261118T090000Z-9e04101571a2   # the training launch
          experiments: ["short/*"]                 # optional: names or globs
          checkpoint: latest                       # latest (default) | all | [1000, 2000]
          # into: {component: trained_model, path: model_checkpoint_path}   (the default)
```

```text
$ naavik validate missions/eval-arch.yaml --host workstation
note: listed the checkpoints of arch-20261118T090000Z-9e04101571a2 on host 'workstation' (read-only)
note: eval/test-set: short/base/003 of arch-... has no complete checkpoint; left out
ok: 6 experiment(s) in 1 job(s); commit ...
```

- **What there is to choose from:** `naavik checkpoints <id>` lists every
  complete checkpoint of the training launch, each experiment with what it
  varied and each checkpoint's iteration and when it was written (read from
  the manifests on its host; `--fetched-copy` reads its fetched copy
  instead, in [the project's fetched directory](#where-fetched-launches-are-kept)).

  ```text
  $ naavik checkpoints arch-20261118T090000Z-9e04101571a2
  arch-20261118T090000Z-9e04101571a2 on cluster (read-only)
  short/base/000  (optimizer: optimizer.kwargs.lr=0.001): 2 checkpoints
    1000/2000  2026-11-18T10:12:40+00:00  /scratch/.../checkpoints/iteration_1000
    2000/2000  2026-11-18T11:02:13+00:00  /scratch/.../checkpoints/iteration_2000
  ```
- **One experiment per checkpoint**, with the checkpoint's path written at
  `into`. `checkpoint: latest` takes each source experiment's newest
  complete checkpoint; `all` takes every one; a list of iterations
  (`[1000, 2000]`) takes each chosen experiment's complete checkpoint at
  each of them. An experiment without one of those is refused, naming the
  iterations it has (never left out, as `latest` and `all` leave out an
  experiment with no checkpoint yet). It combines with `overrides`
  and `vary`: each checkpoint with every combination.
- **Chosen when the launch is compiled.** The plan names each
  experiment's exact checkpoint, so `validate` shows what will run, and
  `resume` continues with the same checkpoints. A training launch still
  running gives the checkpoints written so far -- unless the analysis runs
  `after` it: then each task chooses its checkpoint when it starts
  ([below](#running-after-another-launch-after)).
- **Where the source is read.** Where the training ran, read-only,
  whatever of it is fetched here: on the host the analysis runs on, if
  the training ran there; otherwise on the training's host, and the
  checkpoints the analysis chooses are copied when it is launched
  ([below](#checkpoint-copies-an-analysis-on-another-host)). Only when
  the training cannot be read where it ran (its host is not reached, or
  its folder there is gone), a launch on this machine reads its fetched
  copy (`<id>/` in
  [the project's fetched directory](#where-fetched-launches-are-kept))
  alone, if there is one: the launch's notes say so, and a checkpoint
  that copy lacks is reported as missing there, not as one the training
  never wrote. The source's receipt must be on this machine.
- **Fine-tuning from each checkpoint.** In a training session, `into`
  must be an import's checkpoint (`{path: import_components.from.checkpoint}`,
  or `import_components.<name>.checkpoint`):
  each checkpoint chosen makes one fine-tune starting from it. The receipt
  then names the source in `trained_from`, not `source_missions`
  ([below](#starting-from-another-launchs-checkpoint-a-checkpoint-reference)).
- **Refused:** a training session whose `into` is not an import's
  checkpoint, an `into` that `overrides` or `vary` also sets, a glob that
  matches no experiment, and a choice left with no complete checkpoint.
- **Each experiment records its source** (launch, experiment, checkpoint,
  iteration, and what the source experiment varied). `summarize` compares
  the results by those training settings, so analyses of training runs
  that differ only in their seed are one group
  ([Comparing sessions](12-comparing-sessions.md#analysis-launches-compared-by-their-training)).
- **A training launch's analyses are found by it.** The receipt of an
  analysis launch names the launches it analyses (`source_missions`), so
  `naavik launches --analysing <id>` lists the launches analysing `<id>`'s
  checkpoints, as the run tree of the control room's launch page does. An analysis
  launch whose receipt was written before receipts recorded this is not
  found; compare it by its id instead.
- **A launch's receipt records its experiments' sessions.** Each
  experiment's resolved session (without `session_config.sessions_dir`,
  the experiment's own folder) is in `experiment_sessions`: the first
  experiment's session once, and what each experiment changes from it.
  The control room groups a campaign's launches by a value of them (a path
  as `overrides` writes one, such as `session_config.max_iterations`),
  offering the places whose values differ between its launches. A launch
  whose receipt was written before receipts recorded this is "not recorded".
- **A launch's receipt keeps what tells later what ran.** Beside the
  sessions: where each value comes from, with each session file as written
  (`experiment_origins`), and what the launch's own code filled in where a
  session says nothing (`experiment_defaults`, from the code check; left out
  when the check is off). Comparisons read them from the receipt, so they
  need neither the repository as it was nor the code as it was
  ([what an experiment ran](../concepts/comparing.md#what-an-experiment-ran)).

#### Checkpoint copies: an analysis on another host

A training launch on one host can be analysed on another. The launch
copies each checkpoint the analysis chooses to the analysis's host,
through this machine, which reaches both (the hosts never connect to each
other):

```text
$ naavik validate missions/eval-arch.yaml --host gpubox
note: listed the checkpoints of arch-20261118T090000Z-9e04101571a2 on host 'cluster' (read-only)
note: the 6 chosen checkpoint(s) of arch-20261118T090000Z-9e04101571a2 are copied to host 'gpubox' from host 'cluster' through this machine when it is launched, unless the host has them already (in /data/me/naavik/missions/checkpoint-copies)
```

- **Only what the analysis chooses**: the checkpoints `checkpoint` names
  (the newest by default), never the training's other checkpoints, its
  runs or its logs.
- **Only what the host lacks**: a copy is kept in the host's
  `checkpoint_copies_directory` (by default
  `<missions_directory>/checkpoint-copies`) under its content key, so a
  later analysis of the same checkpoint there copies nothing. The launch
  reads the key on the training's host: the SHA-256 of the checkpoint's
  `manifest.json` (which records every component file's) and of its
  `session.pt`.
- **Through this machine**: a copy the host lacks is first fetched into
  the training's fetched copy here, `<id>/` in the project's fetched
  directory (that checkpoint
  and the launch's own small files only, recorded in its `fetched.json`),
  checked against its manifest and its key, then uploaded like any other
  upload. The fetched copy is kept, so a later analysis of it elsewhere
  fetches nothing. A checkpoint that does not match is not sent: the
  launch stops, naming the file.
- **Reviewed with the uploads**: copies count against the host's
  `confirm_uploads_over` with the other uploads, and one answer covers
  fetching and sending them.
- **Recorded**: each experiment's source names the copy it read
  (`checkpoint`) and the original (`copied_from: {host, checkpoint}`).
- **Not with `after`**: an analysis that runs after its training chooses
  its checkpoints when its tasks start, too late to copy them at launch;
  launch it once the training has ended.
- A training launch on this machine analysed on a host is copied from
  its own folder, with nothing to fetch.
- **An analysis on this machine** of a training launch on a host fetches
  the checkpoints it chooses into the training's fetched copy here when
  it is launched, and reads them there: the fetched copy is the copy, and
  nothing is sent. A checkpoint that copy holds already is not fetched
  again; one it lacks is fetched, whether the copy was made by
  `naavik fetch` (of its metrics alone, say) or by an earlier analysis of
  other checkpoints.

### Starting from another launch's checkpoint: a checkpoint reference

A field that holds a checkpoint (an import's `checkpoint`, an analysis's
`trained_model.model_checkpoint_path`, or a component parameter marked
[`ChoosesCheckpoint`](../concepts/component-model.md#declaring-a-configuration-schema))
may name a launch's checkpoint instead of a path:

```yaml
import_components:
  from:
    component_names: [pooled_patch_transformer]
    checkpoint: launch:pretrain-20261129T090000Z-0123456789ab/run/base/000@2000   # or @latest
```

- **Resolved where the run starts.** A launch (and `naavik run`) resolves
  it when it is compiled, the way `from_mission` chooses its checkpoints:
  read on the host it runs on, from a fetched copy for a launch on this
  machine, or copied there when the checkpoint is on another host
  ([checkpoint copies](#checkpoint-copies-an-analysis-on-another-host)). A
  path written into a file works only where the training ran; a reference
  works on any host.
- **`@latest`** is the experiment's newest complete checkpoint when the
  launch is compiled; the plan names it, so `resume` keeps it.
- **In `overrides` and `vary` too:** a vary row of references makes one
  experiment per checkpoint. Each launch named is listed once.
- **Refused,** naming the reference and where it is: a launch whose
  receipt is not here, one this mission runs `after` (its checkpoints do
  not exist yet), an experiment it does not have (listing those it has),
  an iteration it has no complete checkpoint at (listing those it has), or
  none yet for `@latest`. A session built directly (not through a launch)
  refuses a reference: it needs the checkpoint's path.
- **Recorded:** each task records what it took (`checkpoints` in
  `plan.json`: the reference, launch, experiment, iteration and path). A
  training launch's receipt names the launches it starts from in
  `trained_from`; an analysis's in `source_missions`. `naavik launches
  --trained-from <id>` lists the fine-tunes of a launch; the control room
  draws them joined to it ("was trained from"), and deleting the launch
  names them.
- **Choosing one in the control room:** every checkpoint field, wherever it
  is drawn (the session editor, the canvas's import dialog, a mission's
  override and vary rows), has **Choose a checkpoint…** beside it: pick a
  launch (training launches first), then a checkpoint on its experiment
  tree, that iteration or its experiment's newest when launched. The tree
  says which run had which hyperparameters, those of the run it started from
  too, and how each scored, as on the launch's page. A vary row takes
  several, one experiment each.

### Sharing settings: the project file

`code_to_run`, `code`, `python_packages`, and `data_sources` are usually
the same for every mission of a project. Put them once in
`naavik-project.yaml` at the root of the repository, and name it from each
mission file:

```yaml
# naavik-project.yaml
code: {framework_from: installed, python_paths: ["."]}
python_packages: {requirements_file: requirements/missions.txt, python_version: "3.12"}
data_sources: [...]
code_to_run: {commit: {ref: HEAD, transfer: git_bundle}}
```

```yaml
# missions/sweep.yaml
format_version: 1
name: sweep
project_file: naavik-project.yaml
base: {config_file: configs/fine-tuning.yaml}
jobs: {...}
```

The project file is read from the mission's commit, like the mission file,
and must be identical at `code_to_run.commit.ref`. A key set in both files is
an error (each setting has one place). The staged `mission.yaml` is the two
merged, in the current names (launches before this release staged
`experiments.yaml` or `manifest.yaml`), and the launch's hash of its
mission file (`manifest_hash`) covers both.

## 3. Data

Data reaches a host in one of two ways. **Declared data**: a dataset
component says what it needs (the built-in datasets do; see
[Image datasets](../reference/datasets.md#its-data-fetched-once)), and the
host says how it gets there. **Data sources**: config values you list in
the mission file's `data_sources`. A source wins on the address it names,
so existing mission files keep working.

### Declared data: `dataset_delivery` on the host

```yaml
# hosts.yaml
hosts:
  cluster:
    ...
    dataset_delivery:
      default: download_on_host     # download_on_host | copy_from_here | already_on_host
      imagenet: already_on_host     # by requirement name
      flowers102: copy_from_here
```

- `download_on_host`: downloaded on the host, once, by a data preparation
  step before the experiments (on the login node or as a job:
  `data_preparation_runs_on`), at the
  config's path mapped through `local_to_host_paths`. The data is keyed by
  what it is (name, version, split), never by the commit: a new commit or
  working tree finds it ready. Data obtained by hand (ImageNet, Stanford
  Cars) cannot be downloaded; `validate` says to use `copy_from_here` or
  `already_on_host`.
- `copy_from_here`: the content-keyed copy below, of the config's path on
  this machine. When the data is not here yet, `validate` says so and
  `launch` downloads it here first.
- `already_on_host`: already on the host at the config's path (mapped
  through `local_to_host_paths`); `launch` checks that it exists.

A config's path that names a directory of the host
([`${path:NAME}`](04-configuration.md#named-paths-of-the-host-pathname)) is
used as the host gives it, never mapped, and cannot be `copy_from_here`.

Two launches (or a launch and a direct run on the same machine) never
download the same data at once: downloading takes a lease on the location,
and a ready marker next to it (`<path>.tf-hpc-ready`) records what is
there. A location that holds other content (an older version) is refused,
never overwritten: remove it, or use a new path.

**Scratch that deletes old files.** Many clusters purge scratch files not
used for a while (Big Red 200's and Quartz's `/N/scratch`), which can take a
copy's files and leave its folders and its ready marker. So a ready marker
also records how many files its place held, and a launch trusts it only while
the place still holds that many: an upload (`copy_from_here`) whose copy lost
files is sent again (rsync sends only the missing ones), an environment built
again, a prepared source prepared again, and the launch says so (*imagenet:
/N/scratch/.../ILSVRC2012_img was ready but holds 12,034 of its 1,281,167
files (deleted since: by a scratch purge, or by hand); it is made again*). An
upload is checked against the files the launch sends whatever its marker
says; an environment or prepared source marked before markers recorded it
is trusted as it is until it is made again. Counting takes a moment for a
large dataset (about a minute for ImageNet's 1.3 million files on a
parallel filesystem), once per launch.

A host without `dataset_delivery` manages nothing: experiments read what is
at their configs' paths, as before, and `validate` notes which requirements
it left alone. Managed data needs the code check (it is what finds the
requirements), so `NAAVIK_CODE_CHECK=0` is refused on such a
host.

### Data sources

Only config values listed in `data_sources` are treated as data sources:

```yaml
data_sources:
  - name: flowers
    address: {component: flowers102, path: root}
    copy_from_here: {}                 # the value is a local path: copy it once
  - name: inat
    address: {component: inaturalist, path: root}
    already_on_host: {}                # already on the host (via local_to_host_paths)
  - name: places
    address: {component: places, path: root}
    prepare_on_host:                   # built or downloaded on the host
      command: ["python", "-m", "my_project.prepare_places", "{path}"]
      content_version: "1"
      rerun_when_changed: ["my_project/prepare_places.py"]   # optional: re-prepare only when this changes
      allocation: {walltime: "04:00:00", cpus: 4, memory: 16G}
```

`validate --suggest-data` prints `copy_from_here: {}` entries for absolute
local paths found in your configs. Copies are keyed by content and stored
once (under `datasets_directory`, or the `local_to_host_paths` target);
later launches reuse them. A ready artifact is never modified. Keep
`download: false` for copied or prepared datasets; ImageNet must be copied
or placed on the host. Sources whose values are the same local path (for
example the train and val components of one dataset) are one copy, counted
once.

## 4. Environments

With `python_environment.existing` on the host, experiments use your own
environment as is. Otherwise a managed environment is built once per
distinct input (pinned requirements, kind, interpreter identity, shell
commands) by an environment build step and shared by later launches. The
requirements file must pin everything; it is made from `pyproject.toml`:

```bash
naavik update-requirements
```

[Setting up a project](10-mission-projects.md) gives the full steps, for this
repository and for projects that depend on it. A host whose GPUs need another
build of torch (a V100) says so with `torch_build`, and gets a requirements file
of its own: [Hosts whose GPUs need another torch](10-mission-projects.md#hosts-whose-gpus-need-another-torch-v100).

With `framework_from: installed` it must pin `naavik` exactly;
with `this_repository` it must not contain it. Your project's code is never
installed: experiments see it through `code.python_paths`.

Experiments, preflight, and data preparation commands run with the
environment's `bin` first on `PATH`, so `python` in a preparation command is
the environment's interpreter. For conda environments that need activation,
set `python_environment.activate_with_conda_run: true`: every command then
runs under `conda run -p <env>`.

## 5. Checking a mission: `validate` and `render`

```bash
naavik validate missions/sweep.yaml [--suggest-data]
naavik render   missions/sweep.yaml --output /tmp/preview
```

`validate` runs the same compiler as `launch`, entirely on your machine: it
never uploads or submits, and never connects to the host, except to list the
checkpoints a recipe's [`from_mission`](#analysing-another-missions-checkpoints-from_mission)
names (read-only; it says so in a note). It builds the whole plan
and reports every problem at once, each with the file and key it concerns,
instead of stopping at the first. In order, it checks:

1. **The host**: every key strictly (unknown keys, types, values), and, on
   a Slurm host, its settings (no options naavik owns, no control characters).
2. **The repository**: the working tree is clean (no uncommitted or
   untracked files), the mission file is committed and identical at `HEAD`
   and `code_to_run.commit.ref`, and the commit resolves to one. Everything
   after this is read from that commit, not from your working files.
3. **The mission file**: every key strictly; host settings (`account`,
   `partition`, ...) are refused; `code.python_paths` exist in the commit.
4. **The environment**: the interpreter (the host's own or
   `python_version`) against `requires-python`; what a host that builds its
   environment needs from the project; the requirements file fully pinned, with
   the framework rule for `framework_from`; the environment key.
5. **The experiments**: every job, recipe, and combination of `vary` values
   becomes an experiment config; every override and `vary` address must
   exist; two identical experiments are an error.
6. **Topology**: `ddp.world_size` against `gpus` (`nccl`) or `cpus`
   (`gloo`); only the allowed engine options.
7. **Data**: every source's address resolves in every experiment;
   `copy_from_here` paths exist and are allowed, and are hashed for their key
   (see below); `already_on_host` and `prepare_on_host` paths go through
   `local_to_host_paths`. Absolute local paths that are not data sources
   give a note; `--suggest-data` prints entries for them.
8. **Job scripts**: every job script is rendered (resources, dependencies,
   the early-stop signal; on Slurm also partitions and array sizes against
   `max_array_size`), so mistakes the scheduler would reject surface here.
9. **Every experiment's config, with the mission's own code**: the commit
   (or working tree) that will run is exported once into
   `~/.cache/naavik/trees/<commit>`, and a separate Python
   process checks each experiment's config there, building nothing: session
   settings, every component name (a misspelling is refused, naming the
   experiment), wiring, companions, singletons, and every `config_schema`
   value. Your working tree is never used (unless the host runs it), so a fix
   you have not committed does not hide a broken commit.

The check runs with the host's environment when the host is this machine
with `python_environment.existing`, else with the interpreter running
`naavik`; its framework must be the one the host will run. With
`framework_from: this_repository` it is the mission's own (it must be in
`code.python_paths`). With a managed environment, a `git+...@<commit>` pin
needs that exact, clean framework commit here; a `==X.Y.Z` pin needs that
installed version, or a framework checkout whose `pyproject.toml` says
`X.Y.Z` (with a note). Otherwise `validate` says what to install.

A session with `import_components` (an analysis of a training's
checkpoints, say) is checked like any other: what each import brings is
read from its checkpoint's manifest in your repository, as the session
canvas reads it. An import whose checkpoint is not there (it is on the
host, or [chosen when the experiment starts](#analysing-another-missions-checkpoints-from_mission))
is a `note:`, and so is each dependency on what it would bring; everything
else in the session is still refused when it is wrong.

The canvas also reads a launch's checkpoint (`launch:...@...`) when the
launch ran on this machine or has a fetched copy here. One on another host,
or left to the launch (`ask_at_launch`), is shown as given at launch, with
no warning; a warning says the checkpoint is not to be had.

What it cannot check without building the session is printed once as a
`note:`: what an import brings from a checkpoint that is not here, the
dataflow and graph order (they need built components), and configs that
only their constructor reads (your own components without a
`config_schema`; every built-in has one).
Those still fail when the experiment starts. Values handed to torch (an
optimizer's `lr`, a scheduler's `T_max`) are checked by torch, at startup.

`NAAVIK_CODE_CHECK=0` skips this check. It is never silent:
`validate`, `render`, and `launch` print a warning, and the receipt records
`code_check: skipped` (`done` otherwise).

It prints any `note:` lines, then `ok: N experiment(s) in J job(s); commit
...; environment ...` and exits 0, or `error: N problems:` with the list and
exits 2.

`validate` never reads the files of a `copy_from_here` source. A copy's
content key (which names its place in a datasets cache, and tells whether
the host has it already) is worked out when the mission is launched, as the
launch's first step after its host checks: `validate`, `render`, and the
control room's previews show a cache copy's place as
`<cache>/<content key>/<path>`. `validate --check-uploads` reads them now,
as a launch would, and prints each copy's key, size and place.

Reading a source hashes every file the first time; later launches only
compare each file's size and timestamps with a cache
(`~/.cache/naavik/hashes.sqlite3`) and read only what changed.
For large datasets the progress line says which is happening:
`checking ...: 120,000/1,281,167 files, 14.2 GiB (0 hashed, 120,000
unchanged since the last run)`; in the control room it is the launch
operation's progress bar (`operation.amount_done` events). An interrupted
run keeps what it hashed. Give a huge, fixed dataset a `content_version` to
skip reading it entirely.

What `validate` cannot know, because it stays offline, `launch` checks
next: the site interpreter's identity over SSH, which environments and data
are already on the host, that `already_on_host` paths exist (preflight), and
whether the scheduler accepts the job (on Slurm: the account, partition, and
limits; with `builtin`: the runner's `python3` and the GPU pool).

**Part of a mission file.** `--job JOB` and `--recipe JOB/RECIPE` (each
repeatable, on `validate`, `render`, and `launch`) make only those recipes
into experiments, for example the short ones here and the long ones on a
cluster:

```bash
naavik launch missions/arch.yaml --job short --host workstation
naavik launch missions/arch.yaml --recipe long/full --host cluster
```

Experiments keep the names and numbers the whole mission file gives them,
and the config files they record are the whole file's, so the parts compare
as one launch. The receipt records the `selection`.

`render` runs the same checks and writes the launch directory it would
stage (job scripts, experiment configs, `plan.json`, `tasks.tsv`) to
`--output`, which must be empty or missing, so you can read exactly what
would be sent.

## 6. What `launch` does

1. Checks that `ssh` and `rsync` are installed (for an SSH host), and that
   this rsync takes `--protect-args` and `--info=progress2` (rsync 3.1 or newer;
   macOS's own rsync does not: install one with `brew install rsync`), then
   compiles the mission file (the same checks as `validate`).
2. Checks the site interpreter's identity, then which environment, copies,
   and prepared data are already ready.
3. Claims a new launch directory, stages the exact commit (a Git bundle),
   and writes the plan files.
4. Shows a summary (experiments, environment, copies and their size) and
   asks for confirmation (`--yes` to skip; required when not interactive).
5. Copies pending data, runs login-node steps, preflights a ready
   environment, then submits the jobs: environment build -> data
   preparation -> one array per job. A failed job cancels its dependants.

Each step prints a timestamped progress line (staging, login-node steps,
every submitted job). Copies show rsync's live progress on a terminal and,
elsewhere (an IDE console, a log), a line every 30 seconds; the last line
says how many files were sent and how many were already there.

**Interrupted copies resume.** A copy goes to a fixed location and is marked
ready only when it completes, so nothing ever runs on partial data. Run
`launch` again: rsync skips the files already there and continues the
partial one. While a copy is incomplete, `<location>.tf-hpc-pending` records
which content it is; if the local data has changed since, `launch` refuses
to resume (rsync never deletes at the destination, so files you removed
would stay) and says what to delete.

**Ctrl-C** during `launch` is recorded in the receipt. Jobs already
submitted are cancelled, so no partial launch runs. If an `sbatch` was in
flight, the receipt says `needs reconciliation` with the `squeue` query to
check it; otherwise `failed`.

The receipt (`~/.local/state/naavik/submissions/<launch-id>.json`,
mirrored as `receipt.json` in the launch directory) lists every job
submitted. If a submission's outcome is uncertain (a dropped connection),
nothing is retried; the receipt says `needs reconciliation` and prints the
`squeue --name=...` query that finds the job.

### One session file, followed: `naavik launch --session`

(To run a session here without a launch, as one run, use
[`naavik run CONFIG`](04-configuration.md#running-a-config).)

```bash
naavik launch --session configs/model/vit-attnpool.yaml \
    --override optimizer:optimizer.kwargs.lr=3.0e-4 --note "attention pooling"
```

`naavik launch --session CONFIG` runs one session file as a launch of one experiment, from
the **generated mission file** naavik makes from it (the mission is the session file's: its
launches are listed under its path, `naavik launches --file CONFIG`, and the control room
shows it as a mission, marked generated; each receipt keeps the text it generated), built
from the project file at the root of the repository holding `CONFIG` (it is
required; [`naavik init`](00-naavik-first-run.md#launch-it-on-a-host)
writes one, and a host for this machine): job `run` (kept: its experiments are addressed by it), one recipe named after the file
(`run/vit-attnpool/000`), with every GPU of the host's pool and no
limits (`--gpus N`: only N, `--walltime`: a limit). It waits until the whole
pool is free and holds it until it ends; `ddp.world_size` decides how many
workers start, and needs at most the pool. A Slurm host needs an allocation,
so it takes a mission file instead. The host is `--host`, else the hosts
file's `default_host`. Everything
else is `launch`: the same checks, the same staging, a receipt, a run record.
It asks only when the copies exceed `confirm_uploads_over` (`--yes` skips
that too).

- `--override PATH=VALUE` sets a path in the session;
  `--override component:PATH=VALUE` a path inside that component's entry,
  wherever it is listed (the mission file's [addresses](#2-the-mission-file-committed));
  a list item by its key, `optimizer:param_groups[match=backbone.*].kwargs.lr=0.1`.
  `VALUE` is YAML, read as a session file is: `3e-4` and `3.0e-4` are both
  numbers (quote it for the string), as in the mission file. Repeatable.
- `--note TEXT` is the launch's `note`: kept in the receipt and in the run
  record (`naavik runs show` prints it).

It then **follows the experiment**: its log as it grows, then a last line
such as `run/vit-attnpool/000: done`, and exits with the experiment's exit
status (`1` when it ended without one: cancelled, no record). This works the
same on every host. **Ctrl-C** cancels the experiment (as `naavik cancel
--experiment`) and keeps following until it stops (mid-training it saves and
ends `interrupted`); a **second Ctrl-C** stops following, and prints the
`naavik logs <launch-id> <experiment> --follow` command to resume.
`--detach` returns once the experiment is launched.

With `--code-from working_tree`, `naavik launch --session` runs your
working tree as it is: no commit is needed for a quick try, and the snapshot
keeps exactly what ran.

### Running after another launch: `after`

```yaml
after:
  - arch-20261118T090000Z-9e04101571a2
```

A mission file's `after` lists missions this one runs after (a quick run
says it as `naavik launch --session CONFIG --after LAUNCH`). Its jobs are
submitted at once and wait in the queue for every job of those launches not
yet ended; they run only once those succeeded, the scheduler's own "after
these succeeded" (Slurm's `afterok`; the `host` scheduler's runner waits
the same way). If one of them does not complete -- an experiment fails, is
cancelled or stopped at its time limit -- the jobs waiting for it are
cancelled (Slurm) or end without running (`host`), and `status` shows it.

`launch` checks first: each launch named was made from this machine
(it has its receipt), on the same host (job references mean nothing on
another), and none of its experiments ended without succeeding (one
`failed`, `interrupted`, `cancelled`, `not started`, or `ended without a
record` would never let it run: resume or fix it first). A launch that has ended
successfully is waited for by nothing. The receipt records what it waited
for (`after`: each launch and its jobs).

Every job of the launch waits, its setup job included. What runs on the
login node (an environment built there, `prepare` steps at `location:
login`) runs when it is launched, not after the other.

**Analysing a training launch when it ends.** A recipe may take its
checkpoints (`from_mission`) from a mission it runs after: launch the
analysis while the training is queued or running, and it runs once the
training has succeeded, on the checkpoints it wrote. Those do not exist when
the analysis is compiled, so each source experiment makes one experiment
whose checkpoint its task chooses when it starts: with `checkpoint: latest`
the experiment's newest complete checkpoint, with a list of iterations the
one at each (an experiment per iteration). The task writes the path at
`into`, keeps its choice (`source.json` beside its config, so a resume
analyses the same checkpoint) and records it as its source, as a checkpoint
chosen when compiling is; `validate` notes "each checkpoint ... is chosen
when its task starts". A task whose checkpoint is not there fails, saying
which iterations the experiment has. `checkpoint: all` is refused: how many
experiments it would make is not known before the training has run. The
training must be on the same host (as `after` requires), and the launch's
naavik must be one that chooses checkpoints at start (its setup says so
otherwise). In the control room, a running training launch's page has
**Analyse when it ends** under **New analysis** (beside **Analyse selected checkpoints**):
it opens the launch box on such an analysis, a launch of the analysis
session file's own mission; in a mission file, the builder's **Run after
it** on a recipe's `from_mission` turns the waiting on or off. The cards of
analyses not ended yet say their state; their results are shown when they end.

In the control room, the sweep builder's **After** picks the launches a
mission file runs after, and a mission's page says what it runs after and
what runs after it.

## 7. Keeping track of your launches

Every `launch` leaves a **receipt**: a small JSON file describing the
launch (when and from where it was launched, its host, commit, experiment
count) and every job it submitted, with its job ID. Receipts live in
`~/.local/state/naavik/submissions/<launch-id>.json` (or
`$XDG_STATE_HOME/...`), and a copy is kept in the launch directory on the
host as `receipt.json`. Two commands read them; neither changes anything.

| Command | Shows | Connects to the host |
|---|---|---|
| `launches` | every launch, one line each | no |
| `launches --live` | ... plus what each launch is doing now | yes, once per host |
| `launches --experiments` | ... plus every experiment of every launch | yes, once per host |
| `status <launch-id>` | one launch in detail | yes |

### All your launches: `launches`

```bash
naavik launches
```

```
launch                                  launched          host       experiments  submit
ssl-dino-20261015T091200Z-3f2a1c9e4b7d  2026-10-15 09:12  bigred200  4            submitted
vit-probes-20261014T220100Z-9a8b7c6d5e4f  2026-10-14 22:01  bigred200  24           submitted
vit-probes-20261014T214000Z-9a8b7c6d5e4f  2026-10-14 21:40  bigred200  24           staged (declined at confirmation)
imagenet-20261013T014700Z-1c2d3e4f5a6b  2026-10-13 01:47  bigred200  8            failed (rsync not found on this machine's PATH; ...)
```

Newest first, from the receipts on this machine; it works offline and needs
no host settings. The `submit` column is how the launch itself ended:

| `submit` | Meaning |
|---|---|
| `submitted` | every job was accepted by the scheduler |
| `staged (...)` | the launch was prepared but not submitted (declined, or over `confirm_uploads_over`) |
| `failed (...)` | the launch stopped with an error; jobs already submitted were cancelled |
| `needs reconciliation (...)` | an `sbatch` had an uncertain outcome; check with the `squeue --name` query in the receipt |
| `launching` | `launch` is still running: building, staging, uploading, submitting |
| `submit interrupted` | `launch` ended before it could record an outcome (killed, or an unexpected error) |
| `launching or interrupted` | one of these two; which cannot be told from here |

A launch holds its lock until it ends, and that is read from
Linux's list of locks (`/proc/locks`), never by taking the lock. So it is
known only on the machine, and in the container, the launch runs on; a
launch made elsewhere (`--remote`), or by an earlier naavik, says
`launching or interrupted`, as does any launch where there is no
`/proc/locks`. Both `status` and the launch's page in the control room then
say where the launch was, the last thing it said, and what to do, and an experiment it has not come to
is `not submitted yet`. `launches --active` lists a launch still launching too.

### One mission file's launches, and the version each ran: `--file`

```bash
naavik missions --file campaigns/vit/missions/sweep.yaml
```

lists only the launches made from that file (a path from the working
directory, or absolute; the file need not exist any more), and only those
launched from this repository. A session file launched by itself (`launch
--session`) is launched as its **generated mission file** and listed under
the session file's path.

A file is edited between launches, so each launch also records the
**version** of the file it ran: the ID Git gives the file's content at the
commit it launched (for a working-tree launch, its snapshot's commit).
Launches with the same version ran the same file, whatever else changed in
the repository in between; `--json` shows it as `mission_file_version`.
Launches from before naavik recorded it are looked up in their repository at
their commit; when that commit is gone the version is unknown and listed
empty. The same version can still run other code or session files when its
commits differ, so a launch's commit (`sha`) stays the full answer.

The bridge serves the file as a launch ran it
(`/api/v1/missions/<launch>/mission-file`) and how it differs from another
launch's (`.../mission-file/difference?compared_with=<launch>`) or from the
file as it is now (no `compared_with`).

### What they are doing now: `--live`

```bash
naavik launches --live
```

```
launch                                  launched          host       experiments  submit     now
ssl-dino-20261015T091200Z-3f2a1c9e4b7d  2026-10-15 09:12  bigred200  4            submitted  running: 2 running, 2 pending
vit-probes-20261014T220100Z-9a8b7c6d5e4f  2026-10-14 22:01  bigred200  24           submitted  finished: 20 done, 3 interrupted, 1 failed
vit-probes-20261014T214000Z-9a8b7c6d5e4f  2026-10-14 21:40  bigred200  24           staged     not submitted
```

`--live` makes one SSH connection per host, whatever the number of launches:
one query of the scheduler for all your jobs, and one command that reads
every listed launch's experiment records. The `now` column summarizes the
experiments:

- `running: ...` / `queued: ...`: some experiments are still in the
  scheduler's queue (`queued` when every one of them is still waiting to
  start). Any Slurm state other than a final one (completed, failed,
  cancelled, timeout, out of memory, node failure, preempted, ...) counts as
  still in the queue, including held, suspended, and requeued jobs;
- `finished: ...`: none is left in the queue; the counts say how they ended;
  the control room says it in a word: **succeeded** (every experiment done),
  **partly failed** (some done, the others failed, ended without a record or
  did not start; listed under its own heading, its badge red), **failed** (none
  of them done, or a step failed), **cancelled** or **interrupted**;
- `(setup failed)`, `(prepare-... failed)`: a step the experiments depended
  on failed, so they were cancelled;
- `needs reconciliation: ...`: an `sbatch` had an uncertain outcome, so a
  job may exist that the receipt does not know; check with the `squeue
  --name` query in the receipt (`status` prints it) before launching again;
- `not submitted`, `submit failed`: nothing ran.

If a host cannot be reached over SSH (a missing or unreadable key, an empty
agent, no open control connection for two-factor login), every command that
connects says so with SSH's own reason and what to check, e.g. `error:
cannot reach bigred200 over SSH: me@h: Permission denied (publickey).`, and
exits non-zero. `launches --live` checks the connection even when this
machine has no receipts; a plain `launches` never connects, and an empty
list notes that it shows only launches made from this machine.

When a launch's state cannot be known, `now` says why instead of guessing:
`? (cannot read <host>: ...)` for a host that cannot be reached, `? (launch
directory ... not found ...)` when the launch directory or an experiment
table is gone (deleted, purged from scratch, or the receipt points at
another host; it adds when the launch's jobs are still in the queue), or
`? (...receipt...)` for a damaged receipt. Other launches are unaffected.

The hosts are asked at once, so the slowest one sets how long `--live` takes,
not their sum. What each said is kept beside the launch (`launch-states.jsonl`
in its folder of mission files, written only when it changed and, when it did
not, at most every ten minutes to say it was seen again): that is the launch's
**observed state**. A launch whose observed state is **final** (every
experiment has ended, none is queued, for every job the receipt has) is not
asked about again, and is shown as last observed; a `resume` or `extend`
adds jobs, so the launch is asked about again. A run stopped (interrupted,
cancelled) leaves the queue a little before its record is seen: one that was
in the queue and is then said to have `ended without a record` is asked about
again until its host says the same a minute later, and only then is it final
(one seen so more than seven days ago is left as it is). A host that cannot be read
leaves the last observed state shown, with when it was observed and why it
is not known now: `running: 2 running (as observed at 2026-10-15 09:40; now
cannot read bigred200: ...)`.

### Every experiment: `--experiments`

```bash
naavik launches --experiments --since 1d
```

```
launch                                 launched          host       experiments  submit     now
listing-20261015T012123Z-97dfad756615  2026-10-15 01:21  bigred200  3            submitted  running: 2 running, 1 done
    experiment     values                     state    detail
    cpu/seeds/000  session_config.rng_seed=1  done     /N/scratch/.../tasks/cpu/seeds/000/sessions/session_...
    cpu/seeds/001  session_config.rng_seed=2  running  job 8565732_1
    cpu/seeds/002  session_config.rng_seed=3  running  job 8565732_2
```

Each launch is followed by its steps (`setup`, `prepare-...`) and
experiments: the experiment's name (`<job>/<recipe>/<NNN>`), its varied
values, its state, and a detail. `--experiments` implies `--live`.
Experiment states:

| State | Meaning | Detail |
|---|---|---|
| `pending`, `running` (and other Slurm states) | in the scheduler's queue | the job or array element, e.g. `job 4711_3` |
| `done` | exited 0 | its run directory |
| `failed (exit N)` | exited non-zero | the last line of the error |
| `interrupted` | stopped by the early-stop signal before the time limit, or by `scancel --signal=USR1` | |
| `ended without a record` | the job (a step's too) ended without writing its record: killed for memory or time, the node failed, or a command before it failed | the log to read, or the builtin scheduler's own reason |
| `not started` | a step it waits for (`setup`, `prepare-...`) did not complete, so it never ran; `resume` has nothing to continue: correct the cause and launch again | the step, its error, and the `naavik logs LAUNCH STEP` that shows its log |
| `cancelled` | cancelled before it ran (for example, its environment build failed) | |

Step states are the same wherever a step runs (a job, or the login node,
as its `build_on` says); a step's row also says where it runs:

| State | Meaning | Detail |
|---|---|---|
| `waiting` | not started yet: in the queue, or on the login node waiting for the step before it | why, when its scheduler says |
| `held` | a job held until a step on the login node succeeds; that step releases it (or cancels it when it fails) | if that step ended without releasing it, how to cancel it |
| `running` | running, as a job or on the login node | the job, or `on the login node` |
| `done` | it built the environment or prepared the data | its location |
| `reused` | the environment or data was ready already (or made ready meanwhile by another launch) | its location |
| `failed`, `cancelled` | as for an experiment | |

Launches made before steps were handed over to the host say
`built`, `prepared`, `ran on login` (now `done`) and `already ready`
(now `reused`) in their records; status shows them in the new states.

### Choosing what to list

| Option | Lists |
|---|---|
| `--since 30m` / `12h` / `7d` / `2w` | launches made within that time |
| `--name TEXT` | missions whose id contains `TEXT` (ids start with the mission file's `name`) |
| `--active` | only launches with queued or running experiments (implies `--live`) |
| `--limit N` | the newest `N` |
| `--json` | the same information as JSON (with `--experiments`, every experiment), for scripts and notebooks |
| `--receipts DIR` | receipts from another directory |

For example, `launches --active` answers "what is running right now", and
`launches --experiments --name vit-probes --limit 1` shows the latest sweep
experiment by experiment.

### Launches made from other machines: `--remote`

Receipts are per machine: a launch made from your laptop is not in the
list on a workstation. `--remote` also reads the receipts kept in the
mission directories on the host (under its `missions_directory`) and adds
the launches that are missing here, with a `from` column naming the machine
that launched them:

```bash
naavik launches --remote --live
```

`--remote` needs a host (`--host`, or the hosts file's `default_host`). So
do `--live` and `--experiments` for receipts written before receipts
recorded their host; newer receipts carry it.

### Every host at once: `--all-hosts`

```text
$ naavik launches --all-hosts
launch                      launched          host         from          experiments  note               submit
arch-20261118T090000Z-...   2026-11-18 09:00  workstation  this machine  6            attn pool vs base  submitted
arch-20261118T090500Z-...   2026-11-18 09:05  cluster      laptop        8            attn pool vs base  submitted
?                                             lab-box                                                    (cannot list: cannot reach lab-box over SSH: ...)
```

Every host of the hosts file, one connection each: the launches in its
`missions_directory` beside the receipts here (each mission once), with
the `from` column of `--remote`. A host that cannot be listed (out of reach,
a mistake in its settings) is one `?` row giving the reason and an `error:`
line; the others are listed all the same, and the exit status is 1. It
combines with `--live`, `--experiments`, and `--json`, not with `--host` or
`--remote`.

The `note` column shows a launch's note (`naavik launch --session --note`, a mission
file's `note`) when some launch has one; `status` prints it as a `note:`
line.

### One launch in detail: `status`

```bash
naavik status <launch-id>       # or the receipt's path
```

```
launch vit-fine-tuning-20261011T030035Z-2926f55be79e: submitted | /N/scratch/...
experiment         values                 state            detail
setup                                     built            /N/scratch/me/naavik/envs/ea3c...
probes/frozen/000  lr=0.001 rng_seed=41   done             .../sessions/session_...
probes/frozen/001  lr=0.001 rng_seed=42   running          job 4711_1
probes/frozen/002  lr=0.0001 rng_seed=41  failed (exit 1)  ValueError: ...
```

The same rows as `launches --experiments`, for one launch, with its host
and directory. `status` connects to the host recorded in the receipt,
whatever your default host is; the hosts file is read only for receipts
written before receipts recorded their host, and a `--host` that points at a
different one is refused rather than queried. A launch whose directory is
gone is an error, not a list of experiments without records. (Values are
shortened above; both print each varied value's path, such as
`optimizer.kwargs.lr=0.001`.) In a launch that uses more than one session
config file, the values start with the experiment's file,
`config=configs/model/vit-attnpool.yaml ...`, and `--json` gives it as
`config_file`.

### Logs

```bash
naavik logs <launch-id>  probes/frozen/001             # the latest attempt's log
naavik logs <launch-id>  probes/frozen/001 --attempt 1
naavik logs <launch-id>  setup --follow                # a step; Ctrl-C stops following
```

An experiment's log is `<launch-dir>/logs/<job>/<job id>_<index>.out` on
the host (a step's `<launch-dir>/logs/<step>/<job id>.out`, or
`login.out` there when it ran on the login node); `logs` finds it from the
receipt and reads it where the launch ran, also while a step still runs.
(Steps that ran on the login node before naavik kept their output have none.)

In the control room, an experiment's **Logs** tab and a setup step's **Show
log** show it **Formatted** or as a **Terminal** does (the choice is kept in the
browser). Formatted, an experiment's log has each traceback folded under the
exception it ends in, Python warnings that follow each other folded together, and
a progress bar once, as last written; a setup log has each step under its title.
Above it are how many errors and warnings there are: each goes to the next one.
It follows the end while you are there. A long log opens on its last 256 KiB;
**From the start** reads all of it.

### Steps on the login node

An environment built on the login node, and a `prepare` step at `location:
login`, are started there detached from the launch's connection, and the
launch ends: it says what it handed over and how to follow it. The steps
run one after another, in the launch's order. A login-node preparation
also waits for its environment build when that runs as a compute job. A
job that needs a login-node step is submitted held,
and the last of the steps it needs releases it when it succeeds, or cancels
it when it does not (so nothing runs on an environment that was not built).

- Follow them with `naavik status LAUNCH` (`waiting`, `running`, `done`,
  `failed`; see [step states](#choosing-what-to-list) above) and their output
  with `naavik logs LAUNCH STEP`.
- A step that is not running on the host any more, or that gives no sign of
  life for two minutes, `ended without a record`: the host ended it. Some
  sites end background processes when you log out; use
  `build_on: compute_node` there. Its held jobs stay held: status says so,
  and `naavik cancel LAUNCH` cancels them.
- `naavik cancel LAUNCH` stops the steps still running too; a stopped step
  cancels the jobs held for it.
- A Ctrl-C while the launch hands its nodes over cancels the jobs it
  submitted and stops the steps it started.
- A new launch of the same environment while a step builds it waits for it
  (from the same login node; from another, where it cannot be checked, it is
  refused, naming the lock).

### Events

```bash
naavik events <launch-id> probes/frozen/001                         # its session's events
naavik events <launch-id> probes/frozen/001 --type 'checkpoint.*'   # only checkpoints
naavik events <launch-id> probes/frozen/001 --follow                # to the session's end
naavik events <session-dir>                                          # a session on this machine
```

`events` prints the experiment's latest session's events (a resumed attempt
continues the same session) as one JSON line each, exactly as recorded, read
where the launch ran: pipe them into `jq` or a script. `--type` takes shell
patterns and may be repeated. `--follow` keeps printing until the session's
writer closes; Ctrl-C stops following, not the session.

A launch also has events of its own (their types keep the earlier word): `mission.launch_progress` (each line of
what the launch does, from when its receipt exists; what a step prints is in
the step's log), `mission.launch_ended` (its status, and why it failed; none
when it was killed), `mission.submitted` (launch),
`mission.experiments_ended` and `mission.attempt_started` (resume, extend)
and `mission.cancel_requested` (cancel), kept on this machine in `missions/<launch-id>/events.jsonl` beside the
receipts directory. They are written by the commands run here, so an
experiment that stops on its host (interrupted at a time limit, failed)
is no event of the launch's until a resume or extension submits it again:
`mission.experiments_ended` then says how each ended (its `states`, their
`details`, and the attempt that ended), just before the new attempt.

Each step (`setup`, `prepare-...`) writes events of its own on the host, as
it runs (as a job or on the login node), into
`<launch-dir>/nodes/<step>/events.jsonl`: `step.started` (where: `job`
with its job, or `login` with its process), `step.stage_started` and
`step.stage_ended` for each stage (`wait_for_lease`, `create_environment`,
`install_requirements`, `check_requirements`, `preflight`, `prepare_data`,
`mark_ready`; how it ended, `done` or `failed`, and how long it took),
`step.released` (a step on the login node: the held jobs it released, or
cancelled when it did not succeed) and `step.finished` (`done`, `reused`,
`failed` or `cancelled`, as status shows the step, and its error). The
bootstrap writes them with no environment, standard library only. They
notify: a step's state still comes from its record, and a store that cannot
be written never fails the step.

The bridge reads them on the host. `GET /api/v1/missions/<mission>/steps/<step>/events`
streams a step's events as they are written (404 for a node that is not a
setup step). `GET /api/v1/missions/<mission>?setup_stages=true` adds two
fields to the launch's status: `setup_stages`, each step's applicable stages
in order with their state (`pending`, `running`, `done`, `failed`, `stopped`,
`blocked`, or `unknown` when nothing confirms it), from its latest
execution; and `setup_releases`, what each login-node step did with the jobs
held for it (`release` or `cancel`, and for each job whether its scheduler
did it and what it said). A reused step lists only the stages it ran. The
launch page shows both under each setup step.

Launch, resume and cancel change a launch one at a
time: while one runs, another is refused with who is running it (`launch
... is being changed by resume (cli, pid ...)`); try again once it has
finished. What `resume`, `cancel` and `fetch` show before asking is what
they do: once answered, each looks again (`resume` and `cancel` while
holding the launch), and when it would now do something else (another
resume ran, a job ended, a checkpoint appeared) it does nothing and says
what changed (`... changed since this was prepared (no longer: ...; now
also: ...)`); run it again to see what it would do now.

`resume` (a retry too) and `extend` check that the host can still run the
launch. Importing the project's components there can take minutes on a shared
filesystem, so what the last check that passed found is kept with the launch
(`preflight.json`, or the setup step's record) and used again while the
environment is complete, the staged source has no changed or missing file, and
the data paths exist; otherwise, or when the source cannot be read within 30
seconds, the full check runs. An environment naavik does
not manage is always checked in full, once per resume.

Every log line written by naavik on the host starts with `[hpc ...]` (`[hpc
setup ...]`, `[hpc prepare ...]`) and a UTC time. An experiment's log opens
with its name, varied values, commit, host, and GPUs, and closes with
`finished: exit N (ok|failed|interrupted)` and the record's path; the
wrapper adds when the scheduler's advance signal arrived and the
experiment's exit status. Environment build and data preparation logs show
each step, whom they are waiting for when another job holds the lease, and,
on failure, a single `FAILED:` line.

### What failed, and how: `failures`

```text
$ naavik failures arch-20261118T090000Z-9e04101571a2
3 experiments: RuntimeError: CUDA out of memory. Tried to allocate <n> GiB on device <n>
  short/base/001  failed (exit 1)
  short/base/004  failed (exit 1)
  long/full/002  failed (exit 1)
1 experiment: failed (exit 137)
  long/full/000  failed (exit 137)
```

Groups a launch's failed experiments by how they failed: the last line of
the exception each one's record holds, with numbers, paths and hex ids
masked (`<n>`, `<path>`, `<hex>`), so the same failure with different
values is one group. One without a recorded error (killed from outside,
such as by the kernel when out of memory, or a job that ended without a
record) is grouped by its state. It reads what `status` reads, so it
connects once and reads no log; `--json` gives each experiment's whole
error. In the control room, a launch's page groups its failures when you
click **Group its failures**: each group's signature and count, its
experiments (each linking to its page and log), and an example error.

### GPU time: `gpu-hours`

```text
$ naavik gpu-hours arch-20261118T090000Z-9e04101571a2
arch-20261118T090000Z-9e04101571a2: 14.20 GPU-hours, from the runs of 5 of 6 experiments in gpubox:/data/naavik/batches/arch-20261118T090000Z-9e04101571a2/run_records
  long/full/000  attempt 1  2 GPUs  3.10 GPU-hours  01JDX...
  long/full/000  attempt 2  2 GPUs  6.40 GPU-hours  01JDY...
  short/base/001  attempt 1  1 GPU  1.20 GPU-hours (so far: running)  01JDZ...
  ...
1 experiments have no run here; `naavik runs sync` brings those an earlier naavik recorded on a host
```

A launch's GPU time, from the run records of its experiments' runs, read
on its host: every attempt, each its run, the distinct GPUs its
workers used (two ranks on one GPU count once; a run on CPUs counts none)
times its hours, from its start to its end. A run still going counts to now
and one that ended without its end recorded counts to its last event, each
marked `so far`. It says how many of the launch's experiments have a
run, so one that could not be read is never counted as none. Runs an earlier
naavik recorded are in the host's own registry and arrive with `naavik runs sync`. `--json` gives each run.
In the control room, a launch's page has a **Usage** section: its GPU
time by run (each linking to the run), which experiments have none, and its disk
use when you click **Measure its disk use** (read on its host, so only when
asked).

**Notify me**, on a launch's page, has this browser tell you of each
change of the launch's status while a tab of the control room is open, on
whatever page it shows. It is kept in the browser, not by the bridge, and
asks the browser's permission the first time; a browser that blocks the
control room's notifications leaves it off.

### Disk: `disk-use`

```text
$ naavik disk-use arch-20261118T090000Z-9e04101571a2
arch-20261118T090000Z-9e04101571a2: 41.2 GiB in /scratch/me/hpc-runs/arch-20261118T090000Z-9e04101571a2 on cluster
    12.1 GiB  long/full/000
     9.8 GiB  long/full/002
    ...
```

How much disk a launch takes on its host: its directory (its experiments,
setup and logs) and each experiment's, the largest first, read there with
one read-only `du -sk`. A launch whose directory is gone (cleaned) says so
and exits 1. `--json` gives the sizes in KiB.

### Stars, tags and notes: `annotate`

```bash
naavik annotate arch-20261118T090000Z-9e04101571a2 --star
naavik annotate arch-20261118T090000Z-9e04101571a2 short/base/001 --tag diverged
naavik annotate arch-20261118T090000Z-9e04101571a2 --note "lr too high after 2k"
naavik annotations --starred          # or --tag diverged; --json
```

A launch, one of its experiments, or a run (by its run id) can be
starred, tagged, and given a note; `--unstar`, `--untag TAG` and
`--clear-note` take them back, and a new note replaces the old one. They are
kept on this machine (`$XDG_STATE_HOME/naavik/annotations/`), apart from
what they are about: a record stays as it was written. The command line and
the control room write them alike: in the control room, a star and the tags
show beside each launch, experiment and run where they are listed; the
page of each one stars it, adds and removes its tags, and saves or clears
its note; and **Starred & tagged** lists everything annotated, only the
starred or one tag's when asked.

### Cancelling: `cancel`

```bash
naavik cancel <launch-id>                     # every job still queued or running
naavik cancel <launch-id> --experiment probes/frozen/003 --experiment probes/frozen/004
```

`cancel` lists what it will stop and asks (`--yes` skips the question; it is
required when not interactive). It acts only on jobs the scheduler still
lists, and says which had already ended. Running experiments get the
scheduler's stop (Slurm: `scancel`; a builtin runner sends the early stop
signal first, so the experiment stops cooperatively and records
`interrupted`, then kills what is left). The receipt records what was
cancelled: `status` shows an experiment cancelled with `--experiment` as
`cancelled`, even while its job runs on for the others.

### Deleting a launch: `delete`

```bash
naavik delete <launch-id>                     # its records on this machine, kept in the version history
naavik deletions list                         # every deletion, newest first
naavik deletions restore <deletion-id>        # everything it removed, back as it was
```

`delete` removes a launch's records from this machine (its receipt, state,
stars, tags and notes) after showing the plan, and asks as `cancel` does.
Its results stay on its host. A launch still running, or one another
launch runs after or analyses, is not deleted until that is dealt with.
Deleting a mission file deletes the launches made from it with it. Nothing
is lost: [Deleting and restoring](../concepts/campaigns.md#deleting-and-restoring).

## 8. Results

```
<missions_directory>/<launch-id>/
  groups/<job>/tasks.tsv          # array index -> experiment, varied values, config
  tasks/<job>/<recipe>/<NNN>/
    config.yaml  variant.json  record.json
    sessions/session_<timestamp>/ # checkpoints, events, ...
  logs/<job>/<job id>_<index>.out
```

(The directory layout keeps its earlier names, `groups/` and `tasks/`, so
launches made before the renames read the same.)

`record.json` ties each result to its commit, config, environment, and exit
status. To work with results on your machine, `fetch` them (section 11). In
configs that run on a cluster set the `tensorboard` component's `serve:
false`, then view a whole launch at once:

```bash
ssh -L 6006:localhost:6006 bigred200
tensorboard --logdir <launch dir>/tasks --port 6006
```

## 9. Interrupts and time limits

Each experiment gets an early signal from its scheduler
(`process_timeout_on_join` plus the job's `stop_grace_period`, default 120s,
before the time limit); Slurm and the builtin runner both send it. The
experiment wrapper turns it into a cooperative stop of the engine; the
experiment records `interrupted` and exits non-zero. The latest periodic
checkpoint is kept. At the limit itself, Slurm's SIGTERM or the builtin
runner's kill stops everything without that grace, so leave enough
`stop_grace_period` for one iteration.

## 10. Resuming unfinished experiments

An experiment stopped by its time limit (`interrupted`) or killed (`ended
without a record`, e.g. out of memory or time) can continue from its latest
checkpoint:

```bash
naavik resume <launch-id> --walltime 2-00:00:00
```

```
resume vit-probes-20261014T220100Z-9a8b7c6d5e4f as attempt 2: 3 experiment(s)
  probes/frozen/001   interrupted             from iteration 35640/89124  tasks/probes/frozen/001/sessions/.../checkpoints/...
  ...
  job probes: walltime 2-00:00:00, 1 GPU(s), 8 CPU(s), 64G
Resume? [y/N]
```

What it does:

1. Picks the launch's experiments that are `interrupted` or `ended without
   a record`, and those `cancelled` with the launch before their session
   wrote a record (they never ran). Failed ones are left out (resuming
   repeats their error); add `--include-failed` after fixing the cause, or
   name experiments with `--experiment <name>` (repeatable; one cancelled on
   its own with `cancel --task` too). A finished
   experiment is never resumed. One with no checkpoint (it never got that
   far, or never ran) is skipped, unless `--restart` is given: it then runs
   again from its config as the new attempt (`restart from its config (no
   checkpoint)` in the summary; its record says `restarted`).
2. Finds each experiment's newest **complete** checkpoint (one with its
   `manifest.json`; a checkpoint still being written is skipped) under its
   sessions directory, by iteration. Experiments that cannot resume are
   listed with the reason: no `checkpointer` in the config, no checkpoint
   written yet, a checkpoint already at the run's total iterations, or an
   explicit `checkpointer.checkpoints_dir` (not searched; pass
   `--checkpoint <experiment>=<path>`). The total is the one the checkpoint's
   manifest records (`total_iterations`), which counts extensions and a
   length given in `epochs`. A checkpoint written before manifests recorded
   it falls back to the config's `max_iterations`, or to `?` when the config
   gives `epochs`.
3. Checks the host can still run them: the launch's source checkout and
   environment are there, and its framework supports resuming (launches
   whose environment predates `resume` are refused: launch the mission again).
   Without names it refuses while any job of the launch is still queued or
   running. Experiments named with `--experiment` need only their own jobs to
   have ended, and the steps those run after (setup, data preparation): the
   launch's others are not touched, and are noted before you confirm. The new
   attempt is a job of its own, so its `max_parallel_experiments` counts
   beside that of the job still running.
4. Submits one scheduler job per job (on Slurm, a job array) with exactly
   those experiments, as **attempt 2** (then 3, ...), in the same launch
   directory, with the same environment, experiment wrapper (early-stop
   signal, logs), and scheduler settings. The scheduler settings (on Slurm:
   account, QoS, partitions, and `sbatch_options`) come from the
   launch's own plan, so editing or switching hosts afterwards does not
   change them, and no hosts file is needed to resume. A submission that
   fails part-way cancels only that attempt's jobs, and its experiments stay
   resumable. Each experiment runs the engine with `--resume-session
   <checkpoint>`: weights, optimizer, learning-rate schedule, RNG, and data
   position continue exactly, in the same session directory.

Only the attempt's resources may change: `--walltime`, `--cpus`,
`--memory`, `--max-parallel`. The session config and the number of GPUs
stay as they were (a resumed session continues unchanged). `--dry-run`
shows the summary and the job scripts without submitting; `--yes` skips the
question (required when not interactive).

Afterwards `status` and `launches --experiments` follow each experiment's
latest attempt (`running  job 150_0 (attempt 2)`, then `done ... (attempt
2)`), and `launches` shows `submitted (attempt 2)`. The experiment's
`record.json` describes the latest attempt (`attempt`, `resumed_from`) and
keeps the earlier ones under `previous_attempts`; the receipt lists every
attempt (`attempts`), with its jobs, experiments, checkpoints, and
resources, under the same transactional rules as `launch`.

In the control room, a launch's page has **Resume** and **Resume or
restart** (every experiment the page shows interrupted, ended without a
record or cancelled, named: also one cancelled by itself before it ran,
which `resume` picks only when named) and, when experiments failed,
**Retry failed (N)**: it resumes
exactly those, each from its newest complete checkpoint or, with none, from
its config (`--experiment ... --restart`); fix what made them fail first. A
failed experiment's own page has **Retry** for it alone. Each shows what it
would do before you confirm. **Resume** on the launch's page waits while the
launch still has jobs in the queue; **Retry failed**, and **Resume** and
**Retry** on an experiment's own page, go ahead while its other experiments
run. **Run history**, first in the page's run phase, lists its
attempts: the launch itself, then each resume, retry or extension, with when
and where from it was made, how its submission went, the experiments it ran
(each from its checkpoint or its config) and what its jobs asked for; the
header's attempt count opens it. On the run tree, a run whose state is a
later attempt's has a small `↻2` beside its status (*running (attempt 2)*
on hover). A run stands as its latest attempt does from the moment it is
resumed: queued while its new attempt waits (keeping the line its last one
drew), running once it runs; how its last attempt ended is not shown as its
state, here or on the experiment's page. A mission's **Launches** table has an **Attempts** column (and
when it was last resumed), and lists a launch resumed lately first: by its
last attempt, then by when it was launched.

To lose less work when an experiment is stopped, checkpoint often enough
(`checkpointer.checkpoint_every`): the stop keeps the latest periodic
checkpoint.

### Extending finished experiments: `extend`

```bash
naavik extend <launch-id> --override session_config.max_iterations=5000 \
  --override optimizer.optimizer.kwargs.lr=0.0001
```

```
extend vit-probes-20261014T220100Z-9a8b7c6d5e4f as attempt 3: 4 experiment(s)
  with session_config.max_iterations=5000 optimizer.optimizer.kwargs.lr=0.0001
  probes/frozen/001   done                    from iteration 2000/2000  tasks/probes/frozen/001/sessions/.../checkpoints/...
  ...
Extend? [y/N]
```

Continues finished (`done`) experiments, each from its latest checkpoint
(or `--checkpoint NAME=PATH`), with changed settings, as a new attempt in
the same launch directory and environment: every finished one (once the
launch has no job in the queue), or those named with `--experiment` (while
its others still run). The overrides are the engine's extension
overrides ([Extend](05-checkpoints-and-resume.md#extend)): its rules decide
what may change. One they refuse fails the experiment when it starts, its
error recorded, so `naavik failures` shows it. Checked before anything is
submitted: each override reads as `PATH=VALUE`, a new
`session_config.max_iterations` is above the checkpoint's iteration, and
without a new run length (`max_iterations` or `epochs`) an experiment at
its end is refused, since it would run nothing. `--walltime`, `--cpus`,
`--memory` and `--max-parallel` are resume's. The attempt records its
overrides (in the receipt, the launch's events, and each experiment's
record as `extended_with`). A launch made with a naavik older than
`extend` is refused, saying so (its own framework runs it): launch it again
to extend it.

In the control room, a launch's **Extend…** takes the overrides (one
PATH=VALUE a line) and which finished experiments, shows what it would
extend, and submits it once confirmed.

## 11. Getting results back

Every experiment also has a [run record](13-run-registry.md) in its launch's
`run_records/` (its `record.json` names it as `run_id`): `naavik runs list
--mission <launch-id>` reads them on the host, and `fetch` copies them.

```bash
naavik fetch <launch-id>            # into <the project's fetched directory>/<launch-id>/
```

```
fetch vit-probes-20261014T220100Z-9a8b7c6d5e4f: 2 experiment(s) from bigred200 into ~/.local/share/naavik/fetched/home-me-vit-1c0f5a9be27d/vit-probes-...
  probes/frozen/000              done                     iteration 6000
  probes/frozen/001              done                     iteration 6000
50 file(s), 1.2 GiB; already here: 0 file(s), 0 B
fetched 50 of 50 file(s) (1.2 GiB); 0 were already here
checkpoints: 2 verified
view: tensorboard --logdir ~/.local/share/naavik/fetched/home-me-vit-1c0f5a9be27d/vit-probes-.../tasks
```

For each selected experiment, `fetch` downloads its `record.json`,
`config.yaml`, and `variant.json`; its run directory without checkpoints
(TensorBoard events, dumped configs, component outputs); its **latest
complete checkpoint** (the newest with a `manifest.json`, across resumed
attempts); and the job log of every attempt. The launch's `plan.json`,
`receipt.json`, and experiment tables come too. Files keep their paths
relative to the launch directory, under `<dest>/<launch-id>/`.

| Option | Effect |
|---|---|
| `--dest DIR` | download into `DIR/<launch-id>/` (default: [the project's fetched directory](#where-fetched-launches-are-kept)) |
| `--state done` (default) / `finished` / `all` | successful experiments only; any experiment that ended (interrupted and failed ones too, for debugging); also experiments still queued or running (their files may be mid-write) |
| `--experiment NAME` | these experiments, whatever their state (repeatable) |
| `--checkpoints latest` (default) / `all` / `none` | which checkpoints of each experiment |
| `--no-logs` | skip the job logs |
| `--include GLOB` | also files matching a shell glob relative to the launch directory (e.g. an explicit `checkpoints_dir` inside it) |
| `--dry-run` | show the experiments, checkpoints, and sizes; download nothing |
| `--yes` | do not ask; `fetch` asks only before downloading more than 1 GiB |

It runs one `rsync` for the whole launch, resumable: running `fetch` again
(say, after more experiments finished, or after an interruption) copies only
new or changed files. Each fetched checkpoint is verified against its
manifest (the SHA-256 of every component file); a mismatch is reported and
`fetch` exits non-zero. `fetched.json` in the launch's local directory
records what was fetched, from which host, and each checkpoint's iteration
and verification. Nothing on the host changes.

### Where fetched launches are kept

A project keeps the launches it fetches in one *fetched directory*, each in
`<launch-id>/` there. `naavik fetch`, the bridge's **Fetch**, and everything
that reads a fetched copy (`summarize --mission`, `compare`, `checkpoints
--fetched-copy`, the mission pages, an analysis launched on this machine)
use the same one:

1. the directory `naavik-project.yaml` names, `fetched_directory: DIR`: an
   absolute one, one in your home directory (`~/...`), or one written from
   the repository's root;
2. else a folder of the project's own in naavik's data directory,
   `~/.local/share/naavik/fetched/<the repository's path>-<hash>/`
   (`$XDG_DATA_HOME/naavik/...` when that is set), so nothing lands in the
   repository;
3. except in a repository that already has `hpc-results/` at its root, where
   fetched launches went before: that folder is used where it is. naavik
   says so once each time it runs (a command, or the bridge when it first
   reads it) and moves nothing, so no fetched launch stops being found.

To keep an `hpc-results/` for good, write `fetched_directory: hpc-results`
in the project file (and commit it, as any change to that file). To move it
to the project's own folder, run the `mkdir -p ... && mv ...` the notice
gives. Do not move it while an analysis launched on this machine still has
to run, or be resumed, on checkpoints fetched there: its plan records their
paths. Outside a Git repository, the folder the command runs in stands for
the project.

A folder named on a command is used instead: `fetch --dest DIR`,
`checkpoints --fetched-copy DIR`, `summarize --fetched DIR`, `compare
--fetched DIR`.

Fetched checkpoints load locally like any other
(`Checkpointer.load_checkpoint(path)`, `load_component`, analysis
sessions), with your project's components importable. Paths stored inside
the files (configs' `sessions_dir`, records' `run_directories`) still name
the host; `fetched.json` maps the launch to its local directory. Resuming a
fetched checkpoint locally with `--resume-session` is not supported: the
checkpoint's session would write to its session directory on the host.

To compare the fetched experiments, their varied values and TensorBoard
scalars, with runs that differ only in their seed grouped into mean ± std:

```bash
naavik summarize --mission <launch-id> --metric train/loss:min
```

See [Comparing sessions](12-comparing-sessions.md).

## Limitations

Single-node experiments only; schedulers: Slurm and `builtin`; `builtin`
never limits CPUs or memory, and schedules GPUs simply (in order, without
priorities or fairness between launches); resuming cannot change the config or the
number of GPUs, and launches made before `resume` existed cannot be
resumed; components that bind fixed ports (other than `tensorboard` with
`serve: false`) fail when experiments share a node; explicitly configured
component output directories are not redirected per experiment.
