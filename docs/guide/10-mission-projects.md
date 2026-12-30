# Setting up a project for missions

How to prepare a repository for [missions](08-missions.md): where the
framework comes from, and how to produce the pinned requirements file a
managed environment is built from. Every key used here is described in the
references for [mission files](../reference/mission-files.md) and [the hosts
file](../reference/hosts-file.md).

## Where the framework comes from

| `code.framework_from` | When | The framework comes from | The requirements file |
|---|---|---|---|
| `this_repository` | the repository *is* naavik | the staged commit (`code.python_paths: ["src"]`) | must **not** contain `naavik` |
| `installed` | your project uses naavik as a dependency | the environment on the host | must pin `naavik` exactly once |

Either way your own code is never pip-installed: `code.python_paths` puts it
on `PYTHONPATH` from the staged commit, so code changes do not rebuild the
environment. Only dependency changes do.

## Why a pinned requirements file

`pyproject.toml` says which versions your code is *compatible* with
(`numpy>=2.4`); a managed environment needs the *exact* versions to install.
The requirements file is that resolution, done once on your machine and
committed:

- The environment's key hashes it, so the same file always means the same
  packages, and missions with the same file share one environment.
- It is installed with `pip install --no-deps`: pip resolves nothing on the
  host, so the file must list every package, indirect dependencies
  included.
- `validate` checks it before anything reaches the host: every line is
  `name==X.Y.Z` or a direct reference with a full commit SHA (40 hex
  characters, or 64 in a SHA-256 repository) or an archive hash, and the only options are `--index-url`,
  `--extra-index-url`, `--find-links`, and `--hash=`.

You do not need it with `python_environment.existing` (an environment
you manage yourself).

## Making it: `naavik update-requirements`

```bash
naavik update-requirements             # shows the change, asks, writes; then commit it
naavik update-requirements --upgrade   # newer versions within your ranges
```

It resolves `pyproject.toml` with uv where it is installed, else with the
running Python's pip, writes the file (`requirements/missions.txt` unless
`python_packages.requirements_file` names another) and adds `python_packages`
to `naavik-project.yaml` when it is missing. It installs nothing. You seldom
run it yourself:

- `naavik init` does this for a new project;
- `naavik launch` at a terminal offers it when the file is missing or out of
  date and the host builds its environment. A launch of a commit then stops
  for you to commit the file. Without a terminal (or with `--yes`) it is
  refused instead.

| | |
|---|---|
| naavik | With `installed`: the address in `pyproject.toml`, else the commit the naavik running was installed from. A version range becomes that commit; the name is never looked up on an index. With `this_repository` it is left out. |
| versions | Those pinned before, the first time those installed here, where they fit; `--upgrade` takes the newest. Differences from what is installed are listed. |
| `--extra`, `--extra-index-url` | Extras of `pyproject.toml`; other package indexes. Remembered in the file. |
| `--torch-build` | A file more, for hosts whose GPUs need another build of torch: [next section](#hosts-whose-gpus-need-another-torch-v100). |
| pip instead of uv | Only for the Python running, on Linux x86_64. For another version, or from a Mac: `pip install uv`. |
| out of date | The dependencies in `pyproject.toml` (with the file's extras) or `python_version` changed, or (asked at a terminal) another naavik is installed here than it pins, where `pyproject.toml` gives no address of naavik. Other changes do not count. |

A made file starts with a header; one without it was written by hand and is
never changed nor called out of date. To take a made file over, remove the
header. The rest of this page makes the file by hand.

## Hosts whose GPUs need another torch (V100)

PyTorch compiles each release several times, once per CUDA version, and a
build only runs on the GPUs it has kernels for. The default one is a CUDA 13
build, which starts at Turing (`sm_75`). A V100 (`sm_70`) and older GPUs need
the build `cu126`:

| Build | GPUs | torch |
|---|---|---|
| default (CUDA 13) | Turing (T4, RTX 20) and newer | every release |
| `cu126` (CUDA 12.6) | Maxwell to Hopper: P100, V100, T4, A100, L40S, H100; not Blackwell | up to 2.14, the last with this build |

Say it once for the host, in `hosts.yaml` (or in the control room, on the
host's settings):

```yaml
hosts:
  v100-cluster:
    python_environment:
      conda: {directory: /scratch/me/envs, torch_build: cu126}
```

and make the project's requirements file for it, once:

```bash
naavik update-requirements --torch-build cu126     # shows the change, asks, writes; then commit it
```

This writes `requirements/missions-cu126.txt` beside the default file and names
it in `naavik-project.yaml`:

```yaml
python_packages:
  requirements_file: requirements/missions.txt      # hosts that name no build
  python_version: "3.12"
  torch_builds:
    cu126: requirements/missions-cu126.txt          # hosts with torch_build: cu126
```

A launch installs the file of its host's build; nothing is installed on the
host by hand. From then on `naavik update-requirements` refreshes every file,
with the same versions in each. Where a build's index does not have the default
file's torch, that file has the newest it does have, and the command says so.

- A launch on a host whose build the project has no file for is refused (at a
  terminal, it offers to make it), as is a file that pins another build.
- `uv` is needed once the default torch is newer than the build's last one:
  pip then takes the newer torch, and the command refuses to write it.
- A run given a GPU its torch has no kernels for stops at its start, naming
  both and the build it needs, on a host and here.
- One host has one build. For a cluster with both V100 and Blackwell
  partitions, write it as two hosts.
- For a torch newer than 2.14 on a V100, compile it yourself, and write that
  file by hand with the wheel's address (`torch @ https://...#sha256=...`).
- A V100 computes `bf16` in software: use `precision: fp16`.

## Install uv

[uv](https://docs.astral.sh/uv/) resolves `pyproject.toml` for another
platform and Python version, which is what the host needs. Any one of:

```bash
curl -LsSf https://astral.sh/uv/install.sh | sh     # standalone, into ~/.local/bin
pip install uv
conda install -c conda-forge uv
```

```bash
uv --version
```

## The host's Python version

Resolve for the Python that runs on the host:

```bash
ssh <cluster> 'module load python/<version> && python3 --version'
# or, with the host in hosts.yaml: naavik show-site-interpreter
```

The examples below use 3.12; use what the host reports. With
`base_python: {on_host: ...}` it must match the host's identity; with
`uv` or `conda` it is `python_packages.python_version`.

## `this_repository`: naavik itself

```bash
cd naavik
mkdir -p requirements
uv pip compile pyproject.toml --extra vision \
    --python-version 3.12 \
    --python-platform linux \
    -o requirements/missions.txt
grep -i '^naavik' requirements/missions.txt    # must print nothing
```

`uv pip compile pyproject.toml` writes the dependencies only, not the
project itself. Leave out `--extra vision` if no mission uses the image
datasets. `--python-platform linux` resolves for Linux x86_64 even on a Mac.

```yaml
code: {framework_from: this_repository, python_paths: ["src"]}
python_packages:
  requirements_file: requirements/missions.txt
```

## `installed`: a project that uses naavik

### 1. Make the framework commit fetchable

The host installs the framework from Git, so the commit must be pushed:

```bash
cd naavik
git push origin <branch>
git rev-parse <branch>               # the full SHA (40 characters; 64 in a SHA-256 repository)
```

Always pin the full SHA: branch names and short SHAs are refused, since they
can point at different code later.

### 2. Project layout

```
my-project/
  pyproject.toml
  naavik-project.yaml      # what the mission files share (step 6)
  my_project/
    __init__.py
    components.py          # session_config.components_package
  configs/train.yaml
  missions/sweep.yaml
  requirements/missions.txt     # generated in step 4
```

### 3. Depend on the framework at that SHA

```toml
[project]
name = "my-project"
version = "0.1.0"
requires-python = ">=3.12"
dependencies = [
  "naavik[vision] @ git+https://github.com/abhishekbisht1429/naavik.git@<full sha>",
  # your own dependencies
]
```

Leave out `[vision]` if you do not use the built-in image datasets. Add
`tensorboard` (`naavik[vision,tensorboard]`) if your sessions use the
[`tensorboard`](../reference/builtin-components.md#tensorboard) resource:
it is not installed otherwise, and such a session is refused when it is
built.

### 4. Generate the requirements

```bash
cd my-project
uv pip compile pyproject.toml \
    --python-version 3.12 \
    --python-platform linux \
    -o requirements/missions.txt
grep -i '^naavik' requirements/missions.txt
# naavik @ git+https://github.com/abhishekbisht1429/naavik.git@<the same sha>
```

The framework must appear exactly once, at the full SHA; torch,
torchvision, and the rest are pinned with it.

### 5. Install the same framework on your workstation

The CLI runs locally, from the same commit:

```bash
pip install "naavik @ git+https://github.com/abhishekbisht1429/naavik.git@<the same sha>"
```

### 6. The project file and a mission file

```yaml
# naavik-project.yaml
code:
  framework_from: installed      # the framework comes from the environment
  python_paths: ["."]            # puts my_project/ on PYTHONPATH (["src"] for a src layout)
python_packages:
  requirements_file: requirements/missions.txt
  python_version: "3.12"
```

```yaml
# missions/sweep.yaml
format_version: 1
name: my-sweep
project_file: naavik-project.yaml
base:
  config_file: configs/train.yaml
jobs:
  cpu:
    per_experiment: {walltime: "00:15:00", cpus: 2, memory: 8G}
    recipes:
      - name: seeds
        vary: [{path: session_config.rng_seed, values: [1, 2]}]
```

In `configs/train.yaml`, set `session_config.components_package:
my_project.components`. The control room's **New session** also takes the
folder or file (`my_project/components.py`, or `src/my_project/components`
under `code.python_paths: [src]`) and writes the dotted name.

`components_package` is walked: each module below it is imported, so each
component it defines is registered. A folder there is walked only when it
is a package (holds an `__init__.py`); one holding Python files without it
is skipped with a `SkippedModulesWarning` naming it.

### 7. The host

Let naavik build the environment:

```yaml
python_environment:
  venv:
    directory: /scratch/me/envs
    base_python: {on_host: {identity: {...}}}   # from show-site-interpreter
    build_on: login_node                        # pip fetches from GitHub and PyPI there
```

Or use `python_environment: {existing: {path: /path/to/env}}`, an environment that
already has this framework commit and its dependencies (install them there
with the same `pip install ... @<sha>`).

### A host for this machine

To run the same mission file on your workstation, without committing each
change and in the environment your IDE already uses, let `naavik init` add a
host for this machine (it asks before adding to an existing hosts file):

```bash
naavik init --host here
```

It writes:

```yaml
hosts:
  here:
    connection: local
    scheduler: {builtin: {gpus: all}}             # any free GPU; or a count, or [indices]
    python_environment: {existing: {path: ...}}   # the environment running naavik
    missions_directory: ...                       # absolute, under ~/.local/share/naavik
    datasets_directory: ...
```

`naavik launch missions/sweep.yaml --host here` then needs no requirements
file (the environment exists), and with `--code-from working_tree` no commit; see
[Hosts](08-missions.md#hosts-this-machine-an-ssh-machine-or-a-cluster).

### 8. Commit, validate, launch

```bash
git add -A && git commit -m "Set up missions"
naavik validate missions/sweep.yaml
naavik launch missions/sweep.yaml
naavik status <launch-id>
```

`validate` checks that the framework is pinned exactly once and everything
else is pinned; the environment build's preflight checks that
`naavik` imports from the environment.

### A private framework repository

`pip install` on the host must then authenticate to GitHub. Either:

- an SSH URL, `git+ssh://git@github.com/...@<sha>`, with a deploy key on the
  host; or
- a wheel: build it (`python -m build` in the framework repository), copy it
  where the host can read it, and pin it with its archive hash:
  `naavik @ file:///N/.../naavik-0.5.0-py3-none-any.whl#sha256=<hash>`
  (`sha256sum` prints the hash).

## CUDA builds of torch

torch's Linux wheels on PyPI include CUDA, so no extra index is needed for
the default build. For another one `naavik update-requirements --torch-build`
makes the file ([above](#hosts-whose-gpus-need-another-torch-v100)). By hand:

```bash
uv pip compile ... --torch-backend <cuXXX>
```

and put `--extra-index-url https://download.pytorch.org/whl/<cuXXX>` at the top
of the file, for the host to find that torch.

## Without uv: freezing a tested environment

If you have a working environment on Linux x86_64 with the host's Python
version (for example a conda environment on a training machine):

```bash
python -m pip list --format=freeze --exclude-editable > requirements/missions.txt
```

Use `pip list --format=freeze`, not `pip freeze`: for packages installed by
conda, `pip freeze` writes `name @ file:///...` paths that do not exist on
the host (and `validate` refuses). Then edit the file:

- remove conda tooling (`conda`, `conda-package-handling`, `mkl-service`,
  ...), whose versions may not exist on PyPI;
- `framework_from: this_repository`: remove `naavik`;
  `installed`: replace it with the `git+...@<sha>` line;
- a `torch==X.Y.Z+cuXXX` line needs `--extra-index-url
  https://download.pytorch.org/whl/cuXXX` at the top.

This is less reliable than `uv pip compile`: conda builds can differ from
the PyPI ones `pip install --no-deps` will fetch.

A conda environment *on the host* is a separate choice:
`python_environment: {conda: ...}` creates it with Python and the project's
`python_packages.conda_packages`, then installs this file into it with
pip, so the file holds pip packages only.

## Updating

When `pyproject.toml` changes (or, with `framework_from: installed`, to move
to a new framework commit: push it, put its SHA in `pyproject.toml`, and
reinstall the CLI at that SHA), run the same `uv pip compile` command again
(add `--upgrade` to take newer versions within your ranges) and commit the
file. The next launch builds a new environment once; earlier launches keep
theirs.
