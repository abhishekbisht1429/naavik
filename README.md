# Naavik

[![Python 3.12+](https://img.shields.io/badge/python-3.12%2B-blue.svg)](https://www.python.org/)
[![Package version](https://img.shields.io/badge/version-0.5.0-blue.svg)](./pyproject.toml)
[![Python tests](https://github.com/abhishekbisht1429/naavik/actions/workflows/python-tests.yaml/badge.svg)](https://github.com/abhishekbisht1429/naavik/actions/workflows/python-tests.yaml)
[![License](https://img.shields.io/badge/license-Apache--2.0-green.svg)](./LICENSE)

Naavik is a component-based framework for training and analysing PyTorch models. It helps you launch, monitor, and compare experiments on your machine, over SSH, or on a Slurm cluster. Its command is available as `naavik` or `navik`.

Start with [your first Naavik run](docs/guide/00-naavik-first-run.md), or follow the component example below if you want to build a training workflow.

## Key terms

- **Session**: one training or analysis workflow, described by a
  **session file** (YAML) and kept in its **session directory**, with its
  state, logs, and checkpoints. A session exists whether or not it is
  running, as a program does.
- **Run**: a session in progress, as a process is a program running: from
  the moment the engine starts or continues the session until it stops.
  `naavik run` makes one; a resume is a new run of the same session. Each
  run has a **run id** and a **run record** in the run registry.
- **Component**: a piece of a session: a **resource** (a model, a dataset,
  the optimizer), a **step** (work every iteration), or a **hook** (work at
  fixed points).
- **Mission**: a **mission file** and every **launch** of it. A launch is the sessions started together on a host as **experiments**,
  with `naavik launch`: from a mission file, of **jobs** and **recipes**, or from
  one session file (`naavik launch --session`). An **attempt** is one try
  at an experiment (`naavik resume` makes the next); each attempt is a run.
- **Host**: a machine you launch missions on (this one, over SSH, or a
  Slurm cluster), in your **hosts file**; its **scheduler** runs the jobs
  (naavik's **builtin** one, or Slurm).
- **Project file** (`naavik-project.yaml`): what your project's missions
  share; `naavik init` writes it and a host for this machine.

A session is run by runs; a launch runs experiments, each attempt a run.
See [Missions, launches, experiments, sessions, and runs](docs/concepts/missions-sessions-runs.md).

> **Project status:** This project is under active development. The current API is suitable for experimentation and framework development, but review [Current behavior and limitations](docs/concepts/limitations.md) before using it for long-running or production workloads.


## Features

- Configuration-driven session construction with YAML and OmegaConf overrides
- Decorator-based registration and recursive component-package discovery
- Shared components with optional per-session-type registry overrides
- Explicit resource, hook, and step dependencies
- Opt-in rollback for partially initialized resources and session hooks
- Topological execution ordering and dependency-cycle detection
- Built-in batch, forward and loss steps configured in YAML, ordered by the `iteration_context` keys they read and write
- Session-level and iteration-level shared contexts
- Stateful component checkpointing and session restoration
- Restoration of Python, NumPy, PyTorch, and CUDA RNG state
- Spawn-based worker processes with error forwarding and heartbeat monitoring
- Single-node PyTorch DistributedDataParallel setup with coordinated stopping
- Resume and extend operations for saved sessions
- Analysis sessions driven by a trained-session checkpoint
- Mission launches, monitoring, run records, and comparisons with Naavik
- Built-in model loading, logging, checkpointing, DDP, data management, optimization, timing, TensorBoard, and infinite samplers

## Requirements

The package currently declares:

- Python 3.12 or newer
- PyTorch 2.13.0 (pinned)
- NumPy 2.4.4 or newer
- OmegaConf 2.3 or newer
- Matplotlib 3.10.9 or newer
- TensorBoard 2.20 or newer, optional (the `tensorboard` extra: the `tensorboard` resource and `tensorboard_summaries`)
- PyYAML
- pytest

See [`pyproject.toml`](./pyproject.toml) for the complete dependency list.

## Installation

### Install from GitHub

```bash
python -m pip install \
  "git+https://github.com/abhishekbisht1429/naavik.git@main"
```

### Development installation

```bash
git clone https://github.com/abhishekbisht1429/naavik.git
cd naavik
python -m pip install --upgrade pip
python -m pip install -e .
```

Missions need nothing extra: the launcher is part of the core install. For
the built-in image datasets, install the `vision` extra; from a clone, use
`python -m pip install -e '.[vision]'`. For the `tensorboard` resource and
`tensorboard_summaries` (writing TensorBoard files, and reading them in
reports), install the `tensorboard` extra: sessions are compared by the
metrics their events record without it. A project upgrading from a version
that required TensorBoard and using that resource adds the extra to its
dependency (`naavik[tensorboard] @ ...`) and runs `naavik update-requirements`;
without it `validate` refuses such a mission, naming the extra. See
[mission setup](docs/guide/10-mission-projects.md) for environment and CUDA
considerations.

### Optional: Graphviz

The `model_diagram` built-in lays out its pictures with Graphviz when the
`dot` program is installed, and falls back to matplotlib otherwise. Graphviz
is a system program, so it is not a pip dependency:

```bash
conda install -c conda-forge graphviz   # or: sudo apt-get install graphviz
```

## Quick start

This example defines a stateful resource, a training step, and a lifecycle hook. The framework discovers the component module, creates the components from YAML, spawns a worker, and runs five iterations.

### 1. Create a project package

```text
my_project/
├── __init__.py
├── config.yaml
└── components/
    ├── __init__.py
    └── demo.py
```

The package containing decorated components must be importable by both the parent process and spawned worker processes.

### 2. Define components

Create `my_project/components/demo.py`:

```python
from dataclasses import dataclass

from naavik.components import (
    LifecycleHook,
    StatefulResource,
    Step,
    configuration_schema,
    hook,
    reads,
    requires_resource,
    resource,
    step,
    writes,
)
from naavik.session import TrainingSession


@dataclass(frozen=True)
class CounterConfig:
    start: int = 0


@resource("counter")
@configuration_schema(CounterConfig)
class CounterResource(StatefulResource):
    def __init__(self):
        super().__init__()
        self.value = self.cfg.start

    def setup(self, session: TrainingSession) -> None:
        pass

    def teardown(self, session: TrainingSession) -> None:
        pass

    def get_state(self) -> dict[str, int]:
        return {"value": self.value}

    def set_state(self, state: dict[str, int]) -> None:
        self.value = state["value"]


@dataclass(frozen=True)
class IncrementConfig:
    amount: int = 1


@step("increment")
@configuration_schema(IncrementConfig)
@requires_resource("counter")
@writes("counter_value")
class IncrementStep(Step):
    def run(self, session: TrainingSession) -> int:
        counter = self.get_dependency("counter")
        counter.value += self.cfg.amount
        return counter.value


@dataclass(frozen=True)
class ProgressConfig:
    call_every: int = 1


@hook("progress")
@configuration_schema(ProgressConfig)
@reads("counter_value")
class ProgressHook(LifecycleHook):
    def __init__(self):
        super().__init__()
        self.call_every = self.cfg.call_every

    def pre_session(self, session: TrainingSession) -> None:
        pass

    def post_session(self, session: TrainingSession) -> None:
        pass

    def pre_iteration_callback(self, session: TrainingSession) -> None:
        pass

    def post_iteration_callback(
        self, session: TrainingSession, counter_value: int
    ) -> None:
        print(f"iteration={session.iteration}, counter={counter_value}")
```

Each component declares its settings as a dataclass with `@configuration_schema`
and reads them from `self.cfg`; a misspelled key or a missing setting is refused
before the run starts (see
[Declaring a configuration schema](docs/concepts/component-model.md#declaring-a-configuration-schema)).
The step and the hook share a value through the iteration's context: `@writes`
stores what `run` returns under `counter_value`, and `@reads` passes it to
`post_iteration_callback` as the `counter_value` argument (see
[Ordering by dataflow](docs/guide/02-wiring-components.md#ordering-by-dataflow)).

### 3. Create the YAML configuration

Create `my_project/config.yaml`:

```yaml
session_config:
  rng_seed: 42
  sessions_dir: ./sessions
  max_iterations: 5
  components_package: my_project.components
  device: cpu

resources:
  counter:
    start: 0

steps:
  increment:
    amount: 2

hooks:
  progress:
    call_every: 1
  data_recorder:
    scalars:
      call_every: 1
  checkpointer:
    checkpoint_every: 5
```

Components are listed by kind under `resources`, `steps` and `hooks`, and each
entry must name a component visible to the active session type; listing one
under the wrong kind is an error. The groups are optional: a component may
also be listed directly at the top level of the file, next to `session_config`, and the
two layouts can be mixed. Listing order is not execution order -- steps run in
the order their data flows. `role_bindings` maps a role name to a registered
implementation, and configuration belongs under that implementation name (see
[wiring](docs/guide/02-wiring-components.md)). An entry with an empty value
(`counter:`) configures a component with its defaults. A component another one
requires needs an entry only when it has a setting without a default.

### 4. Run it

From the directory containing `my_project`:

```bash
naavik run my_project/config.yaml
```

`naavik run` runs the session with the engine, here: one run, recorded in
the run registry (`naavik runs list`). It prints the session directory, so
an interrupted session continues with
`naavik run --resume-session ./sessions/session_<time>`.

### 5. Launch it on a host (optional)

To run on another host, follow it with `naavik status`, or sweep values,
launch it. Launches run a commit (or a snapshot of your working
tree), so make the directory a Git repository with a first commit, and let
`naavik init` write the project file and a host for this machine, once:

```bash
git init && git add my_project && git commit -m "first commit"
naavik init
naavik launch --session my_project/config.yaml
```

See [your first run](docs/guide/00-naavik-first-run.md) for what `naavik
init` writes, and [Running missions](docs/guide/08-missions.md) for sweeps
and other hosts.

### Running the engine from your own program

The engine also runs inside a program of your own
(`python -m my_project.train --config my_project/config.yaml`): to embed a
session, or to extend one. See
[Running the engine from Python](docs/reference/engine.md).

## Training a real model

The quick start writes its own step. For ordinary training you do not have to:
the built-in `load_batch`, `forward` and `compute` steps and the `optimizer`
resource do the work from configuration, so the only code is a dataset and a
model, registered as resources:

```python
import torch
from torch import nn

from naavik.components import ModuleResource, Resource, resource


@resource("toy_dataset")
class ToyDataset(Resource):
    def __init__(self):
        super().__init__()
        self.inputs = torch.randn(256, 8)
        self.targets = (self.inputs.sum(dim=1) > 0).long()

    def setup(self, session):
        pass

    def teardown(self, session):
        pass

    def __len__(self):
        return len(self.inputs)

    def __getitem__(self, index):
        return self.inputs[index], self.targets[index]


@resource("classifier")
class Classifier(ModuleResource):
    def __init__(self):
        super().__init__()
        self.net = nn.Sequential(nn.Linear(8, 32), nn.ReLU(), nn.Linear(32, 2))

    def forward(self, inputs):
        return self.net(inputs)
```

In the session's YAML, next to `session_config`:

```yaml
role_bindings: {model: classifier, dataset: toy_dataset}

resources:
  classifier:
  toy_dataset:
  ddp: {world_size: 1, backend: gloo}
  data_manager: {batch_size: 32, num_workers: 0, pin_memory: false}
  optimizer: {optimizer: {name: AdamW, kwargs: {lr: 0.001}}}

steps:
  load_batch: {fields: [inputs, targets]}         # batch -> inputs, targets
  forward: {args: [inputs], outputs: logits}      # classifier(inputs)
  compute#loss: {function: cross_entropy, args: [logits, targets], outputs: loss}
```

Each step names the `iteration_context` keys it reads and writes, and the
session orders the steps by them; `optimizer` brings in `backward` (which reads
`loss`) and the update after it. [Building an
iteration](docs/guide/03-building-an-iteration.md) walks through this run and
varies it: several loss terms, a second model, two views of one input.

## Documentation

The [documentation index](docs/README.md) helps you find a path for running
experiments or building components, along with the command and API references.
To launch a sweep or use another machine, see [running missions](docs/guide/08-missions.md).
To inspect and compare results, see [run records](docs/guide/13-run-registry.md)
and [comparing runs](docs/guide/12-comparing-sessions.md).

Working on the framework itself? See
[development and testing](docs/development.md).

## License

This repository is licensed under the [Apache License 2.0](./LICENSE).

---
**Author Note**
This README was created with the help of ChatGPT/Claude. Please open an issue if you find anything missing or inconsistent.
