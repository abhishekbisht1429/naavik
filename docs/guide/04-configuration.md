# Configuration

[← Docs](../README.md) · [Project README](../../README.md)

Every run is described by a YAML file that is one session. This page covers
that structure, the `session_config` fields each session must supply, and how
to override values from the command line when starting a new session.

Resuming or extending an existing checkpoint uses a different set of rules —
see [Checkpoints, resume, and extend](05-checkpoints-and-resume.md). For the
complete flag list, see the [CLI reference](../reference/cli.md).

## YAML structure

The top level of the file is the session: its `session_config`, its
components, and optionally `includes`, `role_bindings`, `session_type`, and
`session_kwargs`:

```yaml
session_config:
  rng_seed: 42
  sessions_dir: ./sessions
  max_iterations: 1000
  components_package: my_project.components
  device: cuda:0

model:
  hidden_size: 512

train:
  learning_rate: 0.0003

data_recorder:
  scalars:
    call_every: 10
```

`session_config` fields:

| Field | Required | Meaning |
|---|:---:|---|
| `rng_seed` | Yes | Seed used for Python, NumPy, PyTorch, and CUDA RNG initialization |
| `sessions_dir` | Yes | Parent directory for timestamped session directories |
| `max_iterations` | One of these two (training) | Number of training iterations. An analysis session takes neither: it runs one pass (see below) |
| `epochs` | One of these two (training) | Length of the run in epochs of the data; the session turns it into `max_iterations` (see below) |
| `components_package` | Yes | Importable package recursively scanned for decorated components |
| `device` | No | `cpu` (default), `cuda` or `cuda:N`, N counting the devices `CUDA_VISIBLE_DEVICES` leaves visible. Anything else, CUDA where it is not available, or an N past the visible devices is refused when the session is built. A checkpoint restored where its CUDA device is unavailable loads on CPU with a warning. Under `nccl` DDP each rank runs on its own GPU instead (see [Devices and ranks](06-distributed-training.md#devices-and-ranks)) |
| `show_execution_graph` | No | Print the resolved lifecycle graph on entry; defaults to `true` |

### Run length in epochs

Give a training run's length as exactly one of `max_iterations` or `epochs`.
Giving both, or neither, is an error. An analysis session takes neither (see
*Analysis* below). With `epochs`, the session asks its
`data_manager` resource how many iterations that many epochs take. It asks
once, when the session is built, and the answer becomes
`session_config.max_iterations`, which everything else reads (the iteration
loop, `$max_iterations` in schedules, the loggers). The execution graph shows
both values, e.g. `Max iterations: 8 (from 3 epochs)`, and the checkpoint
stores both.

```yaml
session_config:
  rng_seed: 42
  sessions_dir: ./sessions
  epochs: 90
  components_package: my_project.components
```

- **Training.** An epoch is what the training `DataManager`'s sampler counts
  as one: the dataset padded to a multiple of `ddp.world_size`. The total is
  `ceil(epochs * padded_size / batch_size)`, where `batch_size` is the global
  batch. The sampler never stops between epochs, so the last batch may start
  the next epoch, and every sample is seen at least `epochs` times. An empty
  dataset or a `batch_size` that `ddp.world_size` does not divide is refused
  when the session is built.
- **Analysis.** An analysis session runs one pass and its file gives no run
  length. With a `data_manager` the pass is its data, once, in order:
  `ceil(N / batch_size)` iterations, or `floor` with `drop_last` (the
  session's `max_iterations`, with `epochs` 1). Without one, the steps run
  once. To go over something several times, loop inside a step. A file that
  still gives `max_iterations` or `epochs` runs the same single pass with a
  warning, and the value is not kept; a later release refuses it. A recipe
  that overrides or varies either for an analysis session is refused when
  the mission is compiled.
- **Your own data manager.** If you bind `data_manager` to your own resource,
  it counts epochs only if it subclasses
  `naavik.components.EpochSource` and implements
  `iterations_for_epochs(epochs)`. Otherwise `epochs` is refused.
- **Resuming** keeps the total that was stored, even under a different world
  size, so schedules do not move mid-run.

A session directory is created as:

```text
<sessions_dir>/session_YYYYMMDD_HHMMSS/
```

The resolved session configuration is written to `config.yaml` in that directory.

Besides `session_config` and component mappings, a session file may hold
`role_bindings` ([wiring](02-wiring-components.md)) and
`import_components`, which takes components of an earlier run into the session
([importing components](../reference/import-components.md)).

These top-level names are reserved and cannot name a component:
`session_config`, `session_type`, `session_kwargs`, `role_bindings`,
`import_components`, `includes`, `resources`, `hooks`, `steps`, and the deprecated
`component_bindings`, `aliases` and `components`.
`role_bindings`, `resources`, `hooks` and `steps` are newly reserved: a
component registered under one of them is refused when it is registered, with
an error naming the reserved word; rename it. A reserved name listed inside a
group is refused too.

### Grouping components by kind

Components may be listed under `resources`, `hooks` and `steps` instead of
directly at the top level of the file:

```yaml
session_config: {...}

role_bindings:
  model: classifier
  dataset: my_dataset
  data_manager: data_manager#train   # what every other consumer gets

resources:
  classifier:                 # an empty value: configured, no settings
  my_dataset: {root: ./data}
  ddp: {world_size: 1, backend: gloo, master_addr: localhost, master_port: 12355}
  data_manager#train: {batch_size: 32, num_workers: 2, pin_memory: true}
  data_manager#validation: {batch_size: 256, num_workers: 2, pin_memory: true}

steps:
  load_batch: {fields: [inputs, targets]}
  forward: {args: [inputs], outputs: logits}
  compute#loss: {function: cross_entropy, args: [logits, targets], outputs: loss}

hooks:
  data_recorder: {scalars: {call_every: 10}}
  evaluator:                  # wired to the validation data
    dependency_bindings: {data_manager: data_manager#validation}
    every: 100
```

`classifier`, `my_dataset` and `evaluator` stand for components of your own
project.

- A group is checked, not guessed: a step listed under `resources` is an error
  that names the group it belongs in -- when the session is built and when
  `--extend-session` lists a component in a group.
- A component is listed once. Two groups, or a group and the top level, is an
  error naming both places.
- The two layouts may be mixed, so a configuration can be moved over a part at
  a time.
- Listing order is not execution order; steps are ordered by the values they
  read and write.
- The configuration is stored as written: `config.yaml` in the session
  directory and every checkpoint keep the grouped layout.
- An override addresses a component by its name with `naavik run` and
  `naavik launch --session` (`--override forward:args=[x]`, wherever `forward` is listed; a path
  through a group, `steps.forward.args`, is refused with that advice). The
  engine's `--config` and `--extend-session` take the path where it is
  listed: `steps.forward.args=[x]`; there, `forward.args` for a `forward`
  listed under `steps` is refused with the path to use. The launch-topology overrides stay `ddp.<key>` either way.

An empty value (`classifier:`) configures a component with no settings, the
same as `classifier: {}`, at the top level or in a group.

`role_bindings` had earlier names (`component_bindings`, `aliases`) that are
still read; see [Earlier names](../reference/earlier-names.md#components-and-session-files).

A file is one session. The earlier form, a `sessions` list holding one
entry, is still read, with a warning to move the entry's keys to the top of
the file. A file with several sessions is refused: split it into one file per
session.

## Sharing configuration between files

A session file can take part of its configuration from other files, with
`includes`. Each included file is a *fragment*: a mapping shaped like (part
of) a session, such as a model, an optimizer recipe, or data settings.

<!-- docs-test: skip: the included files are not next to this page -->
```yaml
# configs/dino_small.yaml
includes: [common/vit_s16.yaml, common/dino_optimizer.yaml]
session_config:
  rng_seed: 0
  sessions_dir: ./sessions/dino
  max_iterations: 1000
  components_package: my_project.components
optimizer:
  optimizer: {kwargs: {lr: 0.0005}}   # overrides the fragment's lr
```

```yaml
# configs/common/dino_optimizer.yaml
optimizer:
  optimizer: {name: AdamW, kwargs: {lr: 0.001, weight_decay: 0.04}}
clip_gradients: {max_norm: 3.0}
```

- Fragments are merged **in list order**, then the session file itself on
  top. Mappings merge key by key; **every other value, lists included, is
  replaced whole**, so a fragment's `steps` order or freezing `rules` is
  replaced, not appended to.
  A session file that sets a value of a component a fragment gives, as above,
  is written by hand: the control room changes such a component in its shared
  file, or copies it into the session (see **Changing a shared value** below).
- Paths are **relative to the file that names them**. A fragment may have
  its own `includes`, merged under the fragment's own settings.
- **Two fragments may not set one value differently**: that is an error
  naming both files and the setting, so reordering or adding a fragment
  can never change a setting without anyone noticing. Set it in one of
  them, or override it in the file that includes them. An empty value
  (`ddp:`) or an empty mapping (`ddp: {}`) merges with a mapping, as
  everywhere, but not with a plain value: `model: {}` in one fragment and
  `model: 3` in another is the same error.
- A missing file, a fragment that is not a mapping, a fragment with
  `sessions`, and includes that form a cycle are errors naming the chain
  of files. In a file of the earlier `sessions: [...]` form, `includes`
  belongs in the entry, not at the top of the file.
- `--override` applies after the includes are merged.
- **A shared file holds only components.** The session's own settings
  (`session_config`, `role_bindings`, `import_components`, `session_type`,
  `session_kwargs`) belong to each session: a file included whole must not
  set them. A component's own wiring, `dependency_bindings` in its entry, is
  part of the component and may be shared. A session including such a file
  still loads and can be edited, but
  launching it (and `naavik validate`) is refused, naming the shared file,
  the key and the session that includes it. A launch made before is retried,
  resumed and extended as it ran. Move the settings into the sessions
  that include the file: the session editor's **Move session settings into
  the sessions** does it in one save (`MoveSessionSettingsIntoSessions`, see
  [config files and session edits](../concepts/config-files-and-session-edits.md)).
  An item taking only some components never takes `session_config`.

**Taking only some components of a file.** An item may name the
components it takes from a file instead of the whole file:

<!-- docs-test: skip: the included files are not next to this page -->
```yaml
includes:
  - common/vit_s16.yaml                            # the whole file
  - file: ../shared-components/training.yaml       # only these components
    components: [optimizer, logger#validation]
```

- The file is read as any included file (its own `includes` merged), then
  only the named components' entries are taken, each at the keys it has
  there: top level, or in its group (`hooks: {logger#validation: ...}`).
  Nothing else of the file is taken: not its other components, nor
  `session_config`, `session_type` or `role_bindings`. A component that a
  taken one depends on is not taken with it; name it too, or set it in the
  session.
- What is taken merges like any fragment: the same rules about two files
  setting one value, and the including file on top. A component that is
  not taken cannot clash with anything.
- An item has exactly `file` and `components` (one or more names, each
  once); a whole file is named by its path alone. A name the file does not
  list as a component is an error naming what it lists.
- `config_sources.yaml` records `components` for a file taken this way.
- An earlier naavik refuses this form ("must be a list of file paths")
  when it loads the file itself, as `naavik run --config` on a host does.
  A mission does not depend on its hosts' version: the launcher merges the
  includes and sends the merged config.

The run records one complete config: its `config.yaml` has every included
setting and no `includes`. Next to it, `config_sources.yaml` lists the
files it was built from, each with its SHA-256 and the file that included
it. For a launch the includes are read from the launch's commit and must
stay inside the repository; see [Running missions](08-missions.md).

A Python program can load a file the same way:
`naavik.config_files.load_session(path).session`. A session given a
mapping that still lists `includes` refuses it.

**Changing a shared value.** In the control room, a session opens as its
canvas, and a component that comes from a fragment is read-only until you
choose: **Edit the shared file** (every session sharing it gets the change)
or **Copy to this session** (the component is written into the session's
own file, and no longer follows the fragment). Before saving you see every
session and mission it reaches and what each one's check says; saving
writes every file at once or none. The canvas saves a change by itself once
it is checked, and every save is kept in the checkout's
[config history](../concepts/config-history.md): Undo reaches saved changes
after a reload too, and **History** restores any earlier version. The same edit from Python, and the
rules it follows, are in
[Config files, the execution graph, and session edits](../concepts/config-files-and-session-edits.md#the-session-edit).

### No `${...}` interpolation

OmegaConf interpolation (`${common.lr}`, `${oc.env:USER}`) is refused when
a config is loaded, from a file or an `--override`: values are never
resolved, so it would reach the component as that literal text. Share
settings with includes instead. Write `\${` for a value that must contain
a literal `${`. The one exception is a named path of the host.

### Named paths of the host: `${path:NAME}`

```yaml
# the session config
flowers102:
  root: ${path:datasets}/flowers102
```
```yaml
# hosts.yaml: each host says where it is
hosts:
  cluster:
    paths:
      datasets: /N/project/mylab/datasets
```

A value may name a directory that each host has in its own place. A launch
(`naavik launch`, `naavik validate`) fills it from the
[`paths`](../reference/hosts-file.md#paths) of the chosen host, after
overrides and varied values, so every experiment gets a config with plain
paths. A host that does not define the name refuses the launch. The named
directory must exist on the host (checked before anything runs); what is
below it need not. It is for what experiments read: `session_config.sessions_dir`
and `includes` cannot have one.

The control room shows and edits it as the text it is.

Nothing else fills them: `naavik run` and the engine refuse such a config,
and an override of `naavik resume` or `extend` cannot have one.

### Shared in a campaign, or across campaigns

In a repository with [campaigns](../concepts/campaigns.md), where a
fragment lives says who may include it. A campaign's sessions include
fragments from their campaign's `shared-components/` and from the
repository's `shared-components/` (shared by every campaign), never from
another campaign's: `naavik validate` and a launch refuse that, naming the
include. In the control room, a component's dialog moves its configuration
into either place (**Share in campaign**, **Share globally**), or
copies a shared one into the session (**Copy to this session**).

## Running a config

```bash
naavik run my_project/config.yaml
```

`naavik run` runs the session of the file with the engine, here, in this
process: one run, recorded in the [run registry](13-run-registry.md). It
needs no project file and no host; your package imports from the current
directory, as with `python -m`. It prints the run id and the session
directory (`<sessions_dir>/session_<time>/`); resume that session with
`naavik run --resume-session <session dir>`
([Resume](05-checkpoints-and-resume.md#resume)).

To launch it instead (on another host, followed with `naavik
status`, resumed with `naavik resume`), use `naavik launch --session
my_project/config.yaml` ([Running missions](08-missions.md#one-session-file-followed-naavik-launch---session)).
A launch gives each experiment its own session directory, so there
`session_config.sessions_dir` is set by naavik and an override of it is
refused.

## Overrides

```bash
naavik run my_project/config.yaml \
  --override session_config.max_iterations=2000 \
  --override data_recorder.scalars.call_every=25 \
  --override forward:args=[x]
```

- `--override PATH=VALUE` sets a path relative to the session
  (`session_config.max_iterations`, or a component listed at the top
  level); `--override component:PATH=VALUE` a path inside that component's
  entry, wherever it is listed (top level or a group). A path through a
  group (`steps.forward.args`) is refused: use `forward:args`. A list item
  is picked by its key: `optimizer:param_groups[match=backbone.*].kwargs.lr=0.1`
  ([addresses](../reference/mission-files.md#addresses)). Repeat the
  flag for more.
- Overrides apply after the includes are merged.
- `VALUE` is read as YAML, as a session file is: `3e-4` and `3.0e-4` are
  both numbers; quote it (`'3e-4'`) for the string.

A mission file sets values the same way, with `overrides` and `vary` (see
[mission files](../reference/mission-files.md#recipes)). Running the engine
from a program of your own takes `--override` too, with OmegaConf's value
rules; see [Running the engine from Python](../reference/engine.md#overrides).

The `ddp.world_size`, `ddp.master_addr` and `ddp.master_port` keys are an
exception to everything on this page: they describe the machine a run is
launched on rather than the run itself, and are resolved fresh on every launch.
See [The launch decides the topology](06-distributed-training.md#the-launch-decides-the-topology).

---

**Next:** [Checkpoints, resume, and extend](05-checkpoints-and-resume.md) —
saving a session and continuing it later.
