# Importing components from another run

[← Docs](../README.md) · [Checkpoints and resume](../guide/05-checkpoints-and-resume.md)

`import_components` takes resources of an earlier run -- each with every
instance it was wired to -- into a new session as that session's own
components. The session restores them from the source checkpoint's stored
session state (their constructor arguments, wiring, `state_version` and
state), on the same path a resume uses, and from then on drives them like any
other component: it sets them up and tears them down, saves and restores their
state, moves them to the device and checks their wiring.

A resume, each DDP worker, and anything that later loads this run restores
the imported components from this run's own checkpoint. **The source
checkpoint is needed for restoration only when a fresh session is built**,
and may be moved or deleted afterwards. The session canvas previews local
imports from their manifest. A checkpoint outside the local repository or
unavailable to the canvas is shown on its import entry.

## Example

```yaml
import_components:
  from:
    checkpoint: runs/pretrain/checkpoints/last   # a checkpoint directory
    component_names: [pooled_patch_transformer]  # components of the source run

role_bindings:
  model: backbone_with_head
backbone_with_head:
  dependency_bindings:
    backbone: pooled_patch_transformer#imported  # the imported instance
    head: cifar_head
```

If the pretraining run's `pooled_patch_transformer` was wired to five blocks,
this session now holds `pooled_patch_transformer#imported`,
`conv_patch_embedding#imported`, `attention_pooling#imported` and the rest,
each with its pretrained weights, each checkpointing its own.

## Keys

An entry under `from` lists the **components to import** from one checkpoint:

| Key | Default | Meaning |
|---|---|---|
| `checkpoint` | required | The source run's checkpoint directory, or a launch's checkpoint by reference (below) |
| `component_names` | required | The components to import, by their names in the source run, each once |
| `instance_name` | `imported` | The suffix every imported instance gets (below) |
| `overwritten_dependencies` | `{}` | A dependency the source run gave its components -> this session's component (below) |

Each component comes in with everything it was wired to. What several of them
use comes in **once and stays shared**, as it was in the source run:

```yaml
import_components:
  from:
    checkpoint: runs/clip/checkpoints/last
    component_names: [image_encoder, text_encoder]   # both wired to one `tokens`: one `tokens#imported`
```

`from` may also be a **list** of such entries, to import from several
checkpoints. `instance_name` and `overwritten_dependencies` are for everything
their entry brings in:

```yaml
import_components:
  from:
    - {checkpoint: runs/teacher/checkpoints/last, component_names: [encoder, head], instance_name: teacher}
    - {checkpoint: runs/student/checkpoints/last, component_names: [encoder], instance_name: student}
```

A mission sets the checkpoint of an entry, for all its components, at
`import_components.from.checkpoint`; in a list, an entry is picked by a value
of its own: `import_components.from[instance_name=teacher].checkpoint`.

A component is named by its name in the source run:

- an instance name the source holds is that instance, exactly
  (`pooled_patch_transformer`, `imagenet#train`);
- a name without a suffix is otherwise the source's only instance of that
  component, whatever suffix it has there. So `pooled_patch_transformer`
  takes it from the run that pretrained it and from a run that had itself
  imported it (which holds `pooled_patch_transformer#imported`) alike;
- when the source holds several (`#teacher` and `#student`), the import is
  refused, listing them: name the one to take.

A name the source does not hold is an error listing what it holds, and a role
of the source (`model`) is refused, naming the instance that role was bound
to.

Imports are restored in the order they are listed, a list's entries in list
order. Errors and each imported component's saved `imported_by` name an
import `import_components.<key>`, or `import_components.<key>[<index>]` in a
list. `import_components` cannot be changed by a session extension, and
neither can an imported component.

### One component, as the key

An import of one component may instead be keyed by it, with the same settings
but `component_names`:

```yaml
import_components:
  pooled_patch_transformer:
    checkpoint: runs/pretrain/checkpoints/last
```

What a key means never depends on the checkpoint: a free label is only read as
one in the [deprecated form](#deprecated-labelled-imports), which says what to
import with `resource`.

A key's value may also be a list of such mappings, to import the same
source name from several checkpoints:

```yaml
import_components:
  pooled_patch_transformer:
    - {checkpoint: runs/teacher/checkpoints/last, instance_name: teacher}
    - {checkpoint: runs/student/checkpoints/last, instance_name: student}
```

Two such entries of one checkpoint do not share what both use: they clash over
its name. List both components in one entry under `from` instead.

### A launch's checkpoint by reference

`checkpoint` may name a launch's checkpoint instead of a path,
`launch:<launch id>/<experiment>@<iteration>` or `@latest` (its newest
complete checkpoint when the launch is compiled):

```yaml
import_components:
  from:
    component_names: [pooled_patch_transformer]
    checkpoint: launch:pretrain-20261129T090000Z-0123456789ab/run/base/000@latest
```

A launch resolves it where the run starts, copying the checkpoint there
when it is on another host, and records what it took; see
[Starting from another launch's checkpoint](../guide/08-missions.md#starting-from-another-launchs-checkpoint-a-checkpoint-reference).
A session built directly refuses it, naming the field. The control room
offers **Choose a checkpoint…** beside every import's `checkpoint`, which
writes such a reference. To fine-tune from each of several checkpoints, a
mission's recipe takes them with
[`from_mission`](../guide/08-missions.md#analysing-another-missions-checkpoints-from_mission)
`into: {path: import_components.from.checkpoint}`, or a `vary` row lists
references.

### Adding one on the session canvas

**Insert**, then **Import: From a checkpoint**: give the checkpoint (a path, a
launch's, or `?` to leave it to the launch, `ask_at_launch`), choose one or more
of the components it holds, and give them a suffix if you want one. They are
written as one entry under `from`, each drawn on a card of its own, and
connected as any other component is, from its output or in the dialog of what
needs it. Opened from what needs a component, the dialog takes one: that is
what it is connected to. While what the checkpoint holds is not known here (it is asked at
launch, or on another host with no fetched copy), the project's own resources
are offered: the checkpoint given at launch must hold the ones chosen, which
only the launch can check. **Remove the import** in its card's
dialog takes it out with every connection to what it brings in. Of an import of
several components, **Remove this component** takes out that one, with what no
other of them uses; the last one removed takes the import with it.

Until the checkpoint is read here, only the component an import names is known
by name. A connection to anything else it brings (`conv_patch_embedding#imported`,
say) is shown as expected, not as made: a dashed wire from the import's card
when nothing else may bring it (another import, or another component of the
same one), a dashed pin, and a "not checked" line in
the canvas's status naming each import that may. Removing the import takes out
the connections only it may fill; one that another import may fill stays, and
stays listed.

An entry whose key is no component of the project (a
[label](#deprecated-labelled-imports)) cannot be connected before its
checkpoint is read, since nothing says what it imports; its dialog offers to
name the component instead.

## Names

Every instance an import brings in is renamed with a suffix: its
`instance_name`, or `imported` when it has none. `impl` becomes
`impl#imported` (or `impl#s` with `instance_name: s`), and `impl#t` becomes
`impl#imported_t` (`impl#s_t`), so the source's own suffix is kept.

The suffix of an instance found by its component's name alone is not: that
one is `impl#imported` here whatever it was called there, and what the source
run had imported with it (under the same suffix) drops it too. So this
session's names, and the bindings written with them, stay the same whether
its checkpoint is of the first run or of one that imported from it. Where two
instances would then have one name, the longer name is kept. When the
components an entry lists disagree -- what they share would get two names, or
two instances would get one -- the entry is refused: list its components with
their suffix in the source (`encoder#teacher`), which keeps it.

`imported` is reserved: a name this session writes -- a configured key, a
default component's binding, an `instance_name`, a component activated or
registered by hand -- may not use it, alone or at the start of a suffix
(`imported_train`). Names restored from a checkpoint may.

This breaks compatibility with earlier versions for such names: a
configuration that named an instance `x#imported` or `x#imported_*` is
refused, and a run resumed from an earlier version's checkpoint holding one
keeps it, but it is no longer offered as the only instance of its
implementation. Rename it with another suffix.

A name this session already configures, or that another import also brings
in, is an error naming both. The ways out:

- overwrite it (`overwritten_dependencies`, below), when this session's
  component should serve instead;
- give the import an `instance_name`. Two imports of one implementation -- a
  teacher and a student -- need one each;
- when two imports of **one** checkpoint both bring it in, list their
  components in one entry under `from`: it then comes in once.

## Reaching the imported components

**Without `instance_name`**, an imported instance fills a dependency only
when something names it: a binding (`role_bindings`, or a component's own
`dependency_bindings`) or an `overwritten_dependencies` target. It is
never handed over as the only instance of its implementation: a component
asking for `data_manager` while the import brought `data_manager#imported`
gets a `data_manager` of its own when one is
[added by itself](../guide/02-wiring-components.md#selecting-components), else
an error naming the imported one. A model is never added by itself, so one
imported and left unconnected is an error, not a new model with untrained
weights.

**With `instance_name`**, imported instances are ordinary instances of this
session: a dependency resolves to one exactly as it would to an instance this
session configures -- by a binding naming it, or as the only instance of its
implementation. Several candidates and no binding are an error naming them.

The execution graph lists every imported instance and the import that
brought it in, under `IMPORTED`.

This session's bindings cannot rewire an imported component itself: it keeps
the wiring its checkpoint recorded. To give it one of this session's
components instead, use `overwritten_dependencies`.

## `overwritten_dependencies`: this session's component instead of the source's

```yaml
import_components:
  pooled_patch_transformer:
    checkpoint: runs/pretrain/checkpoints/last
    overwritten_dependencies: {dataset: dataset}
```

A key names a dependency of the source run (an instance name, a role of its
`role_bindings`, a name one of its components asked for, or the only instance
of an implementation -- not an `#imported` one, which the source itself
imported: name it); its value names a resource of this session, resolved
as a dependency would be -- a role, an instance name, or the only instance of
an implementation, including what an earlier-listed import brought in (an
`#imported` instance only when named). The
import stops there: the source's dataset is never built, and whatever was
wired to it is given this session's `dataset`. This is also how a
`@singleton` such as `ddp` is handled -- it is never imported -- and how to
avoid rebuilding a dataset just to count classes.

A key the import never reaches is an error, so a misspelt one cannot
silently import the source's component after all. A target is built before
the import, so it cannot be one of this import's own components, or a later
import's: for a later import's, the error says to list that import first.

## What is refused

Before the session is built -- by a launch's check of every experiment
config, and on the session canvas -- each import is read from its
checkpoint's manifest when the checkpoint is in your repository, and the
rest of the session is checked as for any session. An import whose
checkpoint is not here (on the host, or chosen when the session starts) is
a note, and so is each dependency on what it would bring (the canvas lists
them as warnings); they are checked when the session is built. An import that
is refused is one error, which names what in the session needed it; its card
on the canvas is red, and launching from there waits for it. One whose
checkpoint a launch gives is listed there as not checked.

When the session is built, before anything is constructed:

- a name the source does not hold, that several of its instances answer to, or
  that is only a role of the source;
- `component_names` that is empty, or lists one component twice;
- an `overwritten_dependencies` key the import never reaches;
- a hook or step: only resources are imported;
- a `@singleton` component, and one that declares `@activates` companions
  (those carry out the source run's behaviour and would be activated anew
  here); overwrite what needs it instead;
- a name clash (above);
- a single-file checkpoint written before 0.5.0 (convert it with
  `Checkpointer.save_checkpoint(Checkpointer.load_checkpoint(path), new_path)`).

Then restore's own checks, as for a resume: a class no longer registered, or
registered as another kind; a saved state or constructor arguments the
current version cannot migrate (`migrate_state`, `migrate_init_args`).

And, for the wiring:

- an imported component is given exactly the wiring its checkpoint recorded.
  A dependency its class declares now that the source run never wired is
  refused: the class has changed since the checkpoint was saved, and an import
  restores only what was recorded -- import from a checkpoint saved with this
  class;
- this session's bindings cannot wire an imported component (a legacy nested
  `component_bindings` entry, or `role_bindings=` in Python, naming it): to
  give it one of this session's components instead of one the source run gave
  it, use `overwritten_dependencies`.

## Instance names inside a saved state

When `overwritten_dependencies` or `instance_name` changes an instance's name,
every saved state is passed to its class's
`Stateful.rename_instances(state, names)` after it is migrated, with `names`
mapping the source's instance names to this session's. `ModuleResource`
renames the dependencies its state records (`linked`); the default returns
the state unchanged. A component whose own state names other instances
overrides it. Names inside constructor arguments -- a config value naming
another instance -- are not renamed.

## Random numbers

Building the imported components draws from this session's random state
before their saved weights replace what was drawn, and so does building what
`overwritten_dependencies` points at, which happens first. Every later draw -- the
initialisation of a new head, say -- shifts with it. A run is still
deterministic, but it differs from the same configuration without the
import.

## Deprecated: labelled imports

The earlier form keyed each import by a free label and named what to import
with `resource`. It still works, unchanged, with a `DeprecationWarning`:

```yaml
import_components:
  pretrained:                                  # a label
    checkpoint: runs/pretrain/checkpoints/last
    resource: model                            # default `model`; a role or an instance
    role: backbone                             # bind this session's `backbone` to it
    suffix: pre                                # rename, as `instance_name` does
```

Unlike the keyed form, a labelled import without `suffix` keeps the source's
names.

An import's `role` binds the name for the whole session, like a top-level
`role_bindings` entry. A component that takes that name as a [local
dependency](../guide/02-wiring-components.md#global-roles-and-local-dependencies)
-- `backbone` of `backbone_with_head`, above -- still gets it, with a
`DeprecationWarning`: key the import instead, and name its instance in that
component's own `dependency_bindings`, as in the [example](#example).

An entry is labelled when it has `resource`, `role` or `suffix`, and only
then. A label with none of them, which earlier versions read as importing the
source's `model`, is refused: add `resource: model`, or key the entry by the
component. A labelled import's `suffix` is not checked against the reserved
`imported`.

A labelled import's instances are held apart, not members of the namespace:
one fills a dependency of this session's only through the import's `role`, or
a binding naming a suffixed instance (`suffix` set). Resolution never hands
one over by exact name or as the only instance, and a binding to an
unsuffixed name it brought in is refused as ambiguous. An
`overwritten_dependencies` target may name an earlier labelled import's
`role`, or its instance by a suffixed name only.

To move to the keyed form: key the entry by the instance `resource` resolved
to, replace `suffix` with `instance_name`, and put `role` in `role_bindings`
(`backbone: <impl>#imported`, or `<impl>#<instance_name>`).
