# Config files, the execution graph, and session edits

A repository's YAML files are not independent: a session includes
fragments, a mission runs sessions, a mission names a project file. naavik
reads them as one **config file graph**, works out what a session runs and
in what order as data (its **execution graph**), and changes a session with
a **session edit**, which decides which files to write so that you never
have to. The control room (`naavik bridge`) is built on the three; so is
anything you write against the Python API below.

## The config file graph

`naavik.config_files.graph.read_config_file_graph(root, kinds)` parses every
`.yaml` / `.yml` of the working tree once and returns a `ConfigFileGraph`:

- **files**, each with one kind:

  | Kind | What it is |
  |---|---|
  | `session` | a file that is one session: its own mapping has `session_config` (or the earlier `sessions:`), or the fragments it includes give it one |
  | `fragment` | a file some session or fragment `includes` |
  | `mission` | a [mission file](../reference/mission-files.md#mission-files) |
  | `project` | a [project file](../reference/mission-files.md#the-project-file) |
  | `campaign` | a campaign file, `campaign.yaml` in a campaign's folder (its `description`) |
  | `requirements` | a requirements file a project file installs |
  | `other` | a mapping nothing recognizes or references |
  | `missing` | named by another file, not there |

  A session's facts include its `session_type`, a mission's its `name`.
  The hosts file is not in the graph: it belongs to a machine, not to the
  repository.
- **references** `source -> target`, each a verb: `includes`, `runs` (a
  mission's `base.config_file` and its recipes' `config_file(s)`),
  `uses_project`, `installs`; `at` is the key path in the source. An
  `includes` item taking only some components of a file
  (`{file, components}`) is a reference saying which (`components`), at
  its `file` key.
- **problems** as data, never raised: an unreadable file, an include cycle,
  a mission running a file that is not a session.

`affected_by(path)` is every file that reaches `path` through references,
transitively: for a fragment, the sessions that include it (directly or
through another fragment) and the missions that run them. That set is what
"shared with N sessions" counts. `affected_by(path, component=NAME)` is the
same for a change of one component's entry: an item taking other
components of a file does not pass it on, so a shared change of a
component reaches only the sessions that take it.

`ConfigFileGraphCache(root, kinds, *, reader=None).graph()` keeps the last
graph and reads it again only when it may differ: the working tree's config
files are not those listed last, or a file of the graph (a named or missing
one too) changed since (`naavik.file_stamps`). A graph with a file changed
in the two seconds before it was read is not kept, so a change a coarse file
time cannot tell apart is never missed. Callers asking at once share one
read. The bridge keeps one per start, read through its confined reader, for
the config file graph and the campaign listings (`campaign_contents` and
`files_outside_campaigns` take a `graph=` read already): opening a session
canvas asks all three, and reads the repository once.

The kinds are passed explicitly (`kinds=`); the launcher's
`naavik.launcher.config.config_file_kinds.REPOSITORY_KINDS` are the mission
and project kinds, recognized by the same parser `naavik launch` uses, and
the campaign kind (`naavik.config_files.campaigns`).

## Campaigns

A **campaign** is the missions of one purpose, with the session files and
shared component configurations they are made from: a folder
`<layout.campaigns>/<name>/` (its folder's name is its name) holding

- `campaign.yaml`: its `description` (no other key);
- `sessions/` and `missions/`: its session and mission files;
- `<layout.shared_components>/`: component configurations its sessions
  share.

The repository's own `<layout.shared_components>/`, at its root, is shared
by every campaign. Which campaign a file is in is decided by its path
alone: `naavik.config_files.campaigns.campaign_of(path, layout)`.
`read_campaigns(root, layout)` lists them, each with why it cannot be used
when its campaign file is missing or malformed (data, never raised).

**What a file may name.** A campaign's files name only files of their own
campaign and the repository's shared components; the repository's shared
components name only each other; files outside campaigns name only files
outside campaigns (and the repository's shared components). Any file may
name the project file and the requirements it installs. So a campaign's
mission runs only its own campaign's sessions, and a campaign never
depends on another's files. `campaign_problems(graph, layout)` lists every
reference that crosses a campaign's edge, at the path that names the file
(kind `invalid_value`; `starting_at=PATH`: only what PATH reads).
`naavik validate`, `render` and `launch`, and `naavik launch --session`,
refuse a mission or session that reads one, before any host is asked. To
use another campaign's file, copy it, or move it into the campaign.

**Moving files into a campaign.** A repository made before campaigns has
its sessions in `layout.sessions`, its missions in `layout.missions`, and
its fragments where its sessions include them.
`naavik.config_files.moves.plan_move(root, paths, campaign)` says where
each goes: a session to the campaign's `sessions/`, a mission to its
`missions/`, a fragment to its `shared-components/`, each keeping its path
below `layout.sessions` (missions: `layout.missions`). Every reference
naming a moved file, and every one a moved file makes, is rewritten
(`includes` are relative to the file naming them; a mission's
`config_file(s)` are from the repository's root). The plan says the moves
(`moves`), each rewritten name (`rewritten`) and each file's new text
(`would_write`), and writes nothing. It is refused when the result would
break what a campaign's files may name (move the files together, or copy
the shared one), for a file in a campaign or the repository's shared
components, for one that is not a session, mission or fragment, and when
a destination exists; every session the move touches must load as it
does now. `move_into_campaign(root, paths, campaign)` writes every file or
none, then removes the moved files (never commits). The default campaign
is made by a move into it.

**A launch's campaign** is the campaign of the file it was launched from,
read from what its receipt already records (`manifest`: the mission file's
path, or `naavik launch --session PATH`'s; `repository`): so receipts
written before campaigns existed have one too.
`campaigns.launch_campaign(receipt)` says it, `BatchView.campaign` shows
it, and `list_missions(..., campaign=NAME)` lists only that campaign's
launches. It is None for a file outside campaigns, and when it cannot be
known (a receipt recording no file or repository, a repository moved or
deleted, a project file that cannot be read).

## The execution graph as data

`ExecutionGraph` (`naavik.components.execution_graph`) is what a session
runs: its components as nodes (`resource`, `hook`, `step`; each with what it
requires, wraps, activates, reads and writes), edges between them
(`requires`, `wraps`, `companion`, `reads`), and the order of every phase
(`setup`, `steps`, `teardown`, ...). A hook's node says its tier
(`outermost`, `default`): the iteration hooks are called tier by tier,
outermost first, before the steps (`pre_iteration`), and in exactly the
reverse order after them (`post_iteration`), so each wraps the ones called
after it. It is made by the same code that orders
a built session, and its `text()` is the execution graph a session prints at
startup, so the text and any drawing of it cannot disagree.

There are two ways to get one:

- **built**: `Session.describe_execution_graph()`, from a constructed session.
- **planned**: `naavik.session.plan_execution_graph(config)`, from a config
  alone. Each component's class is known and its constructor does not run.
  What a class declares (its `@reads` / `@writes`, dependencies, `call_every`)
  is exact, and so is a key it works out from its settings (`reads(cls, cfg)`).
  A key that depends on a setting asked at launch or refused, or that the
  deprecated `context_reads()` takes from its constructor, is unknown:
  its node says why (`keys_unknown`), its `call_every` may be unknown
  (`cadence_unknown`), and a read nobody is seen to write is allowed while
  any key is unknown. `ExecutionGraph.planned` says which one you have.

The bridge plans the graph in a separate process (the project's code never
runs in the bridge), cached by the repository's code state. That process is
a components process (`naavik.component_services`): one per components
package, kept running while the files it imported are the same, so a graph
after an edit is planned without importing the package again (milliseconds,
not the seconds an import of torch and the project takes). Each is forked
from the repository's base process, which the bridge starts with itself and
which has naavik imported already, so even the first question imports only
the project's package. The base also learns the third-party libraries a
components package imports (torchvision, say) and imports them itself, so
the next components process starts with them (its first answer in tens of
milliseconds). It never learns the project's own code, nor a library whose
import registers a component, role, session type or event type, or leaves a
thread running: trying one replaces the base with a clean one, which never
tries it again.

Only a change to what a process imported replaces it: a components process
when a repository file it imported changed (or a module was added to or
removed from a package folder it imported from); the base and every
components process when naavik's own source changed (when naavik runs from
a Git checkout) or a learned library was reinstalled. Editing session YAML,
or writing logs, results and data, replaces nothing: the next graph is
answered in milliseconds. A data file a module reads while it is imported is
not something it imported; edit the module, or restart the bridge, to read it
again.

## The session edit

A session edit (`naavik.config_files.session_edit`) changes one session.
**A component a shared file gives is changed in that file, or copied into
the session and changed there**, never in the session's own file on top of
it: what a component is set to is then in one place. Each change is an
override (`{path, value}`, `{path, remove: true}`, or a whole component's
`{component, remove: true}`) with a **scope**:

| Scope | Where it is written | Whom it changes |
|---|---|---|
| `this_session` (the default) | the session's own file | this session only: its settings, and the components of its own; a shared component only when the edit copies it too (`StopTakingComponent`) |
| `shared` | the shared file the component comes from, for a value new to it too | every session sharing that file, and the missions running them |

```python
from naavik.config_files import session_edit

edit = session_edit.start_session_edit("configs/vit/small.yaml", changes=[
    session_edit.StopTakingComponent("optimizer"),                                   # a copy of its own,
    session_edit.SessionChange({"path": "optimizer.lr", "value": 5e-4}),             # changed here
    session_edit.SessionChange({"path": "data.batch_size", "value": 128}, session_edit.SHARED),
])
plan = session_edit.plan_session_edit(edit, root=".")
plan.placed       # each change: the file it is written to, and whom that file reaches
plan.would_write  # each file, with its new text
plan.checks       # every affected session checked with the edit applied
if plan.saveable:
    session_edit.save_session_edit(edit, root=".")
```

- **Planned before saved.** `plan_session_edit` places each change, says
  which other sessions and missions it reaches (`shared_with`), and checks
  every affected session with the edit applied (as `naavik launch` would,
  its code in its own process); nothing is written.
- **All or nothing.** `save_session_edit` checks every file it writes
  against what was read when the edit started, then writes all of them or
  none: a file changed since makes it write nothing (a conflict).
- **Refused, with a reason.** An edit that YAML cannot express or that would
  change something you did not ask for is refused, never saved half-right:
  a change of a shared component for this session only, without copying it;
  a shared change of a value that several files set, or that this session's
  own file sets on top of the shared one.
- **A session file that already changes a shared component** (written by
  hand, or by an earlier naavik) loads and launches as ever. To change that
  component, copy it into the session (`StopTakingComponent`) or drop what
  the session sets of it (`DropSessionChanges`). A mission's `overrides` and
  `vary`, and a launch's, change what is launched, not the files: they set
  any value of any component.
- Comments and the text of what did not change are kept in every file
  written, as everywhere else naavik writes YAML.

### Sharing a component: its level

A component's entry can move between three levels: the session's own file, its campaign's `shared-components/`, and
the repository's `shared-components/`. A move is a change of the same edit,
planned, checked and saved as above (all files or none).

| Change | What it writes |
|---|---|
| `ShareComponent(entry, SHARED_IN_CAMPAIGN)` | a new fragment `<campaign>/shared-components/<entry>.yaml` holding the entry, included by the session; the entry leaves the session's file |
| `ShareComponent(entry, SHARED_IN_REPOSITORY, fragment="optim/adamw")` | the same, as `shared-components/optim/adamw.yaml` at the repository's root |
| `IncludeShared(file)` | `file` (from the repository's root; one in its campaign's or the repository's `shared-components/`) added to the session's `includes`; no entry moves |
| `IncludeShared(file, components=("optimizer",))` | the same, as an item taking only those components (`{file, components}`); only they must not clash with the session's |
| `StopTakingComponent(entry)` | the entry, as the session gets it, into the session's own file; each of the session's `includes` items giving it takes the file's other components only (an item left with none is dropped). The edit's other changes of it are then the session's own. `ShareComponent` can give it a file of its own later: this is how one component leaves a shared file that holds several |
| `DropSessionChanges(entry)` | what the session's own file sets of a shared component leaves it: the component is as its shared file gives it |
| `MoveSessionSettingsIntoSessions(file)` | the session settings the shared `file` (from the repository's root) has (`session_config`, `role_bindings`, `import_components`, ...: every key that is not a component's), into the own file of every session that gets them from there, each as it gets them now (its own values and comments kept); `file` keeps its components. No session's value changes. Saved on its own |

```python
edit = session_edit.start_session_edit("campaigns/vit/sessions/small.yaml", changes=[
    session_edit.ShareComponent("optimizer", session_edit.SHARED_IN_CAMPAIGN)])
session_edit.save_session_edit(edit, root=".")   # other sessions of the campaign may now include it
```

Refused, with the reason: an entry set (even in part) by a file the session
includes (share it where it is set, or copy it into the session first); a
fragment that exists (never written over; name another); sharing in the
campaign for a session outside campaigns; sharing an entry and changing
it in one edit (save one, then the other); including a file outside
the session's campaign's or the repository's `shared-components/`, one
included already (whole; more components of a file taken in part can be
included), a component the file does not list, or one setting a component
the session sets already; no longer taking an entry the session's own file
alone sets, or one a whole file gives with more than components (its
`session_config`, `role_bindings`, ...: move the settings into the sessions
first); moving session
settings out of a file the session does not get them from, or together with
other changes. Each
change has `to_mapping()` / `from_mapping()` (`kind: share_component` /
`include_shared` / `stop_taking_component` /
`drop_session_changes` /
`move_session_settings_into_sessions`), as a
client sends it. An edit
about to include files resolves with them (`ConfigEdit(..., includes=)`),
so what it adds is seen before it is saved. A fragment that no session
includes any more is kept: deleting a file is always yours to do.

## Where new files go

A [project file](../reference/mission-files.md#the-project-file) may say
where new files go:

```yaml
layout:
  campaigns: campaigns                  # the default: one folder per campaign
  shared_components: shared-components  # the default: at the root and in each campaign
  sessions: configs                     # the default: sessions outside campaigns
  missions: missions                    # the default: missions outside campaigns
```

New files always go in a campaign (`naavik.config_files.new_files`):

- `new_campaign(root, name, description)` makes `<layout.campaigns>/<name>/`
  with its `campaign.yaml`; an existing campaign is refused.
- `new_session_file(root, name, session_config, session_type=...,
  campaign=...)` writes `<campaign>/sessions/<name>.yaml`: a minimal
  session, its `session_config` checked as a session checks it.
- `new_mission_file(root, name, mission, campaign=...)` writes
  `<campaign>/missions/<name>.yaml`; it lists `jobs`, and runs only its own
  campaign's sessions.

Without `campaign`, a file goes in the default campaign, `scratch`, made
(with its `campaign.yaml`) when first used; any other campaign must exist.
An existing file is never replaced, `may_write(file)` is asked for every
file before any is written, and a refusal writes nothing. The control
room's **New session** uses `new_session_file`, and checks the session as
it is typed with `plan_new_session`: each problem shows on its field (a name
taken, a seed that is not a number, a components package the project's code
cannot import), and Create waits for a check with none. A components
package typed as a folder or `.py` file is written as the dotted name the
project's code imports it by (`components_package_for`: under the first of
`code.python_paths` holding it, else the repository root), and the form
says so.

## In the control room

The control room shows the three as a **session canvas** (`/sessions/PATH`).
Its settings open from **Session settings**, at its top left. At the top,
the hooks that run only around the session. Below them, a panel per group of the other components (**This
session** first, right above the steps, with what the session gets without
writing it: a default instance such as `checkpointer`, or a component a
dependency pulls in; **Shared**: their entry comes from a fragment, with how
many sessions share it), each laid out by what needs what (what is needed
above what needs it). Below the
panels, the iteration runs top to bottom: the steps in the order they run,
inside a frame per iteration hook (a **before** bar where its callback runs
before the steps, an **after** bar where it runs after them; which hook
wraps which, the frames show), the outermost frame the hook called first,
the frames of each tier inside a band naming it. The run order is a
**Run order** ribbon down behind the steps' cards, cutting each into a tab
and what it says, with the step's number on the cut, in the order the graph
runs them (never reordered on the canvas). A number says where its step
runs, lights its card when pointed at and shows it when clicked; it is
ringed red when its step is. A step whose place is not known yet is under an
**Order pending** break, with a "?" that says why: what it reads is not known,
it reads a key that a step whose writes are not known may write, or it runs
after such a step. The step whose keys are not known is marked **keys
unknown**, and its card and the list of errors and warnings say why (a
warning, unless a launch gives the setting they depend on).

Every relation is drawn between **pins**:

- **Needs** (what a component requires of a resource, a hook or a step): a
  circle per dependency, in the top half of a step's (and of a hook's before
  bar's) left or right side, along the top of a resource: a glowing ring,
  gold when wired here, cyan when filled by a role, white (dark grey on a light
  page) when filled by a component of its name. One nothing fills is red, unlit, with no line, and
  so is one whose component of its name the session would not
  [add by itself](../guide/02-wiring-components.md#selecting-components) (its config needs a value that has
  no default, it is a model, or something it needs is still to be chosen): that component is not drawn, as the session would not have it. Clicking the pin offers
  it first, with the fields its config needs; adding it writes its entry and opens its card. The line comes from
  what fills it, which has a glowing blue **output** ring per line (in the
  bottom half of its side; along a resource's bottom): a line never splits.
  Each line is on the side that leaves the fewest crossings, a line between
  two in the iteration on the same side of both; a drag does not change it.
- **Keys** (`iteration_context`): what a step writes leaves from pins at
  its bottom, what it reads arrives at pins on its top; a hook writes under
  its before bar (its pre-iteration callback) and reads on its after bar
  (its post-iteration callback). One line per writer and reader, with every
  key it passes: straight across the gap between steps next to each other,
  else down a track of its own right of the steps. Pointing at a line names
  its keys; clicking it lists them all. A key read that nothing writes is a
  red pin (not red while the keys of some component are not known: it may write
  it); keys written that nothing reads, a pin with no line.
- **Brings along** (`@activates`): drawn while one end is pointed at.

Pointing at any node or line makes its lines glow and fades the rest. Every
line has a route of its own (its own point on each box, its own track and
lane), so no two run along one line; of the orderings tried, the canvas
keeps the one with the fewest crossings. A step needing a step runs inside
the frames round both, never out of one and back in. The steps and the frames round them
are laid out with the room their pins and lines need, and not moved one by
one; the iteration is dragged as one, by its outermost frame. The panels, what
is in them (never out of its panel) and the hooks around the session are
dragged (kept per session in the browser; **Reset layout** forgets it). Clicking a node opens its form: what is wrong with it (as its red
badge says), where it is **Configured in** (the files its entry is read
from, at its key, or where its first change will write it) and
**Implemented in** (the Python file defining its class, relative to the
repository, or that Python cannot tell, with its dotted name), and each
field with what it means (its `Description`). A list is its items, each a
field of the items' type (a mapping's fields in a card of its own, numbered,
named by its key where the list has one), added, moved and removed there, the
list then written whole; **YAML** edits it as text instead. A value that may be
of several kinds (text or a list of texts, yes/no or settings, a number or
settings) has a switch between them and the field of the kind it is; switched,
what it held is kept where it fits (`a` becomes `[a]`). A component declaring no
fields (no `config_schema`) takes any key, or its whole entry as YAML. A
shared component is read-only until you choose: **Edit the shared file** (a
change reaches every session using it, which are named) or **Copy to this
session** (the whole component, written into this session's file, the shared
file's other components still taken; then it can be shared on its own). Wiring
one of its pins asks the same. One this session's file already changes is
marked **changed here**, and is copied, or its changes dropped (**Drop this
session's changes**). A component of this session's own file can be **Shared
in campaign** or **Shared across campaigns** (see [Sharing a component](#sharing-a-component-its-level)); each is a
change of the edit like any other. **Session settings** offers the
`session_config` fields not written yet: those with a default, and how long
it runs (`max_iterations` or `epochs`, while it gives neither), to be filled in.

The canvas is always editable: what is changed on it is a change of the
edit like any other, listed in **Changes** and saved by itself once checked
(auto-save; see [Config history](config-history.md#in-the-control-room) for
auto-save, Undo/Redo of saved changes and **History**), and the canvas is
drawn from the edit as you go (the session as saved while a change does not
apply yet, a value still to be filled in, say):

- **Insert** opens a dialog with its sources on the left: a **new
  component** (a tab per category: steps, hooks, resources; a card per
  catalog component, Naavik's or the project's, by its repository's name) or a **shared** component file
  of the session's campaign or of the repository (a card per file, with the
  components it defines). What is chosen is described on the right, a new
  component with its instance name: its registered name, fixed, and an
  optional suffix saying what this instance is for (`logger#validation`;
  letters, digits and underscores, not `imported`, never a name the session
  has; the first free number is suggested when the plain name is taken).
  **Insert** (or a double-click, under the suggested name) adds it. The
  configuration editor's **Add component** opens the same dialog, new
  components only. A new component is added as an
  empty entry, a shared file is included by the session, whole or only the
  components ticked under **Take** (`include_shared`;
  refused for one setting a component the session sets already); either is
  drawn at once where it goes: a step in the iteration among the hooks
  around it, a hook around the steps, a resource outside. Search filters
  every source.
- A component the session does not write (a default instance, or one a
  dependency pulls in) is drawn and edited as any other: its dialog shows
  its fields, and the first value set, or the first of its pins wired,
  writes its entry, from the values it had (a default instance's defaults).
  It names each component that needs it, and **Use something else...** opens
  that one's pin, where another is chosen.
- Whatever is wrong with it, a component is drawn where it belongs. One
  with something still to fix (a value it requires still to be filled in, a
  value that does not read, a dependency nothing fills or one not configured
  yet, a binding to no registered component, a step nothing orders), or that
  the session would refuse for any other reason (a key two components write,
  on both; a cycle, on each in it; a dependency several instances could fill;
  a `call_every` that cannot be) is drawn **red**, *needs fixing* saying what;
  what is no one component's (`session_config`, a session-wide binding, a name
  nothing is registered under, an entry that does not read) makes the session
  settings red. A component that reads a key two write has a line from each.
  Only a declared role bound to a component of another category (a hook to a
  resource's role), and project code that cannot be imported, are refused.
- One icon at the canvas's top right, beside **Legend**, says how the session
  stands: a green tick when nothing is wrong, a neutral mark when what is left can
  only be checked at launch (an import whose checkpoint a launch gives), a
  warning sign when there are
  only warnings (a checkpoint import whose checkpoint is not there yet, a
  [deprecated key](component-model.md#deprecated-keys) the session writes), an
  error sign when anything stops the launch (every red component, the session
  settings', and the edit's own: one that cannot be drawn yet, drawn as it last
  could be, or that its check refuses). Clicked, it folds open the list of
  them, each component's name opening its card; the way to move session
  settings out of a shared file is there too. While a change is still being
  checked or saved, the icon keeps what it last knew.
- An edit is saved as it is, red components and all, to be finished later
  (the review says the session does not build yet); opened again, it is
  drawn the same way. **Launch** and **New mission** wait until nothing is
  red: clicked before, they open the list of what to fix.
- A component never leaves its panel. One inserted from a pin (**Insert a new
  ...** in the pin's dialog: Insert, opened on the pin's category; inserting
  wires the pin) is drawn as near above what it was added for as its panel
  lets it. A panel is sized by what is in it: components moved closer
  tighten it (below its laid-out size), moved apart grow it, nothing in it
  moving on the canvas. Lines are drawn as laid out
  until a component at one of their ends is dragged, or one is dragged onto
  them: those stretch with it while it moves, pauses included, and, once it
  is dropped, are routed again (drawn stretched until their routes are found,
  which does not hold up the page), at right angles, round the components where
  they are now (never through one, keeping clear of it), leaving and entering
  their pins as before, crossing only the frames round one of their ends and
  each of those once, and kept a lane's width off every other line and off
  the frames' edges. A line drawn only while one of its ends is pointed at is
  routed over the others, which stay where they are. A line with no room for
  that (a component dropped onto another, or over the iteration) is drawn
  dashed red. Where things were moved
  is kept per session until **Reset layout**.
- Pointed at or focused, a pin says what it is: a needs pin its dependency,
  category, what it is for and what fills it; a spare output what its component
  provides; an output which dependency of which component it fills; a key pin the keys it reads or writes and the components at the
  other end. The readers of the same keys share one pin and one line, which
  splits off to each (a dot marks where).
- Each dependency a component declares is a **needs pin** (above); what it
  provides is dragged from its spare output, the hollow circle with a plus
  after its outputs. A pin says how it is filled: wired here,
  by a role, automatically by a component of its name, or not at all (the
  session then refuses to build). There are no optional dependencies: every
  pin must be filled. The legend says what each line's look means. Key pins
  only show: what a component reads and writes is its code's.
- Dragging a spare output onto a needs pin wires them: the consumer's
  `dependency_bindings` entry names the filler. A pin takes any component
  of its category (resource, hook, step), as the framework checks a
  binding; a wire of another category is not made.
- Clicking a needs pin says what it takes and offers each component that
  fits, for this component only (`dependency_bindings`) or, for a role,
  every component (`role_bindings`); **Insert a new ...** adds one of the
  catalog's, and **Unwire** takes this component's own wiring away.
- A **role** (a declared role, or a name bound in `role_bindings`) is drawn
  as what fills it, in its category's shape (a box, a step, a hook frame)
  with a double border and a **selector** of the components that may fill
  it. A role nothing fills yet is a box of its category's look (a resource's,
  a hook's, a step's) with the red double border, in this session's panel
  above what needs it, its lines drawn into the pins of what needs it; clicked, it says what it is and what needs it, and fills
  it (`role_bindings`) with a component of the session or a new one
  inserted. One the session no longer needs is kept, faded, until unbound.
- **Delete** on a component, or **Remove from the session** in its form,
  takes its entry out and every binding naming it. A component the session
  does not write has no entry to remove.

The **Changes** window lists
the edit, each affected session's check, and saves it, every file at once or
none (by itself with auto-save on; **Save** with it off). With auto-save on it
stays closed while the edit saves (the header's **Changes** button opens it),
and opens by itself only when a save fails; with it off it opens with the
first change. **Show source** shows
the files it would write. Every save is recorded in the
[config history](config-history.md). See
[`naavik bridge`](../reference/cli.md#naavik-bridge).
