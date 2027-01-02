# API Summary

[← Docs](../README.md) · [Project README](../../README.md)

A flat list of the public imports and the members of each public type. This is
a lookup table, not an explanation — each entry links to the page that explains
it where one exists.

The supported public imports are grouped by responsibility:

```python
from naavik.components import (
    ModuleResource,
    Resource,
    Step,
    resource,
    step,
)
from naavik.components.builtin import Checkpointer, TrainedModel
from naavik.engine import Configurator, TrainingEngine
from naavik.session import (
    AnalysisSession,
    TrainingSession,
    register_session_type,
)
```

`Resource` defines `setup(session)`, `rollback_setup(session)`, and
`teardown(session)`. `SessionHook` defines `pre_session(session)`,
`rollback_pre_session(session)`, and `post_session(session)`.
The rollback methods are concrete no-ops by default, so existing subclasses
remain valid without implementing them. A component should override its
rollback method only when failed initialization can leave partial effects to
release.

`naavik.components.EpochSource` is the interface a resource bound
as `data_manager` implements to support `session_config.epochs`.
`iterations_for_epochs(epochs)` is called once, before `setup`, and returns
the iterations those epochs take; both built-in data managers implement it
(see [run length in epochs](../guide/04-configuration.md#run-length-in-epochs)).

`naavik.dataloader` remains the public home of the infinite
samplers. `DistributedInfiniteSampler.get_state()` records how far an epoch
got across all ranks, and `set_state()` rebases a saved position onto the rank
and world size the sampler was built with, so a saved position can be restored
under a different topology.

`naavik.engine` exports `LaunchTopology` and
`resolve_launch_topology`, which settle a run's process topology from the
command line, the environment and the configuration, and `host_rendezvous`,
which binds the topology's rendezvous port (a free one when none is set) and
holds it in a `HostedRendezvous` until `close()`; the engine calls it for
every multi-process launch.

`naavik.components.builtin` also exports the classes of the built-ins
(see the [built-in components](builtin-components.md) for each one's
configuration):

- infrastructure and observability: `DDPResource` (`ddp`), `DataManager` /
  `AnalysisDataManager` (`data_manager`), `TrainedModel` (`trained_model`),
  `Checkpointer`, `DataRecorder` / `AnalysisDataRecorder`
  (`data_recorder`), `Logger` / `AnalysisLogger` (`logger`, deprecated), `Timer`,
  `Tensorboard`, `TensorboardSummaries`, `Profiler`, `ModelDiagram`,
  `LayerInspector` (and `LayerCapture`, what it captures);
- the [generic steps](generic-steps.md): `LoadBatch`, `Forward`,
  `AnalysisForward`, `Compute`;
- the [optimization chain](optimization.md): `OptimizerResource`,
  `ForwardContext`, `Backward`, `FreezeGradients`, `ClipGradients`,
  `OptimizerStep`, `GradientProcessor`;
- the [fine-tuning](fine-tuning.md) resources: `ModulePart`,
  `BackboneWithHead`, and `FineTunedModel`, the deprecated former name of
  `backbone_with_head`;
- the [self-supervised](self-supervised.md) parts: `ProjectionHead`,
  `MultiView`, `EMATeacher`, `EMAUpdate`, `DINOLoss`
  (`dino_distillation_loss`);
- the [transformer](transformer-blocks.md) composites: `PatchTransformer`,
  `PooledPatchTransformer`, `AttentionPooledEncoder`.

They are configured by name in YAML; only `GradientProcessor` is meant to be
subclassed.
`naavik.config_files` is the package for config files as documents: `loading`
(re-exported by the package), `writing`, `address` and `edits` (below; their
earlier names `naavik.yaml_edit`, `naavik.launcher.config.address` and
`naavik.launcher.config.edits` still import the same modules). It loads a
session file the way `--config` does:
`naavik.config_files` loads a session file the way `--config` does:
`load_session(path, *, reader=None)` returns a `LoadedSession` (`session`,
with its `includes` merged, an item `{file, components}` taking only those
components' entries; `sources`, the `ConfigSource`s `path`, `sha256`,
`included_by`, `components` (the names taken, None for a whole file;
`as_json` writes it only when set); `wrapped`, true for a file in the earlier `sessions: [entry]`
form, with `rest`, that form's other top-level keys, and
`unwrap_advice(path)`). The engine warns about the earlier form with
`SessionsListWarning`. `load_config(path, *, reader=None)` returns the same
in the earlier shape, `LoadedConfig` (`config` = `{"sessions": [session]}`,
`sources` = `[sources]`). `LocalFiles` (default) and `RepositoryFiles(read)`
are the readers; problems, including a file with several sessions, raise
`ConfigFileError`. `read_yaml(text)` gives the value any YAML text reads
as in a session file (OmegaConf's reading: `3e-4` a float, a date a string,
a key written twice refused; one scalar or an empty text too), raising
`yaml.YAMLError`. `check_no_interpolation` and
`unescape` are the `${` rules. `load_session` refuses a path placeholder
(`${path:NAME}`) with `UnfilledPathError` (`unfilled`, the
`PathPlaceholder(where, name)`s, and `names`) unless
`allow_path_placeholders=True`; `path_placeholders(config)` lists them and
`fill_paths(config, paths, where)` fills them; see
[Sharing configuration between files](../guide/04-configuration.md#sharing-configuration-between-files).

`naavik.reporting` compares sessions (see
[Comparing sessions](../guide/12-comparing-sessions.md)): `sources.tensorboard_command(sessions)` gives the command that shows sessions (name -> directory) in TensorBoard, each under its name (None for none); `sources.session_roots(runs=(), missions=(), fetched=None)` gives the directories to read for recorded runs and missions (a mission where it ran when that is this machine, else its fetched copy, never downloaded; `ReportError` otherwise, `NotFetched` naming every mission that ran elsewhere and has no copy, each a `MissingCopy(index, mission, host, looked_at)`), as `summarize --runs/--mission` reads them; `sources.mission_sources(missions, fetched=None)` says where each mission is read (`MissionSource(mission, path, fetched, host, fetched_at)`, `fetched_at` the copy's last fetch from its `fetched.json`); `discover_sessions(*roots,
include=(), exclude=())` returns a `Discovery` (`roots`, `sessions`:
`SessionRecord`s with `session_id`, `session_dir`, `attempts`, ...,
`problems`); `summarize_sessions(discovery, metrics=(), *, tags=(), last_n=None,
group_by_seed=True, seed_keys=DEFAULT_SEED_KEYS,
ignored_keys=DEFAULT_IGNORED_KEYS, sort=None)` returns a `Summary`
(`columns`, `sessions`: `SessionSummary`s with `record` (its `SessionRecord`),
`session_id`, `hyperparameters`, `metrics`: `MetricSummary`s, `group`;
`groups`: `GroupSummary`s with `stats[(tag, field)]`: `Stats`, `shared`,
`unknown_config_sessions`, `problems`); `render_markdown`, `render_csv(summary, table=...)` and
`render_json` write it. A metric is a `Metric(tag, direction=None)` or the
text `"tag[:min|:max]"`; `metrics=None` reports no tag at all, only the
sessions, the settings they differ in and their seed groups (sessions that
write no scalar can then be compared too). Its numbers are computed with the
summary operators (`naavik.summaries`), as `naavik.presentation`'s are: the
mean of the last N points is of the finite ones among them. Options that
cannot be met raise `ReportError`. An event file is read once and remembered until it changes (another file, size or time; at most `reporting.events.REMEMBERED_POINTS` points in all), so summarizing again rereads only what grew. `curves.session_curves(summary, tags, max_points=2000)` gives a summary's metric curves as data: `sessions`, each a `SessionCurve` (its points of a tag by step, non-finite values left out and counted), and `bands`, each seed group's `GroupBand` (at each step any member wrote, `stats` as a group's `Stats`: mean, std, min, max, `n`, `missing`); a curve over `max_points` is reduced: its steps are put into buckets of equal width (ranges of steps, of the least power of two that leaves at most `max_points // 4` of them), each keeping its first, lowest, highest and last point (`reduced_from`), so a bucket is the same steps whatever was recorded in it; a tag a session did not write is in `problems`.

`naavik.presentation` presents what sessions recorded (see
[Presenting what sessions record](../concepts/presenting-recorded-values.md));
everything a user of it needs is in the package itself. A
`Selection(launches=(), runs=(), directories=(), include=(), exclude=(),
seed_groups=True, seed_keys=None, ignored_keys=None, fetched=None)` says
which sessions. `curves(sessions, quantity, *, iterations=IterationRange(),
budget=Budget())` (`sessions`: a `Selection`, or `RecordedSession`s) returns
`Curves` (`quantity`, `bucket_width`, `first_iteration`, `last_iteration`,
`lines`: `Line`s with `values`, `nonfinite` and `buckets`: `LineBucket`s;
`bands`: `Band`s with `members` and `buckets`: `BandBucket`s; `notes`;
`cursor`); `curves_update(sessions, quantity, cursor, ...)` returns a
`CurvesUpdate` (`reset` with `curves`, or the changed `lines` and `bands`
with only the buckets to replace and the starts of those `removed`) and
`apply_update(shown, update)` applies it. `across(selection, quantity, x, *,
field="last", best=None, last_n=None)` (`field`: `last`, `best`, `mean_last_n` or
`mean`) returns an `Across` (`lines`:
`AcrossLine`s with `name`, `settings` and `points`: `AcrossPoint`s with `x`,
`sessions`, `mean`, `deviation`, `low`, `high`; `notes`).
`quantities(sessions)` lists what was recorded (`Quantity`: `name`, `kind`,
`sessions`, `recordings`, `first_iteration`, `last_iteration`, and a
tensor's or table's `shape`, `dtype`, `columns`, `view`);
`provenance(selection)` gives a `SessionsProvenance`: `sessions`
(`Provenance`: `campaign`, `mission_file`, `launch`, `experiment`, `job`,
`recipe`) and `tree` (`ProvenanceNode`s). `recorded_value(session, quantity, *, iteration=None, view=None, at=(),
bins=30, over=None, across=None, columns=None, budget=Budget())` returns a
`RecordedValue` (a tensor, table or picture as `view` draws it: `lines`, `cells`,
`histogram`, `image`, `table`, `scatter` or `picture`; `views`, `iterations`, `at`, `notes`) and
For analyses of a training's checkpoints:
`analysis_values(selection, quantity, *, field=None, repeats="newest",
combines=None)` (an `AnalysisValues`: `field`, `role`, `axis`, `cells`:
`AnalysisCell`s), `analysis_quantities(selection, *, analysis=None,
combines=None)` (an `AnalysisQuantities`: what they measured, each with its
`combine` strategy, where it comes from and the session file a choice is
made for; the runs analysed, the settings they differ in),
`combined_value(selection, quantity, *, analysis=None, combines=None,
view=None, ...)` (one analysis's quantity combined over its batches, a
`RecordedValue` with its `combine` and `batches`) and
`analysis_chart(selection, measures, keep=(), *, held=None, averaged=(),
bins=None, along="iteration", repeats="newest", analysis=None,
checkpoints=None, combines=None)`, every chart of them (an `AnalysisChart`: `measures`,
`keep`, `coordinates`: `ChartCoordinate`s saying each one's treatment,
`series`: `ChartSeries` of `ChartPoint`s or a histogram each, `ranges`,
`notes`); a measure is a `ChartMeasure(quantity, field=None, entry=None,
change=None, distance="l2")`. `chart_fields(quantities)` gives what is on
offer (`ChartFields`), and `check_chart(fields, placed)` what a placement in
`SLOTS` makes (`ChartCheck`: its `form`, one of `FORMS`, or the rule it
breaks). `field`: `mean`, `sum`, `min`, `max` or `last`; None: by the
quantity's combine strategy (`naavik.quantities.COMBINES`), as `combines`
chooses (`{(analysis session file, quantity): CombineChoice(combine,
weight=None, sample_axis=None)}`) or as it was recorded, and
`CombineNotChosen` (a `PresentationError`) when neither says one;
`repeats`: `newest` or `pooled`.
`batch_fields(session)` and `batch_chart(session, measures, keep=(), *, held=None,
bins=None)` are the same for one `RecordedSession`'s numbers batch by batch, along
the coordinate `BATCH`, nothing combined.
`analysis_values`, `analysis_quantities` and `combined_value` also take a
`RecordedAnalysis(session, session_file=None, trained=("", ""), checkpoint=0,
launch=None, experiment=None)` in place of the selection: one analysis whose
session is already known, one still running included.
`compared_values(a, b, quantity, ...)` a `ValuesCompared` (`a`, `b`,
`difference`, `summary`: a `Difference`; or `table`: a `ComparedTable`).
A `RecordedSession(session_id, session_dir, group=None, scalars=None,
store=None, host=None, read_file=None)` given with a `store` is read from
that event store (a session on another host), its files through `read_file`.
`Budget(points=2000, cells=250000, rows=1000)` bounds a presentation. `Curves`, `CurvesUpdate` and
`Across` go to JSON and back (`as_json`, `from_json`). What cannot be
presented raises `PresentationError`; launches that ran elsewhere without a
copy here, `NotFetched` (`missing`: `MissingLaunch`es). The operators the
presentations are computed with are in `naavik.presentation.field`: where
a field's entries are, and how they are restricted, pushed forward, merged,
gathered and lifted. What a summary is, and the arithmetic on recorded
values, is `naavik.summaries`'.

`naavik.summaries` is the summary of recorded values and the operators on
it. `PARTS` names what a summary keeps (`count`, `weight`, the moments
`reference` / `total` / `squares`, `nonfinite`, `missing_weight`, `low` and
`high` with their iterations, the `first_*` and `last_*` value by stamp).
`SummaryOperators` is the interface: `of_values(iteration, value, *,
attempt, position, wall_time, weight)` (a summary per value; a weight that
is not a positive finite number is missing: the value is left out of the
moments and counted), `of_runs(iteration, value, starts, ..., reference)`
(a summary per run of consecutive values), `merged(summaries, group,
groups)`, `taken`, `joined`, `about(summaries, reference)`, `parts` /
`of_parts` (a summary as plain arrays, to store or send), the readouts
`mean` and `sample_deviation` (NaN where undefined), `groups_of(columns,
entries)`, `check`, `size` and `reference_for(values)`; and, for the values
of one tensor whole, `finite_range`, `block_means(grid, block)`,
`histogram(values, bins, low, high)`, `pixel_levels(values, low, high)`,
`difference(a, b)` and `difference_size(apart)`. `summary_operators(name, **options)`
gives an implementation by name (`SUMMARY_OPERATORS`: `numpy`, and `torch`,
whose `device` option says where it computes: the cpu when not given, a
session's GPU to reduce what it computes where it is; everything is 64-bit,
so a device without 64-bit reals, `mps`, is refused). Values may be given as
arrays or as tensors. The caller says which implementation, and
`naavik.presentation` says it in one place
(`presentation.computing.OPERATORS`). The implementations keep the same laws
(one suite of tests holds each to a plain reading of the definition) and
agree with each other; a summary one made is another's through `parts` and
`of_parts`. Merging is associative and
commutative, so values may be summarised where they are made and merged
anywhere later with the same result.

`naavik.data_files` is how a recorded tensor, table or picture is laid out in a file,
both ways: a `DataFileFormat` (`name`, `kind`, `extension`) has
`accepts(value)`, `write(value, file)` (a `DataDescription`) and
`read(source)`, `source` being the file's path (read as it is used, where the
format can) or its content as bytes; a tensor reads as an array, a table as a
`Table(columns, rows)` of cells as written, a summary as its parts (an
array each, of the value's shape beside its samples), a picture as a
`Picture(width, height, png)`. `DATA_FILE_FORMATS`
holds `NpyFormat` (`npy`, tensors), `CsvFormat` (`csv`, tables),
`SummaryFormat` (`summary`, a value's summary over its samples, as `.npz`)
and `PngFormat` (`png`, pictures);
`data_file_format(name, kind)` gives the one a `session.data_saved` event
names (`name` None: the event was stored before formats were named, and the
format is its kind's). The event's class, `SessionDataSaved`, is there too,
so recording (`data_recorder`) and presenting share it without importing
each other.

`naavik.functions` holds the small functions `compute` finds by
name: `weighted_sum(*, weights=None, **terms)`; see
[`naavik.functions`](generic-steps.md#naavikfunctions).

## `Configurator`

| Member | Purpose |
|---|---|
| `Configurator()` | Parse command-line operation and options |
| `mode` | `new`, `resume`, or `extend` |
| `session_configs` | Deep copy of parsed YAML session definitions in the new operation |
| `checkpoint_path` | Checkpoint path in resume or extend operations |
| `extension_overrides` | Session-relative dotlist overrides in the extend operation |
| `topology_overrides` | `ddp.world_size` / `master_addr` / `master_port` overrides, separated out because they describe the launch rather than the session |
| `new_max_iters` | Deprecated positional iteration limit, when supplied |
| `heartbeat_timeout` | Seconds a worker may go without marking progress |
| `stop_sync_grace_period` | Busy-poll duration before a DDP stop vote still pending when it is read sleeps |
| `stop_sync_poll_interval` | Sleep duration between polls of a pending DDP stop vote |
| `process_timeout_on_join` | Graceful process-join timeout |
| `debug` | Whether the parent only joins workers without monitoring them |
| `get_component_config(session_index, key)` | Return a deep copy of one component mapping, or `{}` for a listed no-config component |
| `get_all_component_configs(session_index)` | Return all selected component configs, excluding special entries |

`mode` controls the launch workflow. It is separate from `session_type`, which
selects the concrete session implementation.

## `TrainingEngine`

| Member | Purpose |
|---|---|
| `TrainingEngine(configurator)` | Create a process manager from CLI configuration |
| `start_session()` | Start all worker ranks for the active session; requires engine context |
| `register_session(config, *, session_type="training", session_kwargs=None, config_sources=None)` | Construct a registered session type and its worker wrappers; `config_sources` (the files the config was built from) are written to the run directory as `config_sources.yaml` |
| `load_session(checkpoint_path, session_update_params=None)` | Load a checkpoint, optionally apply extension overrides, and prepare worker wrappers |
| `request_stop_all()` | Request cooperative shutdown of started workers |

Normal usage is:

```python
with TrainingEngine(Configurator()) as engine:
    engine.start_session()
```

The engine monitors workers while leaving the context.

## `Session`, `TrainingSession`, and `AnalysisSession`

| Member | Purpose |
|---|---|
| `Session` | Abstract base implementing the shared component and iteration lifecycle |
| `TrainingSession(config)` | Concrete training session with data_recorder/checkpointer defaults and extension support |
| `AnalysisSession(config)` | Concrete analysis session with trained-model/data_recorder defaults; configure the checkpoint under `trained_model.model_checkpoint_path` |
| `session_type` | Registered string identifying the concrete session workflow |
| `session_config` | Frozen `SessionConfig` containing seed, directory, and max iterations |
| `iteration` | Current completed/in-progress iteration counter |
| `device` | Active `torch.device` |
| `session_context` | Session-lifetime shared dictionary |
| `send_heartbeat(stage)` | Mark worker progress with a stage label; call periodically inside long-running components (no-op outside a spawned worker) |
| `role_bindings` | Copy of the session's session-wide role-to-implementation bindings |
| `resolve_component_name(name)` | Resolve an expected or actual component name to its registered name |
| `get_all_resources()` | Return configured resources |
| `get_all_hooks()` | Return configured hooks |
| `get_all_steps()` | Return configured steps |
| `activate_component(name, config)` | Activate a registered component and its dependencies; only before setup, and the way to add one that declares dependencies |
| `register_resource(resource)` | Add a registered resource instance built by hand; its declared dependencies are given to it on registration, from `setup` onwards |
| `register_hook(hook)` | Add a registered hook instance built by hand; its declared dependencies are given to it on registration, from `setup` onwards |
| `add_step(step)` | Add a registered step instance built by hand; its declared dependencies are given to it on registration, from `setup` onwards |
| `unregister_resource(name)` | Remove a resource from the session |
| `unregister_hook(name)` | Remove a hook from the session |
| `remove_step(name)` | Remove a step from the session |
| `get_state()` | Capture serializable session state |
| `set_state(state)` | Restore state into a session |
| `Session.from_state(state)` | Reconstruct and dispatch to the concrete session class recorded in state |
| `TrainingSession.update_max_iters(value)` | Replace a training session's maximum iteration count |

## Writing a component

| Member | Purpose |
|---|---|
| `Component.get_dependency(name)` | Return a declared dependency, resolved for this component's own wiring and recorded; valid at any point in the component's life |
| `Component.has_dependency(name)` | Whether `name` is a declared dependency of this component |
| `Component.linked_components` | The asked name -> instance name map of dependencies handed to this component |
| `Component.name` / `Component.id` | This instance's name (`data_manager#validation`) and its category-qualified id (`Resource.data_manager#validation`) |
| `Component.implementation_name` | The name this component's class was registered under, shared by every instance of it |
| `Component.instance_suffix` | The part after `#`, or `None` for the only instance of a component; use it to keep two instances' output apart |
| `Component.reads(cls, cfg)` / `writes(cls, cfg)` | Class methods a component defines when its keys depend on its settings, called by naavik with its parsed configuration: a mapping of name -> `iteration_context` key it reads / writes; the name is the callback parameter (or output) the key is passed as (or returned under). Default: the `@reads` / `@writes` declarations with name = key. One taking `dependency_cfgs` too is given its prerequisites' configurations, by the name asked ([Ordering by dataflow](../guide/02-wiring-components.md#ordering-by-dataflow)) |
| `Component.context_reads()` / `context_writes()` | Deprecated, overridden or called: define `reads(cls, cfg)` / `writes(cls, cfg)`, or declare fixed keys; `Session.describe_execution_graph()` says what each component reads and writes |
| `Component.config_schema` | Optional dataclass; the configuration mapping is parsed into `self.cfg`, before a constructor that takes no `config`. Declared with `@configuration_schema`; setting it in the class body is [deprecated](../concepts/component-model.md#deprecated-forms) |
| `parse_component_config(cls, config)` | Parse a mapping against a `config_schema` directly |
| `component_config_problems(cls, config)` | What a `config_schema` refuses in a mapping, as problem texts (none for a component without a schema) |
| `component_config_deprecations(cls, config)` | The keys a mapping writes that its `config_schema` marks [`Deprecated`](../concepts/component-model.md#deprecated-keys), each with what to do instead; never a problem |
| `naavik.components.catalog.component_catalog(session_type)` / `component_entry(name, session_type)` / `role_catalog(session_type)` / `event_catalog()` | The [component catalog](cli.md#naavik-components): registered components (each with its `kind`, the `group` a session may list it under, `naavik.session.components.component_group(cls)`, and the `source_file` defining its class, `None` when Python cannot tell), roles and event types with their JSON Schemas, read from the code on each call; each entry's `as_json()` / `from_json()` |
| `naavik.components.isolated_project.read_catalog(repository, session_type=, components_package=, timeout=60)` (earlier path: `isolated_catalog`) | The same catalog for a repository's code, read in a separate process so the project's code is never imported into yours: a `Catalog` (`components`, `roles`, `events`, `component(name)`), kept until the repository's code changes (git's view of it, and each file and folder the code imported, so a module added where git ignores it is read too); `CatalogError` when it cannot be read, `CatalogTimeout` when it took too long |
| `naavik.components.catalog.optional_component_catalog(session_type)` / `isolated_project.read_optional_catalog(repository, session_type=, timeout=60)` | The optional built-ins (`naavik.components.optional`), each an `OptionalComponentEntry`: `name`, `kind`, `group`, `summary`, `module`, `extra`, and either `entry` (its `ComponentEntry`; its package imports) or `unavailable` (why not, and what to install); the second reads it in a process of its own and keeps it |
| `naavik.components.isolated_project.plan_execution_graph(repository, config, *, session_type=None, timeout=60)`, `check_sessions(repository, sessions, *, timeout=60)` | The same separate process for other questions that need the repository's code: the planned `ExecutionGraph` of a config (`naavik.session.plan_execution_graph` there; `PlanError` for a config it refuses), each session's `check_session_config` problems (name -> problems; pass it as `plan_session_edit(check_sessions=lambda s: check_sessions(repo, s))`). `ProjectCodeError` / `ProjectCodeTimeout` (`CatalogError` / `CatalogTimeout` are the catalog's). `ExecutionGraph.as_json()` / `from_json()` carry the graph as data |
| `naavik.component_services.services_for(repository)`, `close_all()` | The components processes answering `isolated_project`'s questions in a Git repository: one per components package a question imports (a session's `session_config.components_package`), started on its first question and kept while what it imported is the same (`naavik.component_services.imported`); replaced when a repository file it imported, or a package folder holding one, changed (session YAML, logs and data replace nothing), after its package could not be imported, past a question's timeout, or when it ended (a question it was answering is asked once more, of a new one). Each is forked from the repository's base process (`python -m naavik.component_services --base`), which imports naavik once; `services_for(repository).start()` starts it ahead of the first question (the bridge does, at its start). The base learns the third-party libraries a components process reports it imported (in the background) and imports them, so later components processes start with them; never the repository's own modules, nor a library that fails to import there, registers anything (components, roles, session types, event types) or leaves a thread running (the base and its components processes are then replaced by clean ones, which never try it again); a new base learns again what its last one had. The base and its components processes are replaced when naavik's own source (when it is a Git checkout) or a learned library changed. A base that ends is replaced; where processes cannot fork (no `os.fork`, or macOS), or once a new base failed to fork, each components process is started by itself instead, answering the same. `services_for(repository).close()` ends a repository's, `close_all()` every one (also at exit). Outside a Git repository each question runs in a process of its own |
| `naavik.events.TextOutputStore(path).tail_cursor(length)` | A cursor from which a read gives about the last `length` bytes of a program's output, from a line's start (without a newline there, a character's); `None`, read from the start, when the output is no longer or not written yet |
| `naavik.bridge.api.openapi_document()` | The bridge API's OpenAPI description, without a running server (`python -m naavik.bridge.api openapi`); its version is the API's, not naavik's |
| `naavik.launcher.actions.hosts.list_hosts(selection, report)`, `host_usage(selection, report, *, receipts_dir=None)` | The hosts file's hosts (`HostEntry(name, transport, scheduler, problem)`); what the selected host is doing now for this user (`HostUsage`: its GPUs as `GpuUsage` with memory, `in_pool`, `held_by` (a job element, or its job alone for a lease that predates recording the element), the mission and experiment, `busy_outside`; `gpus` None for a scheduler that lists none, `gpu_problem` when they could not be read; the hosts file's `gpu_pool` and `gpu_limit`; and `jobs` as `JobUsage` with state, why it waits, and the mission, job node and experiment a receipt here records). A scheduler bundle's `usage(executor, settings)` gives what it sees (`ports.SchedulerUsage`) |
| `naavik.config_files.moves`: `plan_move(root, paths, campaign)`, `move_into_campaign(root, paths, campaign, *, may_write=None, history=None)`, `plan_rename(root, path, name)`, `rename_file(root, path, name, *, may_write=None, history)` | Files in no campaign moved into one: sessions to its `sessions/`, missions to its `missions/`, fragments to its `shared-components/` (their paths below `layout.sessions` / `layout.missions` kept). `MovePlan`: `moves` (`FileMove(source, destination)`), `rewritten` (file -> (old, new) names), `would_write`, `problems`, `movable`. Refused: a result breaking what a campaign's files may name, a file in a campaign or the repository's shared components, a file of another kind, an existing destination, a session that would load differently. Writes all or none, then removes the moved files; recorded in the version history with its moves (`Version.moved`) when `history` records, so launches made from a moved file follow it. `plan_rename` / `rename_file`: a session, mission or shared component file given a new name in its folder (its `.yaml`/`.yml` ending kept unless given), every file naming it rewritten; a mission file whose `name:` is its file's name gets the new one when that is a mission's name (`MovePlan.mission_names`: path -> (old, new)). Refused: no file name (a '/', a leading '.', blank), its own name, a name taken, another kind of file, a session that would load differently; and (`HistoryUnavailable`, nothing written) without a `history` that records. Recorded (mission files' history for a mission, else session configs'), so undo and redo take it back and again |
| `naavik.launcher.actions.listing.list_missions(*, receipts_dir, selection, report, ..., campaign=None, launched_file=None, observed=False)`; `naavik.config_files.campaigns.launch_campaign(receipt)` | The launches (`MissionList.views`, `BatchView`s newest first); `campaign=NAME`: only those launched from that campaign's files; `observed=True`: each as last observed, no host asked (`live=True` asks the hosts). `BatchView.campaign` / `launch_campaign(receipt, *, file=None)`: the campaign of the file a launch is listed under (its receipt's `manifest` and `repository`; earlier receipts too), None outside campaigns or when it cannot be known. `BatchView.launched_file`: the path it was launched from; `BatchView.file_now`: where that file is now, followed through the renames and moves the repository's version history recorded since the launch (`config_files.versions.file_now(root, path, *, since, moves=None)`, `versions.moves(root)`; `versions.FilesNow`, shared by one listing, reads each checkout's moves once), None when it is gone; `BatchView.listed_file`: `file_now`, or the path launched from when gone. `launched_file=` selects and `launched_files` groups by `listed_file` |
| `naavik.launcher.actions.listing.launched_files(*, receipts_dir, repository=None)`; `naavik.launcher.services.mission_file_versions.content_version(repository_root, data)` | Every file launches were made from (`LaunchedFileSummary`: `path`, `launch_count`, `newest` `BatchView`), the one launched from last first; launches whose receipt records no file are left out; `repository`: only the launches made from that repository (`BatchView.repository`). A session file launched by itself is named by its path. `content_version`: the version a launch of a file with content `data` would record (None when the repository cannot be read) |
| `naavik.launcher.services.launch_states`: `launch_state_store(receipt_path)`, `last_observation(receipt_path)`, `record_observation(receipt_path, receipt, *, rows, ...)`, `is_final(observation, receipt)`, `rows_are_final(rows)`, `now_final(receipt_path, receipt, rows)`, `receipt_jobs(receipt)`, `CONFIRM_EVERY`, `SETTLE_AFTER`, `SETTLE_WITHIN`; `naavik.launcher.services.batches`: `observe_host(target, scheduler, views, connect)`, `hosts_to_ask(views, fallback=None)`, `fill_last_observations(views)` | A launch's **observed state**: what asking its host found, kept in `launch-states.jsonl` in its folder of mission files (`launch.state_observed`: rows and the jobs asked about; `launch.state_not_observed`: the problem; `launch.state_confirmed`: the same found again, at most every `CONFIRM_EVERY` seconds), written only when it changed. `last_observation`: an `Observation` (`rows`, `observed_at`, `jobs`, `problem`, `unreachable`, `settled`) from the store's summary, no replay. `settled`: False while a run that was in the queue is said to have ended without a record and its host has not said so again `SETTLE_AFTER` seconds later (left as it is after `SETTLE_WITHIN`). `is_final`: rows of the receipt's current jobs, none still queued or running, settled; `now_final`: the same of what the host just said. `observe_host`: one host asked about its launches (False: it could not be read); `hosts_to_ask`: the launches to ask about, by host, final ones shown as last observed; `add_live_state` asks them all at once; `fill_last_observations`: each view as last observed (`BatchView.observed_at`, `state_is_final`) |
| `naavik.launcher.services.launch_state_observer.LaunchStateObserver(launches, connect, fallback=None, *, clock=time.monotonic)`; `naavik.launcher.actions.listing.launch_state_observer(*, receipts_dir, selection, report)` | Asks every host at once about its launches that are not final, each on its own turn (`EVERY` seconds; one that cannot be read after `BACKOFF` seconds, longer each time), while its stream (`store`) is read, stopping `IDLE_AFTER` seconds after the last read. What each said is kept (`launch_states`); the stream says which host was asked about which launches (`launch.states_observed`: `host`, `missions`, `problem`) and a round that failed (`launch.observing_failed`). `observe_due()` makes one round; `stream_start()` is where a reader starting now begins; `close()`. `launch_state_observer` makes one over this machine's receipts with its hosts (the bridge's `GET /api/v1/launch-states/events`) |
| `naavik.launcher.actions.listing.repository_path(path)`, `file_in_repository(path)`, `launched_mission_file(launch, *, receipts_dir)`, `mission_file_difference(launch, *, compared_with, receipts_dir)`; `naavik.launcher.services.mission_file_versions` | `launched_file=PATH` (from the repository's root; `repository_path` turns a path as given into one, `file_in_repository` into its repository's root and the path from it): only the launches made from that file (`list_missions(..., repository=)`: of that repository). `BatchView.mission_file_version`: the version of that file a launch ran, the ID Git gives its content at its commit (the receipt's `mission_file_version`; looked up for earlier receipts; None when it cannot be known). `launched_mission_file`: a `MissionFileContent` (`launch`, `path`, `commit`, `version`, `text`, `problem`; for a generated mission file, `generated_from`, the session file, whose text `text` is, and `generated_mission_file`, the text the launch generated, None for a launch from before it was kept); `mission_file_difference`: a `FileDifference` (`left`, `right`, `same`, `difference`) with another launch's file, or (`compared_with=None`) the file as it is now (`launch` None) |
| `naavik.launcher.actions.listing.mission_events(mission, *, receipts_dir)` | The launch's own events (launch, resume, cancel), kept beside its receipt, as an event store (read it with `naavik.events.EventReader`); `NotFound` without a receipt |
| `naavik.launcher.actions.missions.launch_mission(profile, mission, *, report, review=None)` | Stage and submit a compiled mission: its summary (experiments, jobs, uploads) is reported, then `review(plan, summary)` decides (None: `services.submit.within_upload_limit`, submit unless the uploads are over the host's limit); `launch_session(plan, ...)` launches a prepared session the same way |
| `naavik.launcher.actions.missions.prepare_session_launch(session_file, selection, ...)`, `prepare_mission_launch(mission_file, selection, *, facts_for, report, jobs=(), recipes=(), fresh_env=False, fetch_here=True)`, `launch_prepared(plan, *, report, review=None)` | What launching would do, compiled with every check, nothing staged: a session file as a mission of one experiment, or a committed mission file as `naavik launch` compiles it (a `LaunchPlan`: `mission`, `profile`, `mission_file` (None for a session file), `would_do`); then `launch_prepared` compiles it again (`PlanChanged`, nothing staged, when it would now do something else) and launches it. Earlier names: `SessionLaunchPlan`, `launch_session` |
| `naavik.launcher.actions.missions.analysis_draft(session_file, mission, picks)` | A mission file's mapping analysing the checkpoints `picks` (source experiment -> iterations) of `mission` with the analysis session file: `mission_draft`'s job asking for the GPUs the session needs (`topology.gpus_needed`; the project's defaults for one on the CPU, as for `analysis_by_rule_draft` and `analysis_after_draft`), one recipe per distinct set of iterations (`at-1000-2000`; more than three: `at-19-from-2000-to-38000`, `-2` after a name already taken), each `from_mission: {id, experiments, checkpoint: [iterations]}`; `HpcError` when nothing is picked, the id is not a mission id or an iteration is not a whole number |
| `naavik.launcher.actions.missions.preview_mission(mission, path, *, repository_root, selection, facts_for, report, jobs=(), recipes=())` | A mission file's mapping compiled as if saved at `path`, before it is saved or committed: `MissionPreview(experiments, problems)`, the plan's `Task`s and every problem located; `launch_only` ones (not committed as it is, uncommitted changes) leave the experiments listed, any other leaves none |
| `naavik.launcher.actions.missions.mission_draft(session_file, *, gpus=None)` | A mission file's mapping that runs the session file as it is, for a person to grow into a sweep (`gpus`: the GPUs its job asks for, beside the project's defaults) |
| `naavik.launcher.actions.missions.mission_files(repository_root)`, `save_mission_file(repository_root, path, mission, *, expected_sha256)`, `mission_file_view(repository_root, file, *, graph=None)`, `generated_mission_files(repository_root, *, receipts_dir, graph=None)`, `generated_mission_text(mission)` | The repository's mission files (top lists `jobs`); `mission_file_view`: a `MissionFileView` (`path`, `sha256`, `text`, `mission`, `version`, `generated_from`): a regular mission file as written, or for a session file the mission file a launch of it by itself with no choices generates (`generated_from` its path, `version` its version), `NotFound` saying what a file of neither kind is; `generated_mission_files`: the session files launched by themselves from this repository; `generated_mission_text`: a generated mission as the YAML a launch receipt keeps (`generated_mission_file`); a mapping written as one, the file's comments and unchanged text kept, an existing one only when it is a mission file whose hash is `expected_sha256` (`PlanError`, a conflict, otherwise); never committed |
| `naavik.config_files.address.address_of(session, path)` | The address a mission file's `overrides` / `vary` writes for a place of `session` (keys and list positions from its top): `Address(component, path)` inside a component listed in a group, else the top-level path, a list item by a plain key unique among its items (`name` first); None when the place is not there or no key names an item |
| `naavik.launcher.config.selection_rules.vary_combinations(vary, selection_rules=None, *, most)` | The combinations of a recipe's `vary` and which run by its `selection_rules` (both as the mission file holds them): `VaryCombinations(settings, total, running, combinations, problems)`, the first `most` listed, each a `Combination(values, runs, rules)`; `combinations(rows, rules)` is the one function that decides, for a launch too. `naavik.launcher.actions.missions.recipe_experiments(mission)`: how many experiments each recipe of a mission file's mapping makes, by job |
| `naavik.config_files.writing.write_mapping(path, new, *, expected_sha256, check=None, numbers_as=None)` | A mapping written as a YAML file, by its differences from what the file holds: comments, order and the text of what is unchanged kept, a string `read_yaml` would read as something else quoted; an existing file only with `expected_sha256`, its hash as read (`PlanError`, a conflict); `check(data)` may refuse the bytes first; `numbers_as(mapping)` says which numbers are to be written as another kind (`1.0`, `1`). Returns the content's sha256 |
| `naavik.launcher.actions.experiments.fetch_destination(here)` | Where the project holding `here` keeps the launches it fetches, each in `<launch id>/` (`naavik fetch` run in `here`, the bridge's fetches, and every reader of a fetched copy): the directory its project file names (`fetched_directory`; `naavik.config_files.new_files.project_fetched_directory(root)`, None when it names none), else a folder of the project's own in naavik's data directory, or `hpc-results` in `here` or at the repository's root, where they went before, while that folder is there and the project's own is not (used where it is, with one `FutureWarning`; nothing is moved: `naavik.paths.current_or_earlier(current, earlier, *, using, ignored)`, the rule `app_dir` follows too) |
| `naavik.launcher.actions.experiments.mission_failures(mission, *, receipts_dir, selection, report)`, `error_signature(error)` | A launch's failed experiments grouped by how they failed, from `mission_status` (no log read): `MissionFailures(mission, groups, problem)`, the largest group first, each `FailureGroup(signature, experiments)` of `FailedExperiment(experiment, attempt, state, detail, error)`; the signature is the last line of the recorded error with paths, hex ids and numbers masked, or, without one, the state |
| `naavik.launcher.actions.experiments.mission_gpu_hours(mission, *, receipts_dir, registry=None, selection=None, report=None)` | A launch's GPU time from its recorded runs, on its host and in this machine's registry: `MissionGpuHours(mission, gpu_hours, runs, experiments_with_runs, experiment_count, registry)`, each run a `RunGpuHours(run_id, experiment, attempt, gpus, state, gpu_hours, open_ended)`. HpcError for a malformed id or a registry turned off. |
| `naavik.launcher.actions.experiments.mission_disk_use(mission, *, receipts_dir, selection, report)` | A launch's disk use on its host, one read-only `du -sk`: `MissionDiskUse(mission, host, batch_dir, kib, experiments, problem)`, each an `ExperimentDiskUse(experiment, kib)`, the largest first; `problem` when its directory is not there. |
| `naavik.launcher.actions.experiments.prepare_resume(mission, *, receipts_dir, selection, report, changes, experiments=None, include_failed=False, checkpoints=(), restart=False, extension=(), checked=None)`, `resume_experiments(plan, *, report, cancellation=None)` | `naavik resume`, and with `extension` (PATH=VALUE overrides) `naavik extend`: the attempt that would continue the mission's experiments (`would_do`; `notes`: its other experiments still running; `checked`: the preflight facts an earlier prepare went by), submitted by `resume_experiments`, which records it (`kind: resume` or `extend`, its `overrides`). |
| `naavik.launcher.actions.annotations`: `target_of(mission=, experiment=, run=)`, `annotate(target, kind, value=None, *, present=True)`, `annotated(*, starred=False, tag=None)` | Stars, tags and a note (`KINDS`) on a launch, an experiment or a run, kept on this machine as an event store (`AnnotationChanged{target, kind, value, present}`, the latest per target, kind and value wins; one note per target), each write holding its file lock, so the CLI and the bridge both write; `annotated` lists each target's `Annotations(target, starred, tags, note, changed)`; `HpcError` for a malformed target or value |
| `naavik.comparison`: `effective_config(experiment, *, receipts_dir=None)`, `effective_configs(experiments, *, receipts_dir=None)`, `parts_of(experiment)`; `EffectiveConfig(experiment, launch, name, session, origins, mission_file, session_file, commit, problems)` (`origin_of(place)`), `Origin(kind, file, at)`, `ORIGIN_KINDS` (`session`, `include`, `override`, `vary`, `checkpoint`, `launch`), `ComparisonError` | What an experiment (its graph id) ran: its session as its launch's receipt recorded it, and each leaf's origin, worked out by attribution from the mission file and session file at the launch's commit (the last of `vary`, `from_mission`'s `into`, `overrides` to write the place; else the file setting it while the value is the file's; else `launch`). `origin_of` also answers for a list or mapping whose values share one origin. A launch made before receipts recorded sessions: `session` None and a problem; files that cannot be read: no origins and a problem. `NotFound` for no receipt or no such experiment ([Comparing experiments](../concepts/comparing.md)) |
| `naavik.comparison`: `same_configuration(comparison, *, apart=SEEDS)`, `experiments_of(targets, *, root=None, receipts_dir=None)`, `naavik.comparison.commands.compared(targets, *, root=None, receipts_dir=None, defaults="catalog")`, `config_comparison(configs, *, defaults="catalog")`, `CatalogDefaults(*, timeout=60)`, `schema_defaults(schema)`, `IGNORED`; `ConfigComparison(experiments, components, varying, shared, defaults_filled, problems)`, `Component(name, implementation, present)`, `Fact(component, path, values)` (`address`, `varying`), `Value(value, present, default, origin)` | Experiments' configs compared by what they mean: components matched by instance name whatever the layout (`parse_session_config(...).comparable()`), each component's settings compared among the experiments that have it, a setting left out filled in with its default (`session_config`'s from `describe_session_config`; a component's from its repository's catalog as the code is now, `CatalogDefaults`, or any `defaults(config, implementation)`; None: none), numbers as numbers and `true` never `1`, lists whole, `IGNORED` places left out; each fact's values with their origins (`default` for one filled in). An experiment whose session is not known is left out and said in `problems`, as is a catalog that cannot be read. `same_configuration`: the compared experiments grouped by every fact but `apart` (the seed), a value filled in when launched from a placeholder compared as written (`Origin.as_written`). `experiments_of`: what TARGETs name (an experiment, `launch:<ID>` or the ID, `tag:<name>` in the checkout at `root`), each once; `ComparisonError` for one naming nothing |
| `naavik.tags`: `tags(root)`, `here(root, *, graph=None)`, `tags_by_node(root, *, graph=None)`, `create(root, name, *, colour=None, description="", origin)`, `add(root, name, nodes, *, graph=None, origin)`, `remove(root, name, nodes, *, origin)`, `edit(root, name, *, rename_to=None, colour=None, description=None, origin)`, `delete(root, name, *, origin)`, `undo_state(root)`, `undo(root)`, `redo(root)`, `import_annotation_tags(root, *, graph=None, annotations_dir=None, origin)`, `members(root, name, *, of=None, within=True, graph=None)`, `under(graph, node)`; `Tag(name, colour, description, members)`, `Member(node, added)`, `TagHere(name, colour, description, members, gone)`, `Selected(node, direct)`, `UndoState(undo, redo)`, `Imported(added, runs, not_here)`, `TAG_COLOURS`, `NAMESPACES`, `TagError`, `NoSuchTag` | A checkout's [tags](../concepts/tags.md), on what its file-and-launch graph has (`file:<path>`, `launch:<ID>`, `experiment:<launch ID>/<name>`), kept on this machine in a version tree of kind `tags` (one per checkout), every change one version that `undo` / `redo` step through (`NothingToUndoOrRedo` when there is none). `here` reads the graph (or takes it) and says what each tag is on now (a file followed through the moves recorded since it was tagged) and what is `gone`; `members` adds what hangs under those (`under`: against the graph's edges, never from one launch to another), `of` one namespace. `add` refuses a node not in the graph; `TagError` for a name, colour or node not well formed, `NoSuchTag` for no tag by that name |
| `naavik.launcher.actions.experiments.mission_checkpoints(mission, *, receipts_dir, selection, report, experiments=(), fetched=None)` | Every complete checkpoint of a launch's experiments (`experiments`: globs; none: all), read-only where it ran, or from its copy in the folder `fetched`: `MissionCheckpoints(mission, where, experiments)`, each `ExperimentCheckpoints(experiment, variant, checkpoints)` with `FoundCheckpoint(path, iteration, total_iterations, created_at)` by iteration, from the manifests (no tensor read); `naavik checkpoints` prints it |
| `naavik.launcher.actions.experiments.experiment_detail(mission, experiment, ...)` | One experiment of a launch, read on its host: its state (`row`: values, overrides, attempt), `record`, session `config` (parsed) and `config_text` (its `tasks/<name>/config.yaml` exactly as on the host), `attempts` and `checkpoints` |
| `naavik.runs.compare.run_differences(a, b, root, ignored=())` | What differs between two recorded runs, as data: `code`, `config`, `environment` and `ranks` (each a `Change(key, left, right, in_left, in_right)`) and the keys `not_compared`; `naavik runs diff` prints it |
| `naavik.config_files.graph.read_config_file_graph(root, kinds, *, reader=None)`; `naavik.launcher.config.config_file_kinds.REPOSITORY_KINDS` | The repository's config files as one graph (`ConfigFileGraph`): every working-tree `.yaml`/`.yml` file and every file one names, each a `ConfigFile(path, kind, problem, session_type, modified, runs_session_types, declared_name)` (`runs_session_types`: a mission's, the session types of the session files it runs, sorted; None for a mission running none or one that does not load as a session, and for the other kinds; `declared_name`: the name the file gives itself, a mission's `name`, whatever its file is named; None for the other kinds and a file giving none: each kind says it, `ConfigFileKind.declared_name(path, top)`) of kind `session`, `fragment`, `mission`, `project`, `requirements`, `other` or `missing`; the `Reference(source, target, relation, at, components)`s between them (`includes`, `runs`, `uses_project`, `installs`; `at` = where the source writes the path, an `includes` item's `file` key for one taking some components; `components` = the names it takes, None for a whole file); `problems` as data (two kinds, a cycle of includes, a path leaving the repository, a named file not there, a mission running a non-session). Queries: `file`, `of_kind`, `uses`, `used_by`, `affected_by(path, component=None)` (every file a change of one changes; `component`: a change of that component only, not passed on by an item taking other components). `as_graph()`: the same as a `naavik.graphs.Graph` (a node per file: its path, kind and `ConfigFile`; an edge per reference: its relation's name and `Reference`; each relation joins files of any kind, a wrong one being a problem), on which every query is asked. A file's kind: its own content (`session_config`; a kind in `kinds`), else what names it (an included file is a fragment), else a file naming includes that nothing includes is a session. `edits.session_files(root)` (`SessionFile(path, problem, session_type)`) and `actions.missions.mission_files(root)` are its sessions and missions. `graph.ConfigFileGraphCache(root, kinds, *, reader=None).graph()`: the same graph, kept and read again only once a config file was added, removed or changed (`naavik.file_stamps`); callers asking at once share one read |
| `naavik.launcher.services.launch_graph`: `launch_graph(views)`, `read_launch_graph(receipts_dir=None)`, `launch_id(view)`; `LAUNCH`, `MISSING_LAUNCH`, `RUNS_AFTER`, `ANALYSES`. `naavik.launcher.actions.file_and_launch_graph`: `file_and_launch_graph(root, files, views)`, `read_file_and_launch_graph(root, *, files=None, receipts_dir=None)`, `with_experiments(graph)`, `launch_experiments(launch, view)`, `dependents(graph, node)`, `file_node(path)`, `launch_node(launch)`, `experiment_node(launch, experiment)` | The launch graph: a node per receipt here (`views` as `load_receipts` gives them; its id the receipt's file name without `.json`, which is the launch's ID; its `BatchView`), an edge to each launch it `runs_after` (the jobs it waited for on it) and `analyses`; a launch named so whose receipt is not here a `missing_launch` node. `actions.missions.mission_chain` reads the missions run after a launch from it. The file-and-launch graph: the config file graph (`file:<path>`) and the launch graph (`launch:<ID>`) joined, each of the repository's launches `launched_from` the file it is listed under now (`BatchView.listed_file`; a file gone a `missing` node, a file that is no config file an `other` one); another repository's launch only when one of this repository's runs after or analyses it. `with_experiments`: a graph to show, with each launch's experiments (`LaunchExperiment(launch, campaign, name, values, state)`, as last observed or as its receipt names them) each `experiment_of` it; deletion asks the graph without them. `dependents`: everything depending on a file or launch (what includes or runs it, the launches made from those, the launches following those), nearest first. `read_launch_graph` / `read_file_and_launch_graph`: from the receipts here, each launch as last observed (no host is asked) |
| `naavik.config_files.edits`: `start_edit(base_file, overrides=)`, `resolve(edit)` / `resolve_or_refuse(edit)`, `start_resolved_edit(base_file)` (both from one load), `overrides_between(base, edited, item_key=)`, `overrides_from_text(edit, text)`, `OverrideText(path, component=, scalar=, value_yaml=, remove=)` / `override_entries(overrides)`, `session_components(session)`, `save_session_file(edit, target, expected_sha256=)`, `scalar_text` / `scalar_value` / `scalar_texts` | A session config edited as a base file plus a recipe's overrides: the session it makes, each value's origin (the file setting it, an override, or the framework), the base's scalars as written (text and tag), problems (`conflict` when a file the edit started from changed); the fewest overrides between two sessions ([addresses](mission-files.md#addresses)); and the edit written as a new session file with the base's comments, text and includes kept (refused, writing nothing, on a conflict, an existing file whose hash was not given, or a removal of what an include sets). An editor's side: an override as it writes it (a dotted session path, through a component group too; a scalar as its text and tag, YAML text, or a removal), read into the edit's entry, `UnreadableEdit` (its `problems` located where the value goes) when it does not read; the overrides that a whole session written as YAML text makes from the base; the components a session lists (`SessionComponent`: instance, registered component, the keys to its entry; also `ResolvedEdit.components`); `resolve_or_refuse` raises `PlanError` with every problem unless the edit applies |
| `naavik.config_files.session_edit`: `start_session_edit(session_file, changes=)`, `plan_session_edit(edit, *, root, kinds=None, check=True)`, `save_session_edit(edit, *, root)`; `SessionChange(override, scope)`, `THIS_SESSION` / `SHARED`; `ShareComponent(entry, level, fragment=None)` (`SHARED_IN_CAMPAIGN` / `SHARED_IN_REPOSITORY`), `IncludeShared(file, components=None)`, `StopTakingComponent(entry)`, `DropSessionChanges(entry)` | Edit a session's values without its files. Each change is an `edits` override and a scope: `this_session` (default) writes the session's own file; `shared` writes the shared file its component comes from, reaching every session including it. The plan (`SessionEditPlan`) gives each change's file and `shared_with` (other sessions and missions), `would_write` (file -> new text), `problems`, and `checks` (each affected session's check problems with the plan applied); `saveable`. Refused: a change of a shared component for this session only, unless the edit copies it too (`StopTakingComponent`), a shared change of a value several files set or this session's file sets on top of the shared one, files changed since the edit started. Saving writes every file or none (`writing.replace_files`; `may_write(file)` is asked of each first) and returns the files written. `check_sessions` (default `check_in_this_process`) checks the affected sessions. `ShareComponent` moves a component's entry from the session's own file into a new fragment in its campaign's or the repository's `shared-components/` (default `<entry>.yaml`), included by the session. No value changes. Refused: an entry set in part by an included file, an existing fragment, a campaign level outside campaigns, sharing an entry and changing it in one edit. `IncludeShared` adds a shared component file of the session's campaign's or the repository's `shared-components/` to its `includes`, all of it or only `components` (a `{file, components}` item) (refused: elsewhere, missing, included whole already, a component it does not list, or setting a component the session sets). `StopTakingComponent` writes a component the session takes from its included files into its own file, each item giving it taking the file's other components only (refused: set by the session's file alone, or a whole file giving more than components). `DropSessionChanges` takes what the session's own file sets of a shared component out of it. Each has `to_mapping` / `from_mapping` (`kind`) |
| `naavik.config_files.versions`: `History(origin, summary="", record=True)` (filled with `version`, `problem`), `recording(root, kind, files, history, *, summary="", about=None, moved=(), also_about=())`, `history(root, kind, *, file=None, limit=100, before=None)`, `difference(root, kind, version, *, to=None, file=None)`, `content(root, kind, version, file)`, `undo_state(root, kind, file)`, `undo(root, kind, file, *, may_write=None)`, `redo(...)`, `restore(root, kind, version, *, files=None, may_write=None, summary=None, also_about=())`, `tidy(root)`; `SESSION_CONFIGS` / `MISSION_FILES`; `HistoryUnavailable`, `NothingToUndoOrRedo`, `ChangedSince`; `naavik.launcher.actions.missions.mission_file_history(root, path, *, limit=100, before=None, receipts_dir=None)` | The checkout's config histories ([Config history](../concepts/config-history.md)). A save given a `History` records the files as found (`outside change`, or `first recorded`), writes, then records what it wrote; history unavailable before writing: nothing written (`HistoryUnavailable`). `difference`: how `to` (None: the files now) differs from `version`, for `file` or the files either wrote. Undo/redo follow the versions about a file, write every file back or none, refuse a file changed since (`ChangedSince`, a conflict) and stop at an outside change; each is recorded (`undoes`/`redoes`/`restores`), an undo with the version's moves reversed, a redo with the same moves. `also_about`: names a version is about that are no files (a deletion's `deletion:<id>`). `mission_file_history`: a mission file's versions, each with the launches that ran it (`launches`) |
| `naavik.launcher.actions.deletion`: `plan_deletion(root, targets, *, receipts_dir=None)`, `delete(root, targets, *, receipts_dir=None, may_write=None, holder="cli", annotations_dir=None)`, `deletions(root, *, receipts_dir=None)`, `deletion_named(root, id)`, `deleted_file_text(root, id, path)`, `plan_restore(root, id)`, `restore(root, id, *, receipts_dir=None, may_write=None, annotations_dir=None)`, `bring_back_as_launched(root, launch, *, receipts_dir=None, history=None, may_write=None)`, `record_file_now(root, launched, now, *, history)`; `DeletionTargets(files, launches, campaigns)`, `DeletionPlan(files, launches, blocked_by, kept, warnings, problems)` (`deletable`), `Blocker(kind, name, reason, of)`, `KeptResults(launch, host)`, `Deletion(id, time, summary, files, launches, restored)` (`gone`), `DeletedFile(path, history, version, back)`, `DeletedLaunch(launch, back)`, `RestorePlan` (`restorable`). `naavik.config_files.deletion`: `delete_files`, `restore_files`, `new_deletion_id`, `deletion_name`, `deletion_of`, `DELETIONS`. `naavik.launcher.services.launch_records`: `LAUNCH_RECORDS`, `records_of`, `record_and_remove`, `restore_records`, `launches_in`, `records_tree` | Deleting, kept in the version history (no trash): session, mission and shared component files, launches, or a whole campaign, as one deletion (`deletion:<id>`, every version it records is about it and `deletions`). A file goes with the launches made from it (where it is now). What is not deleted and depends on what would be blocks it (`Blocker.reason`: the relation by which it names it, `includes`, `runs`, `runs_after`, `analyses`, ..., or `running`), read from the file-and-launch graph and the launches' last observations (no host is asked); a launch not seen to end is a warning. Files: recorded as found, then removed (every one or none) and empty folders cleared, in the session configs or mission files history. Launch records (receipt, `missions/<id>/`, annotations): recorded in the `launch-records` history of the checkout under each launch's lock, then removed, the receipt first. Results on hosts, fetched copies and checkpoint copies are never touched. Restore: everything back as it was before the deletion (files, then launch records, annotations set again), refused for a path a file is at again or a launch here again; a restored file's history can undo it. `bring_back_as_launched`: a gone file written back as a launch ran it (from Git at its commit); `record_file_now`: a file renamed outside naavik followed (a version recording only that move) |
| `naavik.graphs`: `Graph(schema, nodes, edges)` (`node(id)`, `id in graph`, `of_kind(kind)`, `out_edges(id, relations=None)`, `in_edges(id, relations=None)`), `Node(id, kind, data)`, `Edge(source, target, relation, data)`, `Relation(name, sources, targets)`, `Schema(node_kinds, relations)`, `GraphError`; `reachable(graph, start, *, direction, follow=None)`, `steps(graph, id, direction)`, `subgraph(graph, keep)`, `neighbourhood(graph, around, depth, direction=Direction.BOTH)`, `cycles(graph, relations)`, `topological_order(graph, relations)`, `Direction.OUT / IN / BOTH`; `joined(graphs, *, relations=(), edges=())`, `joined_id(namespace, id)`, `joined_id_parts(id)`; `to_dot(graph, look)`, `to_mermaid(graph, look)`, `TextLook(title, kinds={}, label, clusters, cluster_label, edge_label, edge_line)`, `KindLook(dot, mermaid)`, `LINES` | A graph of any domain, knowing none: checked against its schema when it is made (an undeclared kind or relation, a repeated id, an edge naming no node or joining kinds its relation does not join is a `GraphError`: a mistake in the code building it, never in what it describes). The questions are pure functions. `joined` makes one graph of several, each under a namespace (`file:<path>`, `launch:<ID>` as `joined_id` gives), with the edges between them; two graphs declaring one kind or relation are refused. `to_dot` / `to_mermaid` write any graph as Graphviz DOT or a Mermaid flowchart, as its `TextLook` says (each node's label and nested clusters, each kind's look, each edge's label and line: `solid`, `dashed` or `dotted`; a look naming a kind the graph lacks, or another line, is refused); the model diagram is written by them |
| `naavik.version_tree`: `VersionTree.of(kind, subject, *, store_type=GitVersionStore)`, `writing()`, `record(contents, *, origin, summary, about=None, undoes=None, redoes=None, restores=None, moved=())`, `record_found(contents)`, `moves(*, since=None)`, `versions(paths=None, limit=100, before=None)`, `version(id)`, `content(id, path)`, `difference(before, after, paths)`, `difference_to(id, contents)`, `about(names)`, `steps(about)`, `tidy()`; `Version` (`moved`: its `Move(from_path, to_path)`s), `FileChange`, `Steps`; `OUTSIDE_CHANGE`, `FIRST_RECORDED`; `VersionTreeUnavailable`, `UnknownVersion` | Named contents (path -> bytes, None: removed) recorded as versions in naavik's own store, one per kind and subject (`$XDG_STATE_HOME/naavik/version-trees/`), knowing nothing of configs; Git used as a tool in that store only. One writer at a time (`writing()`, a lock across processes). `steps(about)`: undo, redo and the barrier (an outside change) of the versions about those names. `moved`: the paths a version moved (a version may record only moves); `moves(since=)`: every one with its version, oldest first (versions recorded before moves were read as none; a move a store cannot read is refused naming its version, never skipped). Every rule is `VersionTree`'s, written once on a `VersionStore`: an abstract base class (`of(kind, subject)`, `writing()`, `add(changes, facts)` with `VersionFacts(origin, summary, about, undoes, redoes, restores)`, `version(id)`, `log(*, limit, start, paths, about)`, `contents(id, paths)`, `changed_paths(before, after, paths)`, `tidy()`) that only keeps versions; `GitVersionStore` is naavik's. A store passes the conformance suite in `src/tests/version_tree/` (a second, in-memory store runs it too) |
| `naavik.config_files.new_files`: `project_layout(root)`, `new_campaign(root, name, description="")`, `project_python_paths(root)`, `components_package_for(root, written)`, `new_session_file(root, name, session_config, *, session_type=None, campaign=None, check_package=None)`, `plan_new_session(...)` (same arguments, no `may_write`), `new_mission_file(root, name, mission, *, campaign=None)`; `naavik.session.registry.registered_session_types()` | The project file's `layout` (`launcher.config.schema.Layout`); a new campaign `<layout.campaigns>/<name>/campaign.yaml`; a new session file `<campaign>/sessions/<name>.yaml` (`session_type` unless training) or mission file `<campaign>/missions/<name>.yaml` (lists `jobs`, runs only its campaign's sessions), in the default campaign `scratch` (made on first use) when none is named; the folders a launch puts on `PYTHONPATH` (`code.python_paths`, absolute; the bridge's processes read the project's code with them); refused for a name leaving the folder, a campaign that does not exist, an unregistered type, a `session_config` the session refuses (`naavik.session.config.session_config_problems`: each problem with its fields), an existing file, a components package `check_package(session_type, package)` says cannot be imported (`PlanError`, each problem located at its field, nothing written); `plan_new_session` says the same without writing (`NewSessionPlan`: `path`, `field_problems`, `problems`, `saveable`, and the `session_config` it would write); a components package written as a folder or `.py` path (with a `/`, or ending `.py`) is written as its dotted name under the first `code.python_paths` entry holding it, else the repository root (`components_package_for`; `ValueError` for one that does not exist, lies outside, is a folder without `__init__.py`, or is no dotted name of identifiers); `may_write` asked for every file before any is written; returns the file and its hash |
| `naavik.components.json_schema.Minimum` / `ExclusiveMinimum` / `Maximum` / `ChoosesCode` / `ChoosesCheckpoint` / `ItemKey` / `Description` | `Annotated` markers for a `config_schema` field: a bound the parser enforces and the schema states, a string naming code (`x-naavik-code`), a string holding a checkpoint (`x-naavik-checkpoint`: a path or a checkpoint reference; the editors offer a checkpoint picker), or what the field means (`description`, shown by the editor; never refuses a value) |
| `naavik.session.checkpoint_references`: `CheckpointReference(launch, experiment, iteration)`, `parse_reference(text)`, `is_reference(text)`, `references_in(value)`, `unresolved_problem(text, where)`; `naavik.session.imports.import_entry_schema(listing=False)` (`listing`: of an entry under `import_components.from`) | A checkpoint field's reference to a launch's checkpoint, `launch:<launch id>/<experiment>@<iteration or latest>` (`iteration` None: latest); `parse_reference` raises `ValueError` saying how to write one; `references_in`: each `(path, text)` in a config. A launch's compile resolves them ([Starting from another launch's checkpoint](../guide/08-missions.md#starting-from-another-launchs-checkpoint-a-checkpoint-reference)); a component given one directly refuses it (`unresolved_problem`). `import_entry_schema`: the JSON Schema of one `import_components` entry, its `checkpoint` marked |
| `ExtendableComponent.apply_extension_config(config, changed_paths)` | Opt into configuration changes during `--extend-session` |
| `Stateful.get_state()` / `set_state(state)` | Capture and restore a component's own state |
| `GradientProcessor.process(session, named_parameters)` | Base class (`naavik.components.builtin`) for a step that edits gradients between `backward` and `optimizer_step`; see [custom gradient stages](optimization.md#custom-gradient-stages) |
| `Checkpointer.save_checkpoint(session, path)` | Write `session` as a checkpoint directory of plain data |
| `Checkpointer.load_checkpoint(path, map_location="cpu", restore_rng=True, *, on_mismatch="raise")` | Load a checkpointed session; `on_mismatch` (`"raise"`, `"reinit"` or instance names) decides what happens to a component whose saved state this version cannot take |
| `Checkpointer.load_component(path, name, *, with_dependencies=True, map_location="cpu", session_type=None, device=None)` | Rebuild one resource and the instances it was wired to, resolved through the checkpoint's own bindings, without adopting its RNG; `device` moves every rebuilt module there |
| `Checkpointer.load_component_state(path, name, *, map_location="cpu")` | Return one component's saved state without building anything |
| `Checkpointer.read_manifest(path)` | Return a checkpoint's `manifest.json` |
| `Component.state_version` / `migrate_state(from_version, state)` / `migrate_init_args(from_version, init_args)` | Version what a component checkpoints, and bring an older checkpoint forward |
| `Stateful.rename_instances(state, names)` | Rename the component instances a (migrated) state names, when [imported](import-components.md#instance-names-inside-a-saved-state) under other names; `ModuleResource` renames `linked` |

`get_dependency` is the one way a component takes a dependency, whether in
`__init__` or at run time; see
[the component model](../concepts/component-model.md#taking-a-dependency).

**Removed:** `Session.get_resource` and `Session.has_resource` -- a component
takes its dependencies with `get_dependency` (see
[the component model](../concepts/component-model.md#there-is-no-session-wide-lookup)).
`ComponentView`, `constructing_component` and `active_component_view` are no
longer exported from `naavik.components`. Dependencies are handed to a component
directly rather than through a bound view, so there is nothing left for them to
do. A test that built a component against a stub view can construct it and
then register it into a session, which gives it its dependencies.

## `ModuleResource`

`ModuleResource` and its members — `get_dependency()`, `linked_components`,
`captured_tensors()`, `usable_as_plain_module()` and `plain_module_api` — are
documented in [`ModuleResource`](../concepts/module-resource.md#members).

## Registration decorators

| API | Purpose |
|---|---|
| `@resource(name, overwrite=False, *, session_type=None)` | Register a shared Resource, or scope it to one session type; `overwrite=True` replaces a Resource already registered under that name in that scope (one of another kind is still refused) |
| `@hook(name, overwrite=False, *, session_type=None)` | Register a shared Hook, or scope it to one session type |
| `@step(name, overwrite=False, *, session_type=None)` | Register a shared Step, or scope it to one session type |
| `@requires_resource(name, *, local=False, role=False, description=None)` | Declare a resource dependency; `role=True` says the name is a [declared role](../guide/02-wiring-components.md#declaring-abstract-roles), not a component's; `local=True` makes it a [local dependency](../guide/02-wiring-components.md#global-roles-and-local-dependencies), wired only in the component's own `dependency_bindings`; `description` is shown when nothing implements it |
| `@requires_hook(name, *, local=False, role=False, description=None)` | Declare a Hook dependency for a Step |
| `@requires_step(name, *, local=False, role=False, description=None)` | Declare a Step dependency for a Step |
| `dependency_declaration(component, name, category=Resource)` | The `DependencyDeclaration` (`name`, `category`, `local`, `description`, `role`) a component's decorator recorded; a name it did not declare that way reads as a global dependency with no description |
| `local_dependencies(component)` | The names a component declares local |
| `role(name, category, *, description=None, session_type=None, overwrite=False, deprecated=None)` | Declare an abstract role; `deprecated` keeps it only for compatibility, and reading it from `role_registry()` warns with that text |
| `role_registry(session_type=None)` | The declared roles a session type sees, as a read-only `RoleRegistry` of `RoleDeclaration`s |
| `@wraps(name)` | Declare that a Hook wraps another Hook |
| `@reads(*keys)` / `@writes(*keys)` | Declare the `iteration_context` keys a Step or IterationHook reads (passed to `run` / `post_iteration_callback` as keyword arguments) / writes (returned from `run` / `pre_iteration_callback`); steps are [ordered and checked by them](../guide/02-wiring-components.md#ordering-by-dataflow) |
| `@activates(name)` | Declare a [companion](../guide/02-wiring-components.md#companions): activating this component activates `name` too, with no ordering or injection |
| `@configuration_schema(MyConfig)` | Declare the dataclass a component's configuration is parsed into, as `self.cfg`; a subclass's must extend its parent's ([declaring a configuration schema](../concepts/component-model.md#declaring-a-configuration-schema)) |
| `@rank_zero_only` | Declare that a distributed session builds this component on rank 0 only |
| `@singleton` | Declare that a session may hold only one instance of this component |
| `component_registry(session_type)` | Return shared components overlaid by the matching scoped registry |
| `topological_sort_of_components(role_bindings, *, components, session_type)` | Validate and order the selected session type's component graph |
| `format_execution_graph(*, ..., role_bindings, session_type)` | Render a session's components as its execution graph |
| `describe_execution_graph(*, ..., role_bindings, session_type)`, `Session.describe_execution_graph()` | The same graph as data (`ExecutionGraph`, `naavik.components.execution_graph`): `nodes` in run order (`ExecutionNode`: instance `name`, `id`, registered `component`, `category`, `requires` as `Dependency(category, target)`, `wraps`, `activates`, `reads` / `writes` as `ContextKey(name, key)`, an iteration hook's `cadence`), `edges` (`ExecutionEdge(source, target, kind, asked)`: requires, wraps, companion, reads -> the key's writer), the calls of each phase (`setup`, `pre_iteration`, `steps`, `post_iteration`, `teardown`: `ExecutionCall(node, method)`), `role_bindings`, `consumer_bindings`, `imported`, `dataflow`; `text()` is what the session prints (`Session.execution_graph()`) |
| `naavik.session.plan_execution_graph(config, session_type=None)` | The execution graph a session config would build, worked out without building it (`ExecutionGraph` with `planned=True`): each component is an unconstructed instance (`PlannedComponent.unconstructed_instance()`: name stamped, config parsed, constructor not run), sorted as the session sorts them. What only a constructor sets is marked, not guessed: `ExecutionNode.keys_unknown` (why context keys of it are not known; its `reads` / `writes` hold those that are), `keys_at_launch` (nothing is wrong then: a launch gives the settings they depend on), `order_unknown` (why a step's place in the run order is not known) and `cadence_unknown`; `code_deprecations` lists what is deprecated in how its class says its keys; reads of keys whose writer is unknown and cadences that are unknown are not checked. `max_iterations` is None for a run length in `epochs`, or one asked at launch. A component holding a value asked at launch (`ask_at_launch`) is planned with the settings that are given: the value is not known yet, which is no problem. With `keep_invalid_components=True`, `ExecutionNode.awaited` holds each dependency on what an import would bring from a checkpoint not read here (`AwaitedDependency(asked, target, imports)`, `imports` naming every import entry that may bring `target`). Raises what building would raise before a constructor runs, `ImportsNotPlanned` for `import_components`, ValueError for a non-session config |
| `RoleBindings(bindings=None, *, dependency_bindings=None, session_type=None)` | Role bindings as a session holds them: `bindings` maps `role: implementation` session-wide, `dependency_bindings` maps `consumer: {role: target}` for one component's own wiring. `scope_findings(consumers)` lists the session-wide bindings that reach a local dependency. `ComponentBindings` is its deprecated name; the `component_bindings=` and `aliases=` keywords of the functions above and of `SessionComponents` (`naavik.session`) are deprecated names for `role_bindings=` |
| `@register_session_type(name)` | Register a concrete Session subclass for engine and checkpoint dispatch |

---

**See also:** [built-in components](builtin-components.md) for the components
these APIs register and configure.

## Launcher errors

```python
from naavik.launcher import Ambiguous, HpcError, Item, Location, NotFound, PlanError, Problem, ProblemKind
```

`NotFound` (an `HpcError` and a `LookupError`) says that what was asked for
does not exist: no receipt for a launch, no such experiment, no run with
that id. `Ambiguous` (the same) says a name matches more than one thing: a
run id's start shared by several runs. Tell them apart by type, not by message.

`PlanError` (an `HpcError`) is raised when a mission, project or hosts file
cannot be compiled, with every problem found:

- `problems`: the messages, as the CLI prints them;
- `located`: the same problems as `Problem(message, kind, location)`, in the
  same order. `location` is a `Location(file, path)` -- `path` the keys and
  list positions (`Item(index, name)`) leading to the value -- or None when
  it is not known. `as_json()` gives `{message, kind, location: {file,
  path}}`.

A program acting on a problem branches on `kind`, never on the message,
whose wording may change. The kinds are `unknown_key`, `missing_key`,
`invalid_value`, `unknown_component`, `missing_reference`, `conflict`,
`launch_only`, `launch_setting` and `other` (any problem not yet
classified). `launch_only` blocks only launching what was checked, while
what it would launch is still known: a mission file not committed as it
is, or a repository with uncommitted changes. `launch_setting` is how it is
launched not fitting what it runs, mended in the mission file's job, not in
the session: a session's device or `ddp` against its job's GPUs or CPUs
(`topology.check_topology`), more experiments than one job may hold, the
scheduler's limits on a job's resources or walltime; a check of only what
a session runs (the control room's analysis cards) leaves it out. The set
only grows; a kind is never renamed.
A recipe's `overrides` or `vary` entry whose address the session refuses
(a component it does not list, a path through a component group, an
address given twice) is `invalid_value`, located at that entry
(`jobs.J.recipes[R].vary[i]`); a rule of its `selection_rules` that does not
fit its `vary`, at that rule (`....selection_rules.skip_combinations_with[i]`). Locations use the current key names: a file written with
earlier names (see [Earlier names](earlier-names.md)) gets its messages but
no locations.
