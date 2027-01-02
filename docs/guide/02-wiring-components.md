# Wiring Components Together

[← Docs](../README.md) · [Project README](../../README.md)

Writing a component class is only half the job: the session has to know which
components to build, which implementation fills each role, and what order to
run them in. This page covers activating components from YAML, binding a role
to an implementation, declaring an abstract role, and declaring dependencies
between components. It assumes you have read
[Resources, hooks, and steps](01-resources-hooks-steps.md).

## Selecting components

A top-level component mapping both activates a component and supplies its
constructor configuration. Use an empty mapping to activate a root component
that needs no settings:

```yaml
train:
  gradient_accumulation: 4
metrics: {}
```

The framework recursively activates resources, hooks, steps, and wrapped hooks
required by those roots, plus any [companions](#companions) they declare, and
constructs each one after everything it declared. A missing dependency is
constructed automatically only when nothing is left to decide, about it or
about anything it needs in turn:

- **its settings**: its class declares a
  [`config_schema`](../concepts/component-model.md#declaring-a-configuration-schema)
  whose every field has a default (it is then built with `{}`, so it can still be
  changed by `--extend-session`), or its effective constructor is the inherited
  `Component.__init__` (built without arguments);
- **its weights**: it is not a model (a `ModuleResource`), which would start
  from new, untrained weights without anyone asking for them;
- **its parts**: every dependency it declares is filled, or can be added by
  the same rule.

Otherwise the session is refused, naming what is to be decided. Add a top-level
mapping for the component (`my_model: {}` for a model with new weights), or
name what fills the dependency instead, in the consumer's own
[`dependency_bindings`](#naming-the-instance-a-component-should-use). A model
named in a binding is chosen, so it needs no entry. Unrelated registered components stay inactive. Every component
the roots need is known and checked before any constructor runs. A dependency
cycle has no valid construction order and is rejected, naming the chain that
closed it.
The former top-level `components` list is no longer supported; configs that
contain it receive a migration error.

`session.activate_component(name, config)` does the same thing programmatically
for a component added after the session was built.

`TrainingSession` activates `data_recorder` and `checkpointer` by default.
`AnalysisSession` instead activates `trained_model` and its analysis-specific
`data_recorder`. Both special entries and component dependencies support role
bindings.

## Role bindings

Use the session-level `role_bindings` mapping to bind a component role
used by defaults and dependency decorators to a registered implementation:

```yaml
role_bindings:
  optimizer: my_custom_optimizer

my_custom_optimizer:
  learning_rate: 0.001
```

The mapping direction is `role_name: registered_name`. In this example,
`my_custom_optimizer` must be registered, while `optimizer` may be either a
registered name or a virtual role. Configuration belongs under the registered
implementation name; defining `optimizer` as a top-level component is rejected.
Without explicit configuration, the role may still be activated by a dependency
or built-in default when normal constructor rules permit it. Dependencies such
as `@requires_resource("optimizer")` resolve to `my_custom_optimizer`. The
registered name is used in component state and shown in the execution graph,
which also includes a `ROLE BINDINGS` section.

Bindings are session-scoped, and two roles may not bind to the same target. A
target may name a particular *instance* of a component (see
[Configuring a component more than once](#configuring-a-component-more-than-once));
a role name may not, because a role is what a component class declares and a
class cannot know which instance it will be handed. Binding chains, cycles,
unknown or ambiguous targets, category changes, and top-level role
configuration are rejected. Built-in defaults such as `data_recorder` and `checkpointer` can be replaced
through the same mechanism. `ddp.rank_zero_components` may contain either role
or implementation names; a bound DDP resource must support the same `config`
and `rank` construction interface as the built-in resource.

The top-level `role_bindings` holds session-wide bindings only; wiring for
one component goes in that component's own `dependency_bindings`
([below](#naming-the-instance-a-component-should-use)).

Earlier names of this entry (`component_bindings`, `aliases`) are still
read; see [Earlier names](../reference/earlier-names.md#components-and-session-files).

## Configuring a component more than once

A session may hold several instances of one component. Add an instance suffix
to the top-level key, after a `#`:

```yaml
data_manager#train:
  batch_size: 64
data_manager#validation:
  batch_size: 256
```

Each instance is built separately, keeps its own configuration and its own
checkpointed state, and is its own node in the execution graph, where it
appears under its full name (`Resource.data_manager#validation`). A suffix is
one or more letters, digits or underscores; `data_manager#validation` reads
better in a graph or an error than `data_manager#2`, and both are legal.

A key without a suffix is still an instance — the only one of its component —
so nothing about an existing configuration changes.

### Which instance a dependency gets

A component declares the *role* it needs, never the instance:
`@requires_resource("data_manager")` is on the class, shared by every instance
of it, so it cannot name one. The session decides, in this order:

1. **The consumer's own wiring**, if it has any.
2. **An exact name match.** A component named `data_manager` answers to
   `data_manager` however many `data_manager#...` instances exist alongside it,
   so adding an instance never silently rewires anything.
3. **The sole instance** of that component, when there is exactly one.
4. Otherwise it is **an error** naming the candidates. The framework does not
   pick one: wiring a component to something the session never chose gives a
   run that works and is quietly wrong.

This is decided once, when the consumer is built. From then on the instance it
was given is the answer wherever the session needs one -- ordering, the
execution graph, which components a rank keeps, and a restored checkpoint --
so an instance added later (`activate_component("data_manager#b")`) does not
make an already-wired consumer ambiguous or move it to another instance.

### Naming the instance a component should use

Wiring for one consumer is a `dependency_bindings` entry inside that
consumer's own configuration:

```yaml
data_manager#train: {batch_size: 64}
data_manager#validation: {batch_size: 256}
evaluator:
  dependency_bindings:
    data_manager: data_manager#validation
  every: 100
```

`evaluator` is built with `data_manager#validation`; every other consumer of
`data_manager` resolves on its own. A target that names an instance must be
configured: wiring to `data_manager#valdation` is an error naming the
configured instances, never a fresh instance and never a sibling. The
execution graph lists this wiring under `ROLE BINDINGS` as
`evaluator: data_manager -> data_manager#validation`, and each `requires:`
annotation names the instance that component is actually given.

The session reads the wiring out of the entry before anything is constructed,
and the constructor is given the rest: `evaluator` above is built with
`{every: 100}`, and a `config_schema` never sees `dependency_bindings`. The
configuration itself keeps it as written, so a checkpoint restores the same
wiring. For that component its own wiring wins over a session-wide
`role_bindings` entry; every other component is unaffected. An instance entry
(`evaluator#fast: {dependency_bindings: ...}`) wires that instance alone.
A component's `dependency_bindings` cannot be changed by
`--extend-session`.

Since the key never reaches the component, no `config_schema` may
declare a field named `dependency_bindings` (or its [earlier name](../reference/earlier-names.md#components-and-session-files)): the
component's construction refuses it.

A component that is usually only pulled in as another's dependency -- such
as `optimizer_step`, which `optimizer` activates -- is wired the same way,
with an entry that holds only its `dependency_bindings`:

```yaml
optimizer_step:
  dependency_bindings: {clip_gradients: scale_gradients}
```

Such a component can be activated without an entry only because nothing about
it is left to decide, so building it with `{}` changes nothing about how it is built. The
entry does make it a configured root: it stays active even if nothing needs
it any more, and it is built in the order the entries are listed
(dependencies first). That order matters only when a constructor draws
random numbers, such as one that creates layers; then listing it can change
the seeded initial values of components built after it.

The consumer must be a component the session holds: wiring for
`evaluater`, or for a component nothing activates, would do nothing, so it is
an error that lists the instances of that implementation the session does
hold. A consumer with an instance suffix is checked before anything is built;
one without, when the session is first entered (or by the engine, before it
starts the ranks), so a component added with `activate_component` in the
meantime counts. `session.check_role_bindings()` runs the check earlier.
A session restored from a checkpoint is not checked again -- including one
saved before it was ever entered, which therefore skips the check.

The wiring holds wherever the consumer takes its dependency with
`self.get_dependency(name)` -- in its constructor, in `setup`, or while an
iteration runs -- because the session resolves it for that consumer and hands
it over before the consumer is constructed. See
[taking a dependency](../concepts/component-model.md#taking-a-dependency).

### Components that must stay unique

Some components cannot have a second instance, and their class says so with
`@singleton`:

```python
@singleton
@resource("my_resource")
class MyResource(Resource):
    ...
```

Configuring one twice is rejected before anything is built, naming every
instance involved. The built-in `ddp` resource is marked this way: it owns the
process group, and the engine, worker and session all expect exactly one.

A component whose instances may coexist, but not with every config, says
which may not with `check_instances`: given each instance's config as
written, it raises `ValueError` naming the ones that clash. It is asked
whenever a session will hold two or more, before anything is built, and
`naavik validate` reports it too:

```python
@resource("my_server")
class MyServer(Resource):
    @classmethod
    def check_instances(cls, configs):
        ports = [config.get("port") for config in configs.values()]
        if len(set(ports)) < len(ports):
            raise ValueError(f"{sorted(configs)} share a port")
```

### Built-ins with more than one instance

A component that writes somewhere named after itself has to keep its instances
apart. The built-ins do this with their instance suffix, leaving the
single-instance path exactly where it was:

- `checkpointer` writes to `<session_dir>/checkpoints`, and a suffixed instance
  to `<session_dir>/checkpoints_<suffix>`. An explicit `checkpoints_dir` still
  wins.
- `tensorboard` appends the suffix to its event directory. Its `port` is
  **not** adjusted: two servers cannot share one, so a second instance needs a
  port of its own in configuration.
- `data_recorder` instances record on their own cadences -- a validation
  hook's values every 500 iterations beside the training ones every 10 --
  into the session's one set of metrics and its `data/` folder, so two
  instances may not record one scalar name or write into one data folder
  (`check_instances` refuses them, naming both).

`ddp.rank_zero_components` accepts an instance name, so one instance can be
kept off the secondary ranks while its sibling runs on all of them.

## Global roles and local dependencies

A dependency is either a **role** the session shares or a **local
dependency** of the one component that declares it.

- A *role* -- `model`, `dataset`, `optimizer` -- is what many components ask
  for and expect to be the same thing. The top-level `role_bindings` binds it
  once, for all of them; a component's own `dependency_bindings` may still
  point that one component elsewhere.
- A *local dependency* is a part of one component: the blocks a
  `patch_transformer` is built from, the `backbone` and `head` of a
  `backbone_with_head`, the `source` of a `module_part`. It is wired in that
  component's own entry, and only there:

```yaml
role_bindings:                     # roles the session shares
  model: backbone_with_head
backbone_with_head:
  dependency_bindings:             # this component's own parts
    backbone: module_part
    head: cifar_head
```

The component declares which of its dependencies are local, where it
declares them:

```python
@requires_resource(
    "source",
    local=True,
    description="the nn.Module resource a module_part takes a part of",
)
@resource("module_part")
class ModulePart(ModuleResource):
    ...
```

`local` is per consumer: another component may ask for the same name as a
shared dependency. Every dependency is shared unless its consumer says
otherwise, so a component of your own keeps behaving as it did.

A shared dependency's name is either a role's (`model`: a slot the session
decides what fills) or a component's (`optimizer`). `role=True` says which:

```python
@requires_resource("model", role=True)       # a declared role
@requires_resource("optimizer")              # the component `optimizer`
@requires_resource("backbone", local=True)   # a part of this component
```

`role_bindings` may rebind either; `role=True` and `local=True` together are
refused.

A top-level `role_bindings` entry -- or an import's `role` -- that reaches a
local dependency still applies to it, but is deprecated: when the session is
first entered (or the engine starts the ranks), a `DeprecationWarning` names
each component it reaches and the `dependency_bindings` entry that replaces
it. A component that wires the name itself is not reached and not named. The
execution graph marks such a binding `(deprecated: local to ...)`. A session
restored from a checkpoint does not warn.

The built-in local dependencies are `source` (`module_part`), `backbone` and
`head` (`backbone_with_head`), `patch_embedding`, `positional_embedding`,
`sequence_encoder`, `pooling` and `pooling_query` (the transformer
composites), `network` (`multi_view`) and `student` and `teacher`
(`ema_teacher`). Their former `role()` declarations are kept for this release
only, marked deprecated (below).

## Declaring abstract roles

Some component names, like `dataset` and `model`, are required by built-in
dependencies (`@requires_resource(...)`) with no built-in implementation.
Declare such a name explicitly with `role(name, category, *, description=None,
session_type=None, overwrite=False, deprecated=None)` from `naavik.components`:

```python
from naavik.components import Resource, role

role(
    "dataset",
    Resource,
    description="the training dataset; a Resource yielding batches",
    session_type="training",
)
```

`category` must be `Resource`, `Hook`, or `Step`.
`naavik.components.builtin.data` declares `dataset` this way;
`naavik.components.builtin.distributed` declares `model`.
A component asks for it with `role=True`
(`@requires_resource("dataset", role=True)`), which requires the
declaration: a session using a component that asks for a role not declared
for its session type is refused, naming a close one if there is one. So the
module calling `role()` must be imported with the session's components (as
every module of `components_package` is), and a component used in training
and analysis needs the role declared for both (or without a `session_type`).
Without `role=True` any name is accepted; when it is a declared role's, a
`FutureWarning` says so once per session. A declared role also
improves the error raised when nothing
satisfies it, naming the expected category and description and explaining
how to implement it (`@resource('name', ...)`, etc.) or bind an existing
implementation (`role_bindings: {name: implementation}`). Declaring the
same role again (the same category) changes nothing; redeclaring it as
another category without `overwrite=True` raises `ValueError`. `role_registry(session_type=None)` returns the
roles declared and visible to a session type, mirroring `component_registry()`,
as a read-only `RoleRegistry` that follows later declarations.

A part of one component is not a role: declare it on the component, with
`@requires_resource(name, local=True, description=...)`
([above](#global-roles-and-local-dependencies)); its `description` improves
the error the same way. `role(..., deprecated="<what replaces it>")` keeps a
declaration only for compatibility: reading it from `role_registry()`
(`registry[name]`, `get`, `values`, `items`) or overwriting it warns with
that text, while `name in registry`, iterating the names and `len` do not.
The built-in roles that became local dependencies are kept this way, and are
removed in the next release.

## Component dependencies

Dependencies are declared using registry names:

```python
from naavik.components import (
    LifecycleHook,
    Step,
    hook,
    requires_hook,
    requires_resource,
    requires_step,
    step,
    wraps,
)


@step("optimizer_step")
@requires_step("backward")
@requires_hook("metrics")
@requires_resource("optimizer")
class OptimizerStep(Step):
    ...
```

Each decorator also takes `role=True`, for a declared
[role](#declaring-abstract-roles), and `local=True`, for a [local
dependency](#global-roles-and-local-dependencies), and `description`, shown
when nothing implements it. A subclass inherits its parent's declarations
and may redeclare one; declaring the same name twice, differently, on one
class is an error. `dependency_declaration(component, name, category)` and
`local_dependencies(component)` read them back.

Supported dependency directions are:

| Consumer | May require a resource | May require a hook | May require a step |
|---|:---:|:---:|:---:|
| Resource | Yes | No | No |
| Hook | Yes | No | No |
| Step | Yes | Yes | Yes |

A Hook declares nesting separately:

```python
@hook("outer")
@wraps("inner")
class OuterHook(LifecycleHook):
    ...
```

If `outer` wraps `inner`, pre-session and pre-iteration callbacks run outer
then inner, while post-iteration and post-session callbacks run inner then outer.
Wrapping names support role bindings. Hooks must share a lifecycle
phase. For
two iteration-capable hooks, the wrapper's `call_every` must be a positive
multiple of the wrapped hook's value. This lets the wrapper run less often while
ensuring it never runs on an iteration where the wrapped hook does not run.

The framework builds a registry-wide ordering graph and performs a topological
sort. It rejects missing, incorrectly typed, or unconfigured targets; wrapping
relationships without a shared lifecycle phase; cadence mismatches; and cycles.

The resulting order controls resource setup, hook callbacks, and step execution.
Teardown and post-iteration hook callbacks use reverse order.

**Hook tiers.** Hooks run around the steps tier by tier (`HookTier`), the
outermost first: an outer tier's `pre_session` and `pre_iteration_callback`
run before an inner tier's, and its `post_iteration_callback` and
`post_session` after. Inside a tier, hooks keep the dependency order above.
Every hook is in `HookTier.DEFAULT` unless registered otherwise
(`@hook(name, tier=...)`). `HookTier.OUTERMOST` is the framework's own and
holds the `checkpointer`, so a checkpoint is saved only once every other hook
is done with the iteration; registering another hook there is refused. A hook
ordered after a hook of an inner tier (for example, an inner hook that wraps
an outer one) is refused when the session is built.

Activating a component automatically activates its recursive dependency and
wrapping-target closure when each omitted dependency can be built without
configuration (see [Selecting components](#selecting-components)). Activation
follows dependency edges outward: activating a wrapped hook alone does not
activate hooks that wrap it. Under DDP, every rank activates the same
components except those declared rank-zero-only — see
[What each rank builds](06-distributed-training.md#what-each-rank-builds).

## Companions

A resource cannot require a step, so a resource whose work is done by a step
would be active with nothing driving it. `@activates(name)` declares such a
*companion*: activating the component activates `name` too.

```python
from naavik.components import activates, requires_resource, resource, step


@activates("optimizer_step")
@resource("optimizer")
class Optimizer(Resource):
    ...


@requires_resource("optimizer")
@step("optimizer_step")
class OptimizerStep(Step):
    ...
```

A companion only says what must be active. It is not a dependency -- it is
not constructed first, not handed over by `get_dependency`, and adds no
ordering edge -- so it may require the component that activates it, as
`optimizer_step` requires `optimizer`, without forming a cycle. Two components
may activate each other.

The companion name is resolved like a dependency, so the activating
component's own `dependency_bindings` redirect it
(`optimizer: {dependency_bindings: {optimizer_step: my_step}, ...}`).
It is kept on every rank that keeps the component activating it. A session
that holds a component without its companion -- for instance one registered by
hand -- is rejected when it orders its components, and the execution graph
shows the relationship as `activates: Step.optimizer_step`.

## Ordering by dataflow

Steps and iteration hooks pass values through the iteration context, and
only by declaring the keys they read and write; the session then orders and
checks them by those keys. There is no direct access to the context. This section gives the rules for writing
such a component; for the everyday case -- built-in steps configured in YAML
-- see [Building an iteration](03-building-an-iteration.md).

```python
from naavik.components import Step, reads, step, writes


@reads("logits", "targets")
@writes("loss")
@step("my_loss")
class MyLoss(Step):
    def run(self, session, logits, targets):
        return loss_fn(logits, targets)
```

The declarations drive the values:

- **Reads arrive as keyword arguments** of `run` (a step) or
  `post_iteration_callback` (a hook), one per declared key, named after it.
  The callback must take every declared read -- by name, or through
  `**kwargs` for a key that is not a Python identifier -- and must not have
  any other parameter without a default. A read may not share its name with
  `self` or the session parameter, which the session passes positionally,
  unless they are positional-only (`def run(self, session, /, **values)`, as
  the generic steps do). All of this is checked when the session is built, so
  a renamed parameter is an error rather than a read of some other key.
- **Writes are returned**, from `run` or `pre_iteration_callback`. One
  declared key: the return value itself, never unpacked, so a step may write
  a tuple or a dict. Several: a tuple in declaration order, or a mapping with
  exactly the declared names. A declared output may not be `None` (that is
  what a forgotten `return` gives), and a component that declares no writes
  must return `None`. Returning is the only way to write a key.

A component whose keys depend on its settings defines a class method,
`reads(cls, cfg)` or `writes(cls, cfg)`, instead of the decorator. It returns
a mapping of *name* -> *key*: the name is the parameter (or output) the code
uses, the key is where it lives in the context. The built-in `backward` does
this for `loss_key`:

```python
@classmethod
def reads(cls, cfg):
    return {"loss": cfg.loss_key}

def run(self, session, loss): ...
```

naavik calls it, with the parsed configuration `self.cfg` also is (`None`
without a `config_schema`). There is no `self`, because the session canvas and
`naavik validate` ask before anything is built: what a constructor sets does
not exist yet. The same answer holds for the whole run.

- **Settings asked at launch, or refused.** The canvas passes the settings
  that can be read. Only a key that uses one of the others is unknown, and the
  component's card says which setting that is.
- **Keys that depend on a prerequisite's settings.** Take `dependency_cfgs`
  too: `def reads(cls, cfg, dependency_cfgs)`, where
  `dependency_cfgs["optimizer"]` is the `cfg` of the component given for
  `optimizer`.
- **One or the other.** A class with both `@reads` and `reads(cls, cfg)` is
  refused, since only one could count.

Overriding or calling `context_reads(self)` / `context_writes(self)`, the
earlier form, is deprecated. It still works, with a warning. To move over,
declare fixed keys with the decorators, or define the class method and replace
`self.cfg` with `cfg`.

The [generic steps](../reference/generic-steps.md) do it too, which is how
several `compute#...` instances of one class are ordered. The execution graph
shows such a read as `reads: total_loss (as loss)`.

- **Order.** A step that reads a key runs after the step that writes it. These
  edges join the ones from `@requires_*` and `@wraps`; a contradiction is a
  cycle, reported with its chain and the reason for each link, e.g.
  `Step.a -> Step.b (reads 'z') -> Step.a (reads 'y')`.
- **Every step has a place.** When steps are linked, a step linked to none of
  them -- it reads no key another step writes, writes none another step
  reads, and requires no step and is required by none -- is refused when the
  session is built, naming it: the sort would run it first, before `backward`
  and the optimizer, whatever its place in the configuration. A step that
  edits weights or gradients without reading the context is the usual case;
  place it with the step it follows, as the built-in `ema_update` does:

  ```python
  @requires_step("optimizer_step")
  @step("my_weight_average")
  class MyWeightAverage(Step):
      ...
  ```

  A session whose steps are not linked at all (a single step, or independent
  ones) is not affected.
- **One writer per key.** Two components writing one key are rejected, naming
  both: their order would be a guess.
- **No update in place.** A step that reads and writes the same key is
  rejected; write a new key instead.
- **Every declared read has a writer**, or the error names the key and lists
  the keys that are written.
- **Iteration hooks.** An iteration hook's writes happen in
  `pre_iteration_callback`, before every step, and its reads in
  `post_iteration_callback`, after every step, so hooks are checked but not
  ordered.
- **Cadence.** The context is cleared after every iteration, so a reader may
  only run on iterations its writer runs on. Everything runs on the first and
  final iteration and on multiples of its cadence -- 1 for a step,
  `call_every` for a hook -- so a reader's cadence must be a multiple of its
  writer's: a step cannot read what a `call_every: 5` hook writes, and a hook
  reading it needs `call_every: 5`, `10`, ... Every iteration hook's
  `call_every` must be a positive integer; that is checked when the session
  is built, for every hook. A step that sets `call_every` is rejected
  (steps run every iteration), so a periodic writer is always a hook whose
  readers are checked against its real cadence. Only steps and iteration hooks take part in an
  iteration: declaring keys on anything else -- a session hook, a resource --
  is rejected.

These checks run when a session is built from configuration -- with the
engine, in the parent process, before any worker starts -- and again when a
session is entered, which covers components registered by hand. While a
session runs, a step or hook that returns something other than what it
declared fails right after that callback, naming what it declared and what
came back. A rank of a distributed run
keeps the writer of every key its components read -- see
[What each rank builds](06-distributed-training.md#what-each-rank-builds).

A component that declares nothing exchanges no values through the context
(and must return `None`). The built-in `backward` does
declare a read of `loss`, so a step of yours that produces the loss has to
declare `@writes("loss")`.

The execution graph shows each component's `reads:` / `writes:` and a
`DATAFLOW` section listing every key with its writer and readers.

---

**Next:** [Building an iteration](03-building-an-iteration.md) — a complete
training run from the built-in steps, configured in YAML.

**Going deeper:** [The component model](../concepts/component-model.md)
explains what a component may do while it is being constructed, how to declare
a configuration schema, and how to read a missing-dependency error.
