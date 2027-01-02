# Mission files and the project file

[← Docs](../README.md)

Every key of the two committed files the [mission
launcher](../guide/08-missions.md) reads:

- A **mission file** holds the experiments of a mission. It is committed with
  your code and runs unchanged on any host.
- The **project file** (`naavik-project.yaml`) holds what a project's
  mission files share. It is committed too.

What is specific to a machine (how it is reached, its scheduler, its
directories) belongs in the [hosts file](hosts-file.md) ([which file does a
setting belong in?](hosts-file.md#which-file-does-a-setting-belong-in)), which is not
committed. Both files are strict: an unknown key, a wrong type, or a key in
the wrong file is an error that `validate` reports with its location;
nothing is silently ignored. Files written with [earlier
names](earlier-names.md#mission-and-project-files) are still read; each
launch warns once and lists every `old -> new`, to rename by hand.

## Values

Sizes are an integer with an optional `K`, `M`, `G`, or `T` suffix (powers
of 1024): `64G`. Walltimes are `[D-]HH:MM:SS`: `02:00:00`, `1-12:00:00`.
Durations are an integer with `s`, `m`, or `h`: `120s`. Names (missions,
jobs, recipes, data sources) use letters, digits, `_`, and `-` only, since
they become directory and job names.

## Mission files

A YAML file committed in your repository; its path is the argument of
`validate`, `render`, and `launch`. Host settings (`connection`,
`missions_directory`, `account`, `partition`, `qos`, ...) are refused here.

| Key | Required | Default | Meaning |
|---|---|---|---|
| `format_version` | yes | | Mission file format version; must be `1`. |
| `name` | yes | | Mission name; each launch's ID is `<name>-<UTC time>-<short commit>`. |
| `note` | no | | Why the mission runs; kept in the receipt and each experiment's run record (`naavik launch --session --note`). |
| `project_file` | no | | A project file at a path in the repository. It can supply shared launch settings and named dataset recipes. See [The project file](#the-project-file). |
| `code_to_run` | no | bundle of `HEAD` | Whether a commit or the working tree runs, and how a commit reaches the host; see [code_to_run](#code_to_run). |
| `code` | yes | | How experiments find the framework and your code; see [code](#code). |
| `python_packages` | no | | What a managed environment installs; see [python_packages](#python_packages). |
| `base` | yes | | The session config the experiments start from, and engine options; see [base](#base). |
| `data_sources` | no | | Config values that are datasets; see [data_sources](#data_sources). |
| `jobs` | yes | | Experiments grouped by what each needs; see [jobs](#jobs). |
| `after` | no | | Launches (their IDs, each once) a launch of this file runs after: its jobs wait for theirs, on the same host, and run only once they succeeded (`naavik launch --session --after`); see [Running after another launch](../guide/08-missions.md#running-after-another-launch-after). |

`code` is required in the mission file or its project file.

### The project file

`naavik-project.yaml` at the repository root (any path, when a mission file
names it with `project_file:`): what a project's mission files share. Read from
the launch's commit; it must be identical at `code_to_run.commit.ref`. A key in
both the mission file and the project file is an error.

| Key | Meaning |
|---|---|
| `code`, `code_to_run`, `python_packages`, `data_sources` | As in a mission file. It says nothing about a host. |
| `dataset_preparations` | Commands that a host can choose for named datasets. See [dataset_preparations](#dataset_preparations). |
| `layout.campaigns` | Where the campaigns are: a folder inside the repository, written from its root with `/` (default `campaigns`), one folder per campaign. |
| `layout.shared_components` | The name of the folder of shared component configurations: the repository's, at its root, and each campaign's, in the campaign's folder (default `shared-components`). One folder name, without `/`; not `sessions` or `missions` (a campaign's own folders), and not the campaigns folder. |
| `layout.sessions`, `layout.missions` | Where session and mission files outside campaigns are: a folder inside the repository, written from its root with `/` (defaults `configs` and `missions`). |
| `fetched_directory` | Where the launches fetched from other hosts go, each in `<launch-id>/` (`naavik fetch`, the bridge's **Fetch**), and where their fetched copies are read: an absolute directory, one in the home directory (`~/...`), or one written from the repository's root (such as `hpc-results`). Default: a folder of the project's own in naavik's data directory (`~/.local/share/naavik/fetched/<the repository's path>-<hash>/`), or the repository's `hpc-results/`, where they went before, while that folder is there. Changing it moves nothing: launches already fetched are found again once moved there, or fetched again. See [Where fetched launches are kept](../guide/08-missions.md#where-fetched-launches-are-kept). |

### dataset_preparations

Define each recipe in the project file. A host can select it for a named
dataset using [`prepare_on_host`](hosts-file.md#datasets).

```yaml
dataset_preparations:
  build_places:
    command: [python, -m, my_project.prepare_places, "{path}"]
    content_version: "1"
    rerun_when_changed: [my_project/prepare_places.py]
```

| Key | Required | Meaning |
|---|---|---|
| `command` | yes | Argument list run from the staged repository in the launch's Python environment. `{path}` expands to the host's dataset root. Write `{{` and `}}` for literal braces. The command must create or update the destination and exit successfully. |
| `content_version` | yes | A non-empty string. Change it when the expected output changes, including changes to input data outside the repository. |
| `rerun_when_changed` | no | A non-empty list of tracked paths relative to the repository root. With this list, changes to the listed paths affect reuse. By default any change to the launched commit affects reuse. |

Naavik also checks the recipe command, environment, and preparation hooks when
deciding whether to reuse the completed dataset at its destination. A session
can use `${dataset:places}` for the dataset configured under the host's
`datasets.places` entry.

### code_to_run

One of:

```yaml
code_to_run: {commit: {ref: HEAD, transfer: git_bundle}}                    # the default
code_to_run: {commit: {transfer: {git_clone: {url: "https://..."}}}}
code_to_run: {working_tree: {untracked_limit: 50M}}
```

| Key | Default | Meaning |
|---|---|---|
| `commit.ref` | `HEAD` | The commit to run (branch, tag, or SHA), resolved on your machine. The mission file must be identical at `HEAD` and at this commit. The working tree must be clean (uncommitted or untracked files are an error). |
| `commit.transfer` | `git_bundle` | `git_bundle`: a Git bundle of the commit is copied to the host (no Git credentials needed there); a repository that names its commits by SHA-256 needs Git 2.29 or later on the host. `{git_clone: {url}}`: the host clones `url` itself. |
| `working_tree.untracked_limit` | `50M` | The working tree as it is runs, made into a commit on HEAD; see [Uncommitted work](../guide/08-missions.md#uncommitted-work-code_to_run-working_tree). Above this many bytes of untracked files the launch is refused, naming the largest. |

What runs is `--code-from`, else what the mission file says, else what the
project file says, else the commit. It is read from the files on disk, and
must be the same in the commit that would run: commit a change of it before
launching the commit. A launch prints which code runs and who says so.

### code

| Key | Required | Meaning |
|---|---|---|
| `framework_from` | yes | `this_repository`: this repository *is* naavik; it runs from the staged commit and the requirements must not contain it. `installed`: naavik is installed in the environment: with a managed environment the requirements must pin it exactly once; with [`python_environment.existing`](hosts-file.md#python_environment) the environment must already contain it (no requirements file is needed). |
| `python_paths` | yes | Relative directories of the repository put on `PYTHONPATH` for experiments (e.g. `["."]`, `["src"]`). Your code is never pip-installed. |

### python_packages

Used by a host that builds its environment (`venv` or `conda`); on an
`existing` one the requirements file is checked, and nothing is installed.
Give `requirements_file` and `python_version` together (the next release
requires it). The requirements file is installed as it is, so it is not
replaced by the ranges of `pyproject.toml`.

| Key | Meaning |
|---|---|
| `requirements_file` | Repository path of a fully pinned requirements file; required for a managed environment. It is installed with `pip install --no-deps`, so it must list every package, transitive ones included (`naavik update-requirements` makes it; see [Setting up a project](../guide/10-mission-projects.md)). Each line is `name==X.Y.Z`, or a direct reference with a full commit SHA (40 hex characters, or 64 in a SHA-256 repository) or an archive hash; the only options are `--index-url`, `--extra-index-url`, `--find-links`, and `--hash=` after a requirement. |
| `torch_builds` | Torch build -> the requirements file of the hosts whose `python_environment` names it (`torch_build`), such as `{cu126: requirements/missions-cu126.txt}`; hosts that name none get `requirements_file`. `naavik update-requirements --torch-build cu126` makes the file and this entry. See [Hosts whose GPUs need another torch](../guide/10-mission-projects.md#hosts-whose-gpus-need-another-torch-v100). |
| `python_version` | Python version `"X.Y"` or `"X.Y.Z"`, quoted (YAML reads `3.12` as a number). What `uv` or conda installs; with `base_python: {on_host: ...}` it must match the identity. It must satisfy `requires-python` in your `pyproject.toml`. |
| `conda_packages` | Conda packages for `conda create` on a host with a `conda` environment (e.g. `["cudatoolkit=11.8"]`); part of the environment key. Refused on a `venv` host; an `existing` one gets a note. |

### base

| Key | Default | Meaning |
|---|---|---|
| `config_file` | | Repository path of the session config: a file that is one session. Required. Its [includes](../guide/04-configuration.md#sharing-configuration-between-files) are read at the launch's commit, by paths that stay inside the repository; each experiment's rendered config has them merged. A recipe may name its own (`config_file`). |
| `session_index` | | No longer needed: a config file is one session. `0` is accepted with a note to remove it; any other value is an error. |
| `engine_options` | `[]` | Engine command-line options passed to every experiment. Only `--heartbeat-timeout`, `--stop-sync-grace-period`, `--stop-sync-poll-interval`, and `--process_timeout_on_join` are accepted; config changes belong in overrides. |

### data_sources

```yaml
data_sources:
  - name: flowers
    address: {component: flowers102, path: root}
    copy_from_here: {}
```

Only config values listed here are treated as data sources (datasets that
[declare their data](datasets.md#its-data-fetched-once) need no entry); every
other path is left as written. Each source has:

| Key | Meaning |
|---|---|
| `name` | Name of the source, unique in the mission file. |
| `address` | [Address](#addresses) of the config value holding the path. |
| exactly one of `copy_from_here`, `already_on_host`, `prepare_on_host` | How the data gets there (below). |

**`copy_from_here`**: the value is an absolute path on your machine; it is
copied once with rsync and reused by every launch with the same content.

| Key | Meaning |
|---|---|
| `content_version` | Optional. Key the copy by the source's `name` and this string instead of hashing its content (for very large datasets that never change). Change the string to copy again; renaming the source also gives a new key. |

Paths inside the repository, containing it, `/`, or your home directory are
refused.

**`already_on_host`**: the data is already on the host.

| Key | Meaning |
|---|---|
| `path` | Optional absolute path on the host. Without it the value is translated by the host's [`local_to_host_paths`](hosts-file.md#local_to_host_paths) (or used as is). It must exist; preflight checks it. |

**`prepare_on_host`**: the data is built or downloaded on the host, once,
before the experiments run, at the value's (mapped) path.

| Key | Meaning |
|---|---|
| `command` | Required. Argument list run from the staged source; `{path}` is replaced by the path (`{{`/`}}` for literal braces). It must create the path and be safe to run again. |
| `content_version` | Required. Change it to prepare again. |
| `rerun_when_changed` | Optional repository paths; the step is redone only when these change. Without it, any new commit prepares again. |
| `allocation` | [Resources](#per_experiment) of the preparation job (default: the host's [`data_preparation_runs_on`](hosts-file.md#where-setup-steps-run)); not used, with a note, on a host that prepares data on its login node. |

### jobs

```yaml
jobs:
  short:
    per_experiment: {walltime: "02:00:00", gpus: 1, cpus: 8, memory: 64G}
    max_parallel_experiments: 4
    recipes: [...]
```

A mapping of job name to job. Each job becomes one scheduler job (one runner
of the [builtin scheduler](hosts-file.md#scheduler-builtin), or a [Slurm](hosts-file.md#scheduler-slurm)
job array); all its experiments get the same allocation (`per_experiment`: GPUs, time, ...).

| Key | Required | Default | Meaning |
|---|---|---|---|
| `per_experiment` | yes | | [Resources](#per_experiment) of each experiment. |
| `recipes` | yes | | Non-empty list of [recipes](#recipes). |
| `max_parallel_experiments` | no | no limit | Most experiments of the job running at once (on Slurm, the `%N` array throttle). |
| `stop_grace_period` | no | `120s` | Time for the last iteration and checkpoint when the experiment is stopped before its walltime; the early signal is sent `process_timeout_on_join + stop_grace_period` before the limit. |
| `scheduler_options` | no | | Extra scheduler options for this job only, which tie the job to that scheduler: `{slurm: {constraint: a100}}` renders `--constraint=a100` (every option is written `--key=value`). The same rules as [`sbatch_options`](hosts-file.md#scheduler-slurm) apply, except that `account` and `qos` are refused (they belong in the hosts file); a key here overrides the host's. The builtin scheduler takes none. |

#### per_experiment

Used by jobs, `prepare_on_host` sources (`allocation`), and the host's
[`build_on` / `data_preparation_runs_on`](hosts-file.md#where-setup-steps-run)
(`compute_node`).

| Key | Required | Default | Meaning |
|---|---|---|---|
| `walltime` | on Slurm | no limit | Time limit `[D-]HH:MM:SS`. Left out (builtin hosts only), the experiment runs until it ends. |
| `memory` | on Slurm | no limit | Memory per experiment (on one node), e.g. `64G`. The builtin scheduler never limits it: left out, the experiment uses what the machine has; given, it is recorded with a note. |
| `cpus` | on Slurm | no limit | CPU cores per experiment. As `memory` on the builtin scheduler. |
| `gpus` | no | `0` | GPUs per experiment on one node, taken from the host's pool ([`scheduler.gpus`](hosts-file.md#scheduler-builtin) on a builtin host). With `nccl`, `ddp.world_size` must equal it; with `gloo` and `cpus` given, `world_size` must fit in `cpus`. |

A Slurm host refuses a job without `walltime`, `cpus`, or `memory`, naming
them; a mission file that leaves them out runs on builtin hosts only.

`partition`, `account`, and `qos` are refused here: they come from the host.

#### recipes

| Key | Required | Meaning |
|---|---|---|
| `name` | yes | Unique within the job; experiments are `<job>/<name>/000`, `001`, ... |
| `config_file` | no | Its own session config (a repository path; default `base.config_file`), for a change of structure. Its overrides and `vary` are checked against it. When any recipe sets it, every experiment records its file (`config_file`), compared as `config` by `summarize`. Not with `config_files`. |
| `config_files` | no | Two or more session configs, distinct: one more axis, each file with every `vary` combination. Every override and `vary` address is checked against each file (a problem ends with `(in <file>)`). Each experiment records its own file, and `status` shows it (`config=<file>`). Not with `config_file`. |
| `overrides` | no | List of `{component?, path, value}`: values set for every experiment of the recipe. `{component?, path, remove: true}` removes the key (or a list item) instead, and `{component, remove: true}` the component's whole entry; removing what is not there is an error. `vary` cannot remove. |
| `vary` | no | List of `{component?, path, values}`: one experiment per combination of the values; the last entry varies fastest. Without it the recipe is one experiment. |
| `selection_rules` | no | Which combinations of the `vary` values run ([below](#selection_rules)). Without it, every one. |
| `from_mission` | no | Take the recipe's experiments from another launch's checkpoints: one experiment per chosen checkpoint (below). Its session must be an analysis session. |

Each experiment's config is: its session config (with its includes merged;
with `config_files`, one of them), then the recipe's `overrides`, then its
checkpoint (with `from_mission`), then its combination of `vary` values
(of those its `selection_rules` select).
The axes, slowest first: the checkpoint, the config file, then `vary` (its
last entry fastest). A `${...}` interpolation brought in
by an override or a varied value is refused, as in the session config
itself. A [named path of the host](../guide/04-configuration.md#named-paths-of-the-host-pathname)
(`${path:NAME}`) is filled last, by the host's `paths`.

#### selection_rules

Runs a chosen subset of a recipe's `vary` combinations.

```yaml
vary:                                        # 3 x 3 = 9 combinations
  - {component: optimizer, path: optimizer.kwargs.lr, values: [0.0001, 0.001, 0.01]}
  - {component: data_manager, path: batch_size, values: [256, 512, 1024]}
selection_rules:
  select_only_with:                          # keep what matches at least one rule: 5
    - {optimizer:optimizer.kwargs.lr: 0.001}
    - {data_manager:batch_size: 512}
  skip_combinations_with:                    # then drop what matches any rule: 4 run
    - {optimizer:optimizer.kwargs.lr: 0.01, data_manager:batch_size: 512}
```

| Key | Required | Meaning |
|---|---|---|
| `select_only_with` | one of the two | Only the combinations that match at least one of these rules are kept. |
| `skip_combinations_with` | one of the two | Of those (of all, without `select_only_with`), the ones that match any of these rules are dropped. |

- **A rule** maps settings of `vary` to one value each, and matches a
  combination that has every one of them; a setting it leaves out may have
  any value. For "either of two values", write two rules.
- **A setting** is written as `--override` writes it: `component:path`, or
  `path` for a row without a component. Quote one with an item of a list
  (`"optimizer:param_groups[match=head.*].lr": 0.1`).
- **Values match by type too:** `1` is not `1.0`, `"1"` or `true`. Write the
  value as its `vary` row has it.
- **Numbering:** the experiments that run are `000`, `001`, ... with no
  gaps, in the order the combinations have without rules.
- With `config_files` or `from_mission`, the same combinations run for every
  file and every checkpoint; a rule cannot name a file or a checkpoint.
- **Refused,** naming the rule: a setting `vary` does not have, a value not
  in its row (the message lists those it has), an empty rule or list, a rule
  to skip that drops nothing `select_only_with` keeps, and rules that leave
  no combination.

#### from_mission

| Key | Required | Default | Meaning |
|---|---|---|---|
| `id` | yes | | The ID of the launch whose checkpoints are analysed, as `naavik launches` lists it. Its receipt must be on this machine. |
| `experiments` | no | all | Names or globs of its experiments (`short/*`). A glob that matches none is an error. |
| `checkpoint` | no | `latest` | `latest`: each experiment's newest complete checkpoint; `all`: every complete one; a list of iterations (`[1000, 2000]`): each experiment's complete checkpoint at each of them (`naavik checkpoints` lists them); a rule (`{multiple_of: 1000, at_least: 2000}`, below): those of each experiment's complete checkpoints it matches. |
| `into` | no | `{component: trained_model, path: model_checkpoint_path}` | The address the checkpoint's path is written at. It must not also be set by `overrides` or `vary`. |

The checkpoints are chosen when the mission file is compiled (`validate`,
`render`, `launch`), so the plan names each experiment's exact checkpoint
and a resume reuses it. The checkpoint is the slowest axis: each checkpoint
with every combination of `vary` values. An experiment without a complete
checkpoint is left out with a note; if none is left, it is an error. With
a list of iterations, an experiment without a complete checkpoint at one of
them is an error, naming the iterations it has (located at the recipe's
`from_mission.checkpoint`).

A rule chooses among each experiment's complete checkpoints, by their
iterations. Its parts are optional (one at least) and apply in this order:

| Part | Meaning |
|---|---|
| `multiple_of` | The iteration is a multiple of it (a whole number, 1 or more). |
| `at_least` | The iteration is this or more (0 or more). |
| `at_most` | The iteration is this or less (0 or more, not below `at_least`). |
| `latest` | Then only the experiment's newest this many of those (1 or more). |

For example `checkpoint: {multiple_of: 5000, at_least: 10000}` analyses each
experiment's checkpoints at 10000, 15000, 20000 and so on. An experiment the
rule matches no checkpoint of is left out with a note; if it matches none of
any experiment, it is an error. The rule is kept in the file, so a later
launch of it takes the checkpoints that match then (those analysed before
included). It cannot be used with a mission the file runs after (`after`):
which checkpoints will match is not known when it is compiled.

The source is read where the analysis runs: on the same host (read-only;
`validate` connects for it and says so), or, for a launch on this
machine, from the source's copy fetched into the project's fetched
directory (`fetched_directory`, `<id>/` in it) when
there is one (`naavik fetch`, with `--checkpoints all` for `checkpoint:
all`). Any other source is read where it ran (read-only), and each
checkpoint the analysis chooses is copied to the analysis's host when it
is launched, unless that host has it already (its
`checkpoint_copies_directory`; for a launch on this machine, the fetched
copy, which the checkpoints are fetched into); see
the guide's [Checkpoint copies](../guide/08-missions.md#checkpoint-copies-an-analysis-on-another-host).
Such a source cannot be combined with `after`.

Each experiment records its `source`: `{mission, experiment, checkpoint,
iteration, into, variant}` (`variant`: the source experiment's varied
values), in the plan and in its `record.json`. An experiment that reads a
checkpoint copy also records `copied_from: {host, checkpoint}`, the
original; its `checkpoint` is the copy it read.

### Values asked at launch

A session file writes the plain word `ask_at_launch` where a value goes
(`lr: ask_at_launch`, `model_checkpoint_path: ask_at_launch`) to leave it
to whoever launches the session. Each recipe that uses the file gives the
value in the mission file: an `overrides` entry, a `vary` row, or, for the
place `from_mission` writes a checkpoint at (`into`), the checkpoint. A
recipe that leaves a place asked is an error naming the recipe, the place
and the session file, wherever the mission is compiled (`naavik validate`,
`launch`, the preview). An override whose value is `ask_at_launch` gives
nothing.

A session file launched by itself is given the value with `--override
PATH=VALUE` (`naavik launch --session`, `naavik run`); the control room's
launch box asks for each such place. The value may be anywhere inside a
setting, in a mapping or a list (`betas: [0.9, ask_at_launch]`); an error
names the place as `PATH` takes it (`betas[1]`). The file as written has no problem for
an asked place, in its check (the session editor's, `check_session_config`)
and on its canvas (`plan_execution_graph`) alike: a note lists what is asked.
The rest of a component holding one is still checked (its keys, the type of
each value given, beside one asked in the same mapping or list too); what depends on the asked value is checked when a launch
gives it. A session built directly from a config that
still asks is refused before anything is built. It stands
for a value of any kind, not for a key or a component's name;
`session_config.components_package` cannot be asked.

The control room gives a value in the fields the session's form has for it,
in the mission builder's rows and in the launch box: a mapping key by key, a
list item by item, a choice picked, each value of a `vary` row of its own. A
mapping that may be of several classes (`ConfigA | ConfigB`) offers the
settings of all until what is given fits only one; one declared as a plain
`dict` takes any key; any can be edited as YAML. A mapping or list asked as a
whole is given whole. A row says nothing until its
value is given (`null` is one only when it is chosen or typed), and the place
counts as asked until then. Where no schema says what a value is, it is typed
as YAML (`{width: 8}`, `[1, 2]`), and text that cannot be read is no value.
Commas separate the values of a `vary` row, those inside brackets or quotes
do not: `[1, 2], [3, 4]` is two lists, `[1, 2]` the values 1 and 2.

### Addresses

`{component?, path}` names one value in the selected session of the
session config.

- With `component`, `path` is inside that component's entry, wherever it is
  listed (top level, or inside a `resources`, `hooks`, or `steps` group).
- Without it, `path` starts at the session (`session_config.rng_seed`). A
  path does not go into a `resources`, `hooks` or `steps` group, except to
  a whole entry: `hooks.NAME` adds a component the session does not list
  yet, in that group, or sets the whole entry of the one listed there.
  A path that would list a component a second time (its name at the top
  level, or under another group, while it is listed in one) is an error;
  an override removing the component whole (`{component: NAME, remove:
  true}`) lets the same overrides list it again.
- A value inside an import (`import_components.NAME.checkpoint`) needs the
  session, or an earlier entry of the recipe, to have the import `NAME`: an
  entry left behind for an import since taken out of the session is an
  error, in `overrides`, `vary` and `from_mission.into` alike. A recipe adds
  an import by setting it whole (`path: import_components.NAME`, `value:
  {checkpoint: ...}`).
- `path` is a dotted string (`optimizer.kwargs.lr`) or a list of keys
  (`["optimizer", "kwargs", "lr"]`). A key that contains a dot goes in
  brackets, `layers[block.0].lr`, or in the list form; one that is a number
  is written as its text (`stages.3`).
- An item of a list is picked by its key: `param_groups[match=backbone.*].kwargs.lr`,
  or in the list form `[param_groups, {match: backbone.*}, kwargs, lr]` (the
  list form also takes a value that is not a string, such as
  `{match: [head.*, "*.bias"]}`). It picks the one item whose key has that
  value, so it still finds it when the session file reorders the list; none
  or several is an error. A position also works (`param_groups.0.kwargs.lr`, or
  `param_groups[0].kwargs.lr`) but follows the order. A list's key, where it has one, is in its schema
  (`naavik components schema optimizer`: `x-naavik-item-key`).
- A path is followed through the session as it is: a key not there yet, or
  a `null`, is filled in; a position past a list's end, or a key under a
  plain value (`optimizer.name.module`), is an error naming the path.
- `session_config.sessions_dir` is owned by naavik (each experiment gets its
  own, `<launch dir>/tasks/<experiment>/sessions`) and cannot be addressed;
  the session file's value is not used, and `launch` says so in a note.
