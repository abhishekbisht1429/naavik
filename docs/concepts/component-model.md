# The Component Model

[← Docs](../README.md) · [Project README](../../README.md)

What the framework guarantees about a component while it is being built: that
its dependencies already exist, that it may keep hold of them, and what it may
not do. This page also covers declaring a configuration schema, reading a
missing-dependency error, and opting a component into `--extend-session`.

It assumes you have read [Resources, hooks, and steps](../guide/01-resources-hooks-steps.md)
and [Wiring components together](../guide/02-wiring-components.md).

## Two names a component has

A component answers to two different names, and telling them apart is what
lets a session hold more than one instance of it:

| | |
|---|---|
| `component.implementation_name` | the name the **class** was registered under, with `@resource("data_manager")`. Every instance of it shares this. |
| `component.name` | the name of this **instance** within the session — `data_manager`, or `data_manager#validation`. The session sets it when it constructs the component. |

`component.id` is the instance name with its category, `Resource.data_manager#validation`,
and is what the execution graph prints and what the dependency graph uses as a
node key. `component.instance_suffix` is the part after the `#`, or `None` for
a component that is the only instance of itself.

Registration writes `name` and `id` onto the class; the session then writes
them onto the instance, shadowing the class's. A component built by hand,
outside a session, therefore still reports its class's name and has no suffix.

A component **never names an instance itself**. `@requires_resource("model", role=True)`
is evaluated at import time and lives on the class, so it names a role or a
component; if it
named an instance, every instance of that class would be handed the same one
and configuring the class twice would be pointless. Which instance fills
it is decided by the session — see
[Configuring a component more than once](../guide/02-wiring-components.md#configuring-a-component-more-than-once).

`role=True` says the name is a [declared
role](../guide/02-wiring-components.md#declaring-abstract-roles), not a
component's. The decorator also says whether the dependency is shared by the
session or a part of this component alone: `@requires_resource("source", local=True,
description=...)` declares a *local dependency*, wired only in the
component's own `dependency_bindings` -- see
[Global roles and local dependencies](../guide/02-wiring-components.md#global-roles-and-local-dependencies).
Declaring a dependency, deciding whether a binding may reach it, wording
what the user is told, and checking a session are kept apart:
`components/dependencies.py` records declarations, `RoleBindings` decides
(`scope_findings`, which only returns findings), `diagnostics.py` words them,
and the session warns once, when it is first entered.

`linked_components` records the *instance* a component was handed, not merely
the class, so a consumer rewired between two instances of one component is
caught when its state is restored rather than silently loading the other
instance's weights.

## Taking a dependency

A component declares what it needs with `@requires_resource(name)` and takes it
with `self.get_dependency(name)`. That is the only way, and it works at every
point in the component's life -- in `__init__`, in `setup`, in a hook callback,
in a running step.

The session resolves each declared name **for the component that declared
it**, honouring the `dependency_bindings` in that component's own entry, and
hands the results to the component *before* its
`__init__` runs. So construction, `setup` and every later call see the same
instance, and a component wired to `dataset#b` is given `dataset#b` even when a
session-wide binding points the role somewhere else.

```python
@requires_resource("dataset", role=True)
@resource("data_manager")
class DataManager(Resource):
    def setup(self, session):
        dataset = self.get_dependency("dataset")
        ...
```

Components are constructed dependency-first on every path -- fresh
configuration, checkpoint restore and worker start-up -- so by the time a
constructor runs, everything it declared already exists. A component that
needs to *hold* another component takes it there, so that a reference captured
at save time exists again at load time:

```python
@requires_resource("text_encoder")
@resource("model")
@configuration_schema(CaptionedImageModelConfig)     # its settings: see below
class CaptionedImageModel(ModuleResource):
    def __init__(self):
        super().__init__()
        self.text_encoder = self.get_dependency("text_encoder")
        dim = self.text_encoder.embed_dim
        self.head = nn.Linear(2 * dim, self.cfg.num_classes)
```

What `get_dependency` hands out is recorded, so the framework knows the two
components are wired together wherever the reference ends up -- an attribute, a
container module, or nowhere at all.

Dependencies belong to the session, not to the component. The one thing the
framework promises about a component pickled or copied on its own (`pickle`,
`copy.copy`, `copy.deepcopy`) is that **what the session injected never
travels**: the injected dependencies and the record of those it asked for
stay behind, whatever pickle protocol the component uses, and it is given the
new session's when it is registered there (the record starts over).
Everything else follows the ordinary Python / PyTorch rules for the
component's class. To persist a component, use a checkpoint
(`Checkpointer.save_checkpoint` / `load_component`), which saves `get_state()`
and rebuilds the component with its dependencies.

What the ordinary rules mean here:

- A `ModuleResource`, and any class listing `nn.Module` before a stateful
  base, pickles and copies as a module: its attributes. A copy keeps its
  device, frozen parameters, hooks and any weight it shares with something
  else in the same pickle or copy; a composed model (the
  `CaptionedImageModel` above) copies together with the parts it holds as
  submodules. `get_state` is not involved. A `ModuleResource` pickled by
  0.5.0 or earlier still loads.
- Any other stateful component is rebuilt: its constructor runs again,
  outside any session, then `set_state(get_state())`. So one whose
  constructor consulted a dependency -- `get_dependency`, or only
  `has_dependency` -- cannot be rebuilt, and pickling or copying it on its
  own (`copy.copy` and `copy.deepcopy` rebuild it too) raises, naming the
  dependency. Consult dependencies in `setup` instead. A
  `__new__` that requires arguments cannot be rebuilt from a pickle.
- A dependency that a component keeps for itself (in an attribute, rather
  than taking it from `get_dependency` when needed) is ordinary state: it is
  pickled or copied along with the component, like any other attribute.

Lookup is restricted to declared dependencies. Asking for a resource the
class did not declare raises `ComponentDependencyError` naming the
`@requires_resource` to add, and `self.has_dependency(name)` reports whether a
name was declared. The declaration is not a formality: it is the edge in the
graph that orders setup before the consumer and keeps the dependency on
every rank that builds the consumer.

Construction is deliberately weaker than `setup`:

- There is no session, so no device, no iteration context, no
  `@requires_context` access and no initialised process group. Work that needs
  those stays in `setup`.
- A dependency graph with a cycle has no valid construction order and is
  rejected, naming the chain that closed it.

Configuration is the usual way for a component to join a session, and
`session.activate_component(name, config)` is the programmatic one; both
resolve bindings and activate the dependency closure. A component you
construct yourself and hand to `session.register_resource()` /
`register_hook()` / `add_step()` is given its dependencies when it is
registered, so they are available from `setup` onwards. Only a component that
calls `get_dependency` in its own `__init__` must be built by the session;
constructing one by hand raises `ComponentDependencyError` pointing at
`activate_component`. A component can be replaced or removed only until some
consumer has been handed it: after that the consumer may be holding the
reference anywhere, so taking it out would leave that consumer with an object
the session no longer runs. The error names the consumer. Before that point,
registering a replacement gives consumers the new instance.

### There is no session-wide lookup

`Session` has no `get_resource` / `has_resource`. A lookup handed only a name
cannot know which component is asking, so it could only resolve session-wide,
and a component wired to one instance of a component configured twice would
be given whichever instance the session-wide binding picks. Declare the
dependency and use `self.get_dependency(name)`.

That is stricter than the old lookup, not a rename of it: `get_dependency`
serves only declared names, so a step or hook that fetched something it never
declared must add `@requires_resource`. That adds an edge to the graph, which can change
setup order and what a secondary DDP rank builds -- see
[what each rank builds](../guide/06-distributed-training.md#what-each-rank-builds).

[`ModuleResource`](module-resource.md) implements all of this for `nn.Module`
resources, including the rules for owning another component's weights versus
holding one privately.

## Declaring a configuration schema

A component declares what it can be configured with as a dataclass, with
`@configuration_schema`. The framework parses the configuration mapping into
`self.cfg` *before* `__init__` runs, so the constructor takes no `config` and
the component does not check keys by hand:

```python
@dataclass(frozen=True)
class EncoderConfig:
    embed_dim: int
    num_heads: int = 8

    def __post_init__(self):
        if self.embed_dim % self.num_heads:
            raise ValueError("embed_dim must be divisible by num_heads")


@resource("text_encoder")
@configuration_schema(EncoderConfig)
class TextEncoder(ModuleResource):
    def __init__(self):
        super().__init__()
        self.attention = nn.MultiheadAttention(
            self.cfg.embed_dim, self.cfg.num_heads,
        )
```

The decorator (from `naavik.components`, above or below `@resource`, `@step`
or `@hook`) sets the class attribute `config_schema`. It refuses a schema that
is not a dataclass, or has a reserved field name, where the class is defined.

`self.cfg` is for the component's own code. Give other components a property
for each value they need, so that a setting can be renamed without changing
them. Replacing it (`self.cfg = ...`) is refused, since the settings would be
lost; freeze the dataclass to protect the fields too. A component without a
schema may use the name as it likes. To have an editor complete the settings,
annotate it in the class body: `cfg: EncoderConfig`.

A component with nothing to configure takes no `config` either and needs no
schema: its entry is `{}`, any key in it is refused, and it needs no entry at
all when another component requires it.

### A subclass with more settings

A subclass inherits the schema. Given its own, that one replaces the
inherited one and is what `self.cfg` holds for both constructors, so it must
extend the parent's (a parent schema without fields asks nothing):

```python
@dataclass(frozen=True, kw_only=True)
class DeepEncoderConfig(EncoderConfig):
    depth: int

    def __post_init__(self):
        super().__post_init__()          # the parent's own checks
        if self.depth < 1:
            raise ValueError("depth must be at least 1")


@resource("deep_encoder")
@configuration_schema(DeepEncoderConfig)
class DeepEncoder(TextEncoder):
    def __init__(self):
        super().__init__()
        self.layers = nn.ModuleList(
            nn.Linear(self.cfg.embed_dim, self.cfg.embed_dim) for _ in range(self.cfg.depth)
        )
```

`kw_only=True` lets a required field follow the parent's defaults. To leave a
setting of the parent out, redeclare it as a constant
(`pool: ClassVar[None] = None`): configurations no longer accept it, and the
parent's code still finds a value.

### How a configuration is checked

Fields validate the *shape* of the configuration -- which keys are required,
which are accepted, and what they are coerced to -- and `__post_init__`
validates *meaning* (see the annotations below). Unknown and missing keys are reported with the component
name and the keys it accepts, OmegaConf containers are normalised, and a field
annotated as a `tuple` accepts a YAML list. Every failure is raised as
`Invalid <component> config: ...`.

`self._config` remains the raw mapping, because that is what a checkpoint
replays to rebuild the component; `self.cfg` is a derived view.

Without a schema, a constructor that takes `config` is handed its mapping as
written and nothing is checked: the catalog exports its config as untyped, and the bridge
editor offers any key, or the whole entry as YAML, but cannot know which keys
it needs, their types, defaults or meaning. Adding a schema later does not
require changing the constructor: `__init__(self, config)` still receives the
mapping, and `self.cfg` is added beside it.

The annotations are the one declaration of each key's type: the parser
checks every given value against them once `__post_init__` has accepted it,
and the [component catalog](../reference/cli.md#naavik-components) exports
the same annotations as the config's JSON Schema, so the two never
disagree. What can be checked:

| Annotation | Accepts |
|---|---|
| `bool`, `int`, `float`, `str`, `None` | that value (`int` is not `bool`; `float` also takes an `int`) |
| `X \| Y`, `Literal["a", "b"]`, an `Enum` | one of them |
| `list[X]`, `tuple[X, ...]`, `tuple[X, Y]` | a list (or tuple) of them |
| `dict[str, X]` | a mapping with string keys |
| a `TypedDict` | a mapping of its keys (`NotRequired` ones optional), no others |
| `os.PathLike` | a path or its text |
| `Annotated[int, Minimum(1)]` | the value, within the bound (`Minimum`, `ExclusiveMinimum`, `Maximum` from `naavik.components.json_schema`) |
| `Any`, `dict[str, Any]` | anything there: exported as untyped |
| `Annotated[float, Description("Learning rate.")]` | as without the marker; the schema says what the field means (`description`), which the editor shows beside it. Put it outermost (`Annotated[int | None, Description(...)]`) so it describes the field, not one alternative |
| `Annotated[str, ChoosesCode()]`, `Annotated[list[Spec], ItemKey("name")]` | as without the marker; the schema says the string names code (`x-naavik-code`), or which key names each item (`x-naavik-item-key`, for [picking an item](../reference/mission-files.md#addresses)). `ChoosesCode(suggestions)` also lists the names a function gives when the schema is exported (`examples`: `compute.function` the names it finds without a dotted path, `layer_inspector.module_types` torch.nn's module classes), which the editor suggests as one types; any other is still taken |
| `Annotated[str | os.PathLike, ChoosesCheckpoint()]` | as without the marker; the schema says the field holds a checkpoint (`x-naavik-checkpoint`): a path, or a reference to a launch's checkpoint (`launch:<launch id>/<experiment>@<iteration or latest>`) that a launch resolves where the run starts ([checkpoint references](../guide/08-missions.md#starting-from-another-launchs-checkpoint-a-checkpoint-reference)). Every editor drawing the field offers **Choose a checkpoint…** beside it. The component is given the resolved path; one built directly with a reference should refuse it (`checkpoint_references.unresolved_problem`), as `trained_model` does |
| `Annotated[str, ChoosesClass(names)]` | as without the marker; the schema lists the names (`enum`), so the editor offers them as a dropdown. The code that resolves the name refuses any other, naming the key and the classes there are: give it the same set it resolves from (the optimizer's `OPTIMIZER_CLASSES`, computed from the installed torch) |
| `Annotated[dict[str, Any], ClassArguments(classes, named_by="name", given=("params",))]` | as without the marker; the schema gives each class's constructor arguments, read from its signature (`x-naavik-class-arguments`: types a config can write, defaults, the required ones; `given`, which the code passes itself, left out), so the editor shows the arguments of the class the sibling key `named_by` names as fields. Whether they fit is checked where the class is built |
| `Annotated[int \| None, Deprecated("use call_every")]` | as without the marker; a config that writes the key is told what to do instead ([deprecated keys](#deprecated-keys)) |

Rules that depend on more than one key stay in `__post_init__`. The
built-ins are refused (`ValueError`) on a value their annotation does not
admit. A project's component whose value does not match its own annotation
still builds, with a `FutureWarning` (it will be refused in a future
release); an annotation the checker cannot read is not checked.

### Deprecated keys

`Deprecated(text)`, from `naavik.components.json_schema`, marks a key that
still works and should no longer be written. `text` says what to do instead:

```python
@dataclass(frozen=True)
class RecorderConfig:
    call_every: int = 10
    log_every: Annotated[int | None, Description("Iterations between lines."), Deprecated("use call_every")] = None
```

- A component built with the key written, by a session or directly in Python,
  warns (`FutureWarning`): `recorder.log_every is deprecated: use call_every`.
  A key left out says nothing.
- It is never an error. `naavik validate` and a launch's preview list it as a note.
- In the control room, a session's form offers the key only where it is
  already written, and marks it there; a folded line under the form tells of
  the ones not used. The canvas marks the component *deprecated setting* and
  lists it as a warning; a mission's list of places names it *(deprecated)*.
- A component imported from a checkpoint is told of the same way, by the config
  the checkpoint recorded, when that can be read.
- The schema exports it as the standard `deprecated: true`, the text as
  `x-naavik-deprecation`.
- The value is not copied to the key that replaces it: do that in
  `__post_init__`, which knows what each means and which one wins.

It goes outermost in the annotation, on a field with a default or a
`NotRequired` key of a `TypedDict`. On a key every config must give, or on a
part of a value (`Annotated[int, Deprecated(...)] | None`), it could not do
its work, and the schema is refused (`TypeError`).

To stop reading a key, remove the field. A config that still writes it is then
refused as having unknown keys; to say what replaces it, give the schema a
static method `check_keys(values)`, which is given the mapping before its keys
are checked and raises `ValueError` with its own message, as `data_recorder`
does:

```python
    @staticmethod
    def check_keys(values):
        if "log_every" in values:
            raise ValueError("log_every was removed: use call_every")
```

### Deprecated forms

These still work. Each warns (`FutureWarning`) when a session builds or
restores the component, naming the class to change; `self._cfg` where it is used:

| Deprecated | Write |
|---|---|
| `config_schema = EncoderConfig` in the class body | `@configuration_schema(EncoderConfig)` above the class (a class with both is refused) |
| a constructor that takes the configuration, `__init__(self, config)` | `__init__(self)`, reading `self.cfg` |
| `self._cfg` | `self.cfg` |
| `context_reads(self)`, `context_writes(self)` | `@reads` / `@writes` for fixed keys; [`reads(cls, cfg)` / `writes(cls, cfg)`](../guide/02-wiring-components.md#ordering-by-dataflow) for keys that depend on settings |

A constructor with a positional parameter is handed the mapping, and passes it
on with `super().__init__(config)`, which sets `self.cfg`. That works above any
component, also one whose own constructor takes no `config` (the built-ins):
it is parsed before the parent's constructor runs. The other way round, a
parent that requires `config` (`def __init__(self, config)`) needs a subclass
that takes it and passes it on. Such a constructor may keep an object of its
own in `self.cfg` (with a warning), except above a built-in, which reads its
settings there.

Arguments other than the configuration are not deprecated: they are for a
component built in Python and registered with the session. Nothing in a session
file fills them.

## Missing-dependency errors

When a dependency, wrapping target, configured root, binding target, or
resource lookup cannot be satisfied, the error keeps its
short headline and adds an indented explanation: which component required it,
any `role_bindings` redirection, a `Reason:` and a `Fix:`. The reason
distinguishes:

- **Not registered anywhere** — not in the shared registry, the session type's
  registry, or any other session type's registry. The fix suggests the
  decorator, reminds you to import the defining module (for example through
  `session_config.components_package`), and lists close name matches.
- **Registered only for another session type** — e.g. the training-only `ddp`
  requested from an analysis session. The fix offers using that session type,
  registering a scoped implementation, or registering it as shared.
- **Registered with a different category** — e.g. a Hook named where a
  Resource is required, including a session-scoped component that shadows a
  shared one of the expected category.
- **Registered but not active in this session** — the component exists but is
  not configured; add a top-level mapping for it.
- **Declared role without an implementation** — the role message is kept and
  the reason names the scope the role was declared in, or notes that it is
  declared only for another session type.

```text
unmet dependency! Resource 'ddp' resolves to 'ddp', which is not registered as a Resource.
  Required by: Step 'embed_batches' (EmbedBatches)
  Reason: 'ddp' is not in the shared registry or the 'analysis' registry; it is registered only for session type(s) 'training' (as Resource), so it is unavailable to 'analysis' sessions.
  Fix: Use it from a 'training' session, register a Resource for this session type with @resource('ddp', session_type='analysis'), or register it as shared with @resource('ddp').
```

A component that cannot be found by name raises `ComponentNotFoundError`, a
`KeyError` subclass, so existing `except KeyError` handlers keep working: a
resource that resolves to nothing active, a name that
`Checkpointer.load_component` / `load_component_state` does not find in the
checkpoint, or an instance an `import_components` entry names that its source
does not hold. It is defined in `naavik.session.components` (not re-exported
by `naavik.session`).

## Opting into extension

Component configuration is immutable when extending a checkpoint unless the
component implements the exported `ExtendableComponent` interface. Its
`apply_extension_config(config, changed_paths)` method receives the merged
component mapping and the component-relative leaf paths that changed. The
method must reject unsafe paths and update any persisted state that duplicates
configuration. The framework updates the component's captured constructor
configuration after the method succeeds so later checkpoints reconstruct it
with the effective values.

The built-in `data_recorder` and checkpointer use the contract for safe cadence changes,
and the `profiler` for its schedule keys (see the
[profiler reference](../reference/profiler.md#resuming-and-extending)). The built-in `optimizer`
resource uses it to retain optimizer tensors and step counters while changing
explicitly overridden parameter-group values, and the `freeze_gradients` /
`clip_gradients` stages to take a new configuration — see the
[optimization reference](../reference/optimization.md#extending-a-session) for
exactly what they allow. Model, DDP, data-manager, and all custom components
that do not opt in remain immutable.

For the operator's view of what an extend may change, see
[Checkpoints, resume, and extend](../guide/05-checkpoints-and-resume.md#extend).

---

**See also:** [`ModuleResource`](module-resource.md) implements all of this for
`nn.Module` resources, including the rules for owning another component's
weights versus holding one privately.
