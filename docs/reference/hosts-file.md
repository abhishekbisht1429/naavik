# The hosts file

[← Docs](../README.md)

The hosts file describes the machines you run on: this machine, a machine
you reach over SSH, or a Slurm cluster. It holds everything specific to
those machines and to you, so the committed [mission files](mission-files.md)
run unchanged on any host. It lives on your machine and is never committed.

These commands read it:

- `naavik validate`, `render`, `launch`, and the commands that follow a
  launch (`launches`, `status`, `logs`, `cancel`, `resume`, `fetch`); see
  [Running missions](../guide/08-missions.md).
- `naavik launch --session`, which launches one session file as a launch of one experiment.
- `naavik runs sync`, which copies the runs recorded on hosts into your
  [run registry](../guide/13-run-registry.md).

The file is strict: an unknown key, a wrong type, or a key that belongs in a
mission file is an error that `validate` reports with its location. Sizes,
walltimes, and durations are written as in [mission
files](mission-files.md#values). Files written with [earlier
names](earlier-names.md#the-hosts-file) are still read this release;
[`naavik migrate-settings`](earlier-names.md#naavik-migrate-settings) rewrites them.

## Which file does a setting belong in?

| The question | The file |
|---|---|
| What does the code need: its packages, its Python, its data, which code runs? | [`naavik-project.yaml`](mission-files.md#the-project-file) (committed) |
| What does a machine offer: how it is reached, its scheduler, its directories, how Python is made there? | `hosts.yaml` (yours, never committed) |
| What does one mission run, and with what resources? | the [mission file](mission-files.md) (committed) |

Neither file names a thing of the other, and each is valid or not by itself.
Only `validate` and `launch` put them together, and say what does not fit,
naming both files. Keys beside each other do not depend on each other: where
there is a choice (`scheduler`, `python_environment`, `build_on`), it is one
value with its own options inside it.

## Where it is

`~/.config/naavik/hosts.yaml` (or `$XDG_CONFIG_HOME/naavik/hosts.yaml`), or
the file given with `--hosts-file PATH`.

```yaml
default_host: here            # used when --host is not given
hosts:
  here:                       # this machine
    connection: local
    scheduler: {builtin: {gpus: [0, 1]}}
    missions_directory: /data/me/naavik/missions
    datasets_directory: /data/me/naavik/datasets
    python_environment: {existing: {path: /data/me/envs/training}}
  bigred200: {...}            # one entry per machine or cluster account
```

| Key | Required | Meaning |
|---|---|---|
| `default_host` | no | The host to use without `--host`. With neither, commands stop. |
| `hosts` | yes | Mapping of host name to its settings. |

## Changing it in the control room

The Hosts window adds a host, and a host's **Settings** changes the entries
that cannot run a command, reach another machine, or decide where on the host
data is written: the builtin scheduler's `gpus` and `when_gpus_busy`; Slurm's
`partitions`, `max_array_size` and, of `sbatch_options`, `account` and `qos`;
`python_environment` in its usual forms (`existing: {path}`, `venv` built
with uv in a `directory`, `conda` in a `directory` with an optional
`conda_executable`), its `build_on` and its `torch_build`; `paths`; `datasets` that are
`already_on_host` (each a name and its `root`); `data_preparation_runs_on`,
`dataset_delivery`, `confirm_uploads_over`, `upload_streams` and
`checkpoint_copies_directory`; and `default_host`. A mission already launched
keeps what its plan recorded (its environment, its filled paths, its
datasets): a change here applies from the next launch. The difference in the
file is shown before it is saved; the rest of the file, comments included,
is kept, and a file changed meanwhile is not overwritten. A file in an
[earlier form](earlier-names.md#the-hosts-file) is migrated first.

`connection`, which `scheduler` and the directories are set when a host is
added, and later only by hand, as are `shell_commands_before`,
`local_to_host_paths`, the other `sbatch_options`, a `python_environment`
written another way (an interpreter named on the host, commands before a
build, `activate_with_conda_run`), and `datasets` once one is copied,
downloaded or prepared on the host (where it writes is decided by its entry):
the page shows each one's value, why, and how to change it. The Python
environment is never taken out here: a host without one launches nothing.

The gear at the bottom left does the same for the project file's
`code_to_run` (except `git_clone`); its other entries are changed by hand.

## Host keys

A key written twice in one mapping is refused, here and everywhere in the file.

| Key | Required | Default | Meaning |
|---|---|---|---|
| `connection` | yes | | How the host is reached: `local` (this machine; commands run here, without `ssh` or `rsync`) or `{ssh: <name>}` (a host name or an alias from `~/.ssh/config`, which supplies user, key, and connection sharing). |
| `scheduler` | yes | | What runs the jobs, with its settings inside: `{builtin: {...}}` (naavik's own, for a machine without a scheduler; see [builtin](#scheduler-builtin)) or `{slurm: {...}}` (see [slurm](#scheduler-slurm)). |
| `missions_directory` | yes | | Absolute directory on the host with one directory per launch: source checkout, plan, experiment configs, records, runs, logs. |
| `datasets_directory` | yes, if `datasets` is omitted | | Absolute cache directory for legacy uploads that have no mapped destination. |
| `checkpoint_copies_directory` | no | `<missions_directory>/checkpoint-copies` | Absolute directory where this host keeps copies of checkpoints trained on another machine, which an analysis launched here reads: `<directory>/<content key>/<mission>/<the checkpoint's path in it>`. A launch copies only the checkpoints its analysis chooses, only those this host lacks, and every later analysis here reuses them. Changing it only puts later copies elsewhere. See the guide's [Checkpoint copies](../guide/08-missions.md#checkpoint-copies-an-analysis-on-another-host). |
| `datasets` | no | none | Named datasets for session references such as `${dataset:imagenet}`. See [Named datasets](#named-datasets). |
| `shell_commands_before` | no | none | Shell lines run before commands; see [shell_commands_before](#shell_commands_before). |
| `python_environment` | to launch | | Where experiments' Python environment comes from; see [python_environment](#python_environment). |
| `data_preparation_runs_on` | no | `compute_node` | Where data preparation steps run (`prepare_on_host` sources, and fetches of declared datasets); see [Where setup steps run](#where-setup-steps-run). |
| `local_to_host_paths` | no | none | Local path prefix → path prefix on the host; see [local_to_host_paths](#local_to_host_paths). |
| `paths` | no | none | Names → directories of the host, for `${path:NAME}` in session configs; see [paths](#paths). |
| `confirm_uploads_over` | no | `20G` | Total size of new uploads above which `launch` asks for explicit confirmation (`--yes` also accepts it). |
| `upload_streams` | no | `4` | How many rsyncs at once a directory is uploaded in, each over an SSH connection of its own (a single stream to a distant host is capped by the round trip; several move several times as much). Every transfer runs over connections apart from the one short commands use (reading a mission's files, asking the scheduler), so pages stay quick while it runs. The directory is split by its folders (up to 3 levels down). Where only one connection can be opened (a new login needs a prompt, or `~/.ssh/config` sets its own `ControlPath`), the upload runs in one stream and says so. `1`: one stream. |
| `dataset_delivery` | no | not managed | How declared datasets reach this host: `{default: MODE, <requirement name>: MODE}`, MODE one of `download_on_host`, `copy_from_here`, `already_on_host` (`default` defaults to `download_on_host`); see the guide's [Declared data](../guide/08-missions.md#declared-data-dataset_delivery-on-the-host). Without it, declared data is not managed. |

In the control room, **Launch** lists the copies from this machine without
reading them. The launch reads them when it runs (its progress shows how
far), then looks up which the host has already. When the pending uploads
are over the threshold, or one has an unknown size, the launch asks before
uploading, with their sizes and the threshold: **Upload and launch** goes
on, and its progress shows how much of each source is on the host (a bar
of the source's size, its rate and the time left, about every second;
`operation.amount_done` with activity `upload`); **Don't upload**, or no
answer within 10 minutes, leaves the launch staged and uploads nothing.
Jobs are submitted only once the uploads are done, so `squeue` shows
nothing while they run. The command line asks at the same point
(`--yes` accepts).

All of this shows on the launch's page, under **Launch**, also while the host is slow to say how the launch is, or cannot: the launch log,
a bar per upload, the question, and **Cancel**; **Show launch plan** shows
what the launch was asked to do. The launch operation's own page shows its
plan and **Open launch**. Before any byte is sent rsync lists the source
and checks which files the host has already (minutes for a resumed upload
of many files): the bar then says *checking which files are there already*
(the amount's `details.checking`). A bar that ends turns green with a check;
one whose launch failed or was cancelled before it ended, red with a cross
or orange. **Cancel** stops an upload within a moment, also while it checks,
and ends its rsyncs; the next launch resumes it where it stopped.

### Schedulers

Each job of a launch becomes one scheduler job, whichever scheduler the
host uses. Results, logs, `status`, `resume`, `cancel`, and `fetch` work the
same on every host.

#### Scheduler: builtin

`scheduler: {builtin: {gpus, when_gpus_busy}}`: naavik's own scheduler, for a machine
without one (this machine, or a machine over SSH). Each job is a runner
process started detached on the host. The runner decides what runs when: at
most `max_parallel_experiments` experiments of the job at a time, each with
the GPUs its mission file asks for, taken from the pool when they are free.
It sends the early stop signal before the walltime and kills an experiment
at the walltime; an experiment without a walltime runs until it ends.

| Key | Default | Meaning |
|---|---|---|
| `gpus` | `all` | The GPU pool, which is also the limit on GPUs in use at once by all your experiments on the machine, in every launch: `all` (every GPU of the machine), a count (`4`: any 4 at once, whichever are free), or a list of `nvidia-smi` indices (`[0, 1]`: only those). Which GPUs an experiment gets is decided when it starts. Each GPU is given to one experiment at a time. `[]` or `0` allows none. |
| `when_gpus_busy` | `wait` | `wait`: skip a pool GPU someone else is using (a compute process `nvidia-smi` lists, or 256 MiB or more of memory in use, which also shows other containers' processes) until it is free; `use_anyway`: only the pool decides. |

A session launched directly (`naavik launch --session`) gets the whole pool:
it waits until all of it is free and holds it until it ends (`--gpus N`: only
N). How many GPUs an experiment of a mission file gets is the mission file's
[`per_experiment.gpus`](mission-files.md#per_experiment) (default 0). A
request the pool can never satisfy is refused before anything is staged:
by `validate` for a count or a list, by `launch` (which counts the machine's
GPUs) for `all`. Should one still reach the runner, every experiment of the
job fails at once with the reason in its log. An experiment waiting for GPUs
says why, in `naavik status` and while `naavik launch --session` follows it:

```text
run/vit/000  pending  job h4711.9_0: waiting for GPUs: needs 4; 2 free now (limit 4; 2 held by your experiments)
```

The builtin scheduler takes no `scheduler_options`. It runs a runner with the
host's `python3` (3.8 or newer, checked by `launch`), keeps its job state
under `$XDG_STATE_HOME/naavik/host/<hostname>/` on the host, and never limits
an experiment's CPUs or memory: `per_experiment.cpus` and `memory` may be
left out (the experiment uses what the machine has), and when given they are
recorded, with a note saying they are not enforced. `nvidia-smi` is needed
only when a job asks for GPUs or the pool lists indices.

#### Scheduler: slurm

`scheduler: {slurm: {...}}`: a Slurm cluster. Each job is a Slurm job
array.

| Key | Required | Meaning |
|---|---|---|
| `sbatch_options` | no | `#SBATCH` options added to **every** job of every launch (environment build, data preparation, experiment arrays): `{account: r00000, qos: normal}` renders `#SBATCH --account=r00000` and `#SBATCH --qos=normal`. Values are strings or integers. Options naavik sets itself (time, cpus, memory, GPUs, partition, array, dependency, output, signal, job name, ...) are refused; `account` and `qos` are allowed here and only here. A job's `scheduler_options` with the same key wins for that job. |
| `partitions` | no* | `{gpu_jobs: <name>, cpu_jobs: <name>}`: the partition for jobs that request GPUs and for those that do not. *A launch with a GPU job needs `gpu_jobs`; one with a CPU job (including the environment build and data preparation) needs `cpu_jobs`. |
| `max_array_size` | yes | The cluster's `MaxArraySize` (`scontrol show config`). A job with more experiments is refused at validation instead of by `sbatch`. |

Control characters (such as newlines) are refused in every Slurm value, so
no value can add an extra `#SBATCH` line.

### Where setup steps run

`data_preparation_runs_on`, and `build_on` of a Python environment, are one of

| Value | Meaning |
|---|---|
| `login_node` | Run directly on the host (on a cluster, the login node; use it when compute nodes have no internet). Launch starts the step detached. |
| `{compute_node: {walltime, cpus, memory, gpus}}` (default) | A job of the host's scheduler, which the experiments depend on, with those [resources](mission-files.md#per_experiment). Keys left out are `walltime: "01:00:00"`, `cpus: 4`, `memory: 16G`, `gpus: 0`. On a cluster, make `memory` fit the CPU partition's nodes. |

Login-node data preparation can wait for a compute job to build its Python
environment. The detached supervisor uses the configured base or bootstrap
interpreter when provided, otherwise `python3` on the login node. The
preparation command and its hooks run after setup succeeds. If setup fails
or is cancelled, the supervisor cancels the experiments waiting for the
preparation. A legacy `prepare_on_host` source may give its own
`allocation`. See [data_sources](mission-files.md#data_sources).

### shell_commands_before

Lists of shell lines, run in order before the command of each phase, in the
job script or the remote shell (`module load ...`, `export ...`). They are
part of the environment key (environment build) or the preparation key, so
changing them gives a new environment or prepared dataset.

| Key | Runs before |
|---|---|
| `everything` | everything below, building an environment, and `show-site-interpreter` |
| `data_preparation` | data preparation steps |
| `experiments` | each experiment |

### python_environment

One of `existing`, `venv` and `conda`. Without one the host can be read, but
nothing is launched on it. A `venv` or `conda` environment is built once per
distinct input (the project's `python_packages`, the interpreter, the shell
commands) and shared by later launches.

```yaml
python_environment:
  existing: {path: /data/me/envs/training}
---
python_environment:
  venv: {directory: /data/me/envs, base_python: uv}
---
python_environment:
  venv:
    directory: /data/me/envs
    base_python:
      on_host:
        interpreter: python3
        identity: {implementation: cpython, version: "3.12.4", executable: /usr/bin/python3, platform: linux-x86_64}
---
python_environment:
  conda: {directory: /data/me/envs, build_on: login_node}
```

| `existing` | Default | Meaning |
|---|---|---|
| `path` | required | Absolute path of an environment you manage yourself on the host. Experiments use `<path>/bin/python`; nothing is built, and the project's `python_packages` is checked but not installed. With `framework_from: installed` it must contain `naavik`. |
| `activate_with_conda_run` | `false` | Run every command through `conda run --no-capture-output -p <path>` (for conda environments that need activation). |
| `conda_executable` | `conda`, on `PATH` | The conda program `activate_with_conda_run` uses: its absolute path. |

| `venv` | Default | Meaning |
|---|---|---|
| `directory` | required | Absolute directory of the environments, one directory per environment key. Prefer a filesystem that is not purged. |
| `base_python` | needed to launch | `uv` (`uv python install <python_version>`; `uv` must be on `PATH`), or `{on_host: {interpreter, identity}}`: the host's own Python, `interpreter` (default `python3`, after the shell commands) with the `identity` `{implementation, version, executable, platform}` that `naavik show-site-interpreter` prints. `launch` checks it against the host and stops with the new block if the host changed it. |
| `build_on` | `compute_node` | Where it is built; see [Where setup steps run](#where-setup-steps-run). |
| `shell_commands_before_build` | `[]` | Shell lines before building (and before `show-site-interpreter`), after `shell_commands_before.everything`; part of the environment key. |
| `torch_build` | the project's default | The build of torch this host's GPUs need, such as `cu126` for a V100: the project's `python_packages.torch_builds` names the requirements file installed for it. See [Hosts whose GPUs need another torch](../guide/10-mission-projects.md#hosts-whose-gpus-need-another-torch-v100). |

| `conda` | Default | Meaning |
|---|---|---|
| `directory`, `build_on`, `shell_commands_before_build`, `torch_build` | | As for `venv`. The environment is created with `conda create -p <env> -c conda-forge python=<python_version>` and the project's `python_packages.conda_packages`. |
| `bootstrap_interpreter` | conda's base Python | Path of the interpreter that runs the build's bootstrap, for a host whose own lacks what it needs. |
| `activate_with_conda_run` | `false` | As for `existing`. |
| `conda_executable` | `conda`, on `PATH` | Absolute path of the conda program, for a host whose jobs do not have conda on `PATH` (`/root/miniconda3/bin/conda`). Not part of the environment key: setting it builds nothing again. |

`launch` checks, before it copies anything, that the host has the program its
environment is built with (conda or uv, unless the environment is there
already) and, over SSH, `rsync`; it stops with what is missing. On Slurm with
the build on a compute node a missing conda or uv is a note instead: a job may
find what the login node does not have.

A host that builds its environment needs `python_packages.requirements_file`
and `python_version` in the project file (or mission file); a launch says so,
and `naavik update-requirements` makes the file.

All environments put their `bin` first on `PATH` for experiments, preflight,
and data preparation.

### Named datasets

Choose how a dataset is made available on each host where it can be used.

```yaml
datasets:
  imagenet:
    already_on_host:
      root: /shared/vision/imagenet
  flowers102:
    copy_from_here:
      source: /home/me/data/flowers102
      cache_directory: /scratch/naavik/datasets
  cifar10:
    download_on_host:
      root: /scratch/vision/cifar10
      runs_on: login_node
  places:
    prepare_on_host:
      root: /scratch/vision/places
      recipe: build_places
      runs_on: {compute_node: {cpus: 8, memory: 24G}}
```

In a session, set the dataset's path field to `${dataset:imagenet}`. Use the
reference as the entire field value. Naavik fills the root after applying
includes, overrides, and variant values. For existing datasets and copies,
launch preflight checks the root and subpaths reported by the project's
code check. A session can use the same reference on another host with a
different root.

For `copy_from_here`, set `source` to an existing absolute path on the
machine launching the mission. Choose either a `cache_directory` to reuse
uploads by content, or a fixed absolute `destination` on the host. A cache
uses the same layout as legacy uploads, with the content key followed by
the source path relative to the filesystem root; the key is worked out when
the mission is launched, so previews show it as `<content key>`. Named
copies use the placement in their own entry. Two copies may share a fixed
`destination` only when their content is the same (one upload); the launch
refuses them otherwise. The launch's upload review includes pending copies
and applies the host's `confirm_uploads_over` threshold. A copy already on
the host is reused only while it holds every file the launch sends: one a
scratch purge (or anyone) took files from is sent again, only the missing
files travelling (see the guide's
[Declared data](../guide/08-missions.md#declared-data-dataset_delivery-on-the-host)).

Set `fetch_if_missing: true` under `copy_from_here` to let a component with
a fetchable data requirement supply a missing workstation source. In the
control room, choose **Review downloads** and confirm the download. After
it succeeds, choose **Launch** to review the measured uploads. The CLI asks
before the download, then applies the host's upload threshold. The launch
option `--yes` accepts both prompts.

A `download_on_host` entry gives the remote `root` to a component declaring
a fetchable requirement for that field. It needs the launcher's code check.
The preparation step fetches and verifies the requirement before its
experiments run. Later launches reuse matching ready data. For requirements
with split subpaths, the session receives `root` and preparation uses the
declared subpaths underneath it.

Set `runs_on: login_node` or `runs_on: {compute_node: {walltime, cpus, memory, gpus}}`
inside the dataset entry. The default is a compute job with the standard
preparation allocation. Login-node preparation waits for a pending
environment build and runs in the resulting environment.

Use `prepare_on_host` when a custom command produces the dataset. Set its
absolute `root`, a `recipe` from the project's
[`dataset_preparations`](mission-files.md#dataset_preparations), and optional
`runs_on` with the same choices as for a download. The prepared root and
the recipe's content identity determine whether setup can reuse the output.

The explicit reference owns delivery for that field. A legacy
`data_sources` entry for the same field is an error. Legacy
`dataset_delivery` still applies to other fields. Set a built-in dataset's
`download` to false or omit it when using this reference.

To preview a migration for one mission and host, run
`naavik validate MISSION_FILE --host HOST --preview-data-migration`, or open
**Preview dataset migration** under **Preview** in the mission editor.
The preview uses the mission's expanded experiment configs. It shows each
field, its current destination, and the corresponding host, project, and
session settings. Review other missions before removing a default delivery
rule or path mapping. The preview leaves the files and datasets untouched.

An ordinary copy can reuse its existing cache where the source and
destination match. Versioned legacy copies and recipes that track the whole
commit need a cache review. A recipe with explicit input paths can reuse its
output when the input contents, command, and environment stay the same.

### local_to_host_paths

```yaml
local_to_host_paths:
  /home/me/datasets: /N/project/mylab/datasets
```

Absolute local prefixes to absolute prefixes on the host; the longest
matching prefix wins. Used to translate config values of [data
sources](mission-files.md#data_sources): an `already_on_host` source's local
path becomes its path on the host, a `prepare_on_host` source is prepared at
the mapped path, and a `copy_from_here` goes to the mapped path instead of
`<datasets_directory>/<key>/...`.

### paths

```yaml
paths:
  datasets: /N/project/mylab/datasets
  imagenet: /N/project/shared/imagenet
```

Names (letters, digits, `_` and `-`) to absolute directories of the host,
without `${` or a backslash. A session config uses one as
[`${path:NAME}`](../guide/04-configuration.md#named-paths-of-the-host-pathname).
A directory an experiment uses must exist: preflight checks it, for data to
be downloaded too, so name the directory the dataset goes into
(`${path:datasets}/flowers102`). A naavik from before this key refuses a
hosts file that has it.

A value with a named path is already a path of the host: it is not
translated by `local_to_host_paths`, cannot be copied from this machine
(`dataset_delivery: copy_from_here`), and cannot be a
[data source](mission-files.md#data_sources) as well.
