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
  | `requirements` | a requirements file a project file installs |
  | `other` | a mapping nothing recognizes or references |
  | `missing` | named by another file, not there |

  A session's facts include its `session_type`, a mission's its `name`.
  The hosts file is not in the graph: it belongs to a machine, not to the
  repository.
- **references** `source -> target`, each a verb: `includes`, `runs` (a
  mission's `base.config_file` and its recipes' `config_file(s)`),
  `uses_project`, `installs`; `at` is the key path in the source.
- **problems** as data, never raised: an unreadable file, an include cycle,
  a mission running a file that is not a session.

`affected_by(path)` is every file that reaches `path` through references,
transitively: for a fragment, the sessions that include it (directly or
through another fragment) and the missions that run them. That set is what
"shared with N sessions" counts.

The kinds are passed explicitly (`kinds=`); the launcher's
`naavik.launcher.config.config_file_kinds.REPOSITORY_KINDS` are the mission
and project kinds, recognized by the same parser `naavik launch` uses.

## The execution graph as data

`ExecutionGraph` (`naavik.components.execution_graph`) is what a session
runs: its components as nodes (`resource`, `hook`, `step`; each with what it
requires, wraps, activates, reads and writes), edges between them
(`requires`, `wraps`, `companion`, `reads`), and the order of every phase
(`setup`, `steps`, `teardown`, ...). It is made by the same code that orders
a built session, and its `text()` is the execution graph a session prints at
startup, so the text and any drawing of it cannot disagree.

There are two ways to get one:

- **built**: `Session.describe_execution_graph()`, from a constructed session.
- **planned**: `naavik.session.plan_execution_graph(config)`, from a config
  alone. Each component's class is known and its constructor does not run.
  What a class declares (its `@reads` / `@writes`, dependencies, `call_every`)
  is exact. A key a component works out only in its constructor is unknown:
  its node says why (`keys_unknown`), its `call_every` may be unknown
  (`cadence_unknown`), and a read nobody is seen to write is allowed while
  any key is unknown. `ExecutionGraph.planned` says which one you have.

The bridge plans the graph in a separate process (the project's code never
runs in the bridge), cached by the repository's code state.

## The session edit

A session edit (`naavik.config_files.session_edit`) changes one session,
and only that session's file, unless you ask for more. Each change is an
override (`{path, value}`, `{path, remove: true}`, or a whole component's
`{component, remove: true}`) with a **scope**:

| Scope | Where it is written | Whom it changes |
|---|---|---|
| `this_session` (the default) | the session's own file | this session only: its file is merged on top of its fragments, so the value always applies |
| `shared` | the fragment that sets the value now | every session sharing that fragment, and the missions running them |

```python
from naavik.config_files import session_edit

edit = session_edit.start_session_edit("configs/vit/small.yaml", changes=[
    session_edit.SessionChange({"path": "optimizer.lr", "value": 5e-4}),             # this session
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
  removing a value a fragment sets, for this session only (includes merge
  under the file; use `shared`); a shared change of a value that several
  files set; a value of this session's own that would hide a shared change.
- Comments and the text of what did not change are kept in every file
  written, as everywhere else naavik writes YAML.

## Where new files go

A [project file](../reference/mission-files.md#the-project-file) may say
where new files go:

```yaml
layout:
  sessions: configs   # the default
  missions: missions  # the default
```

`naavik.config_files.new_files.new_session_file(root, name, session_config,
session_type=...)` writes `layout.sessions/<name>.yaml`: a minimal session,
its `session_config` checked as a session checks it; an existing file is
refused. The control room's **New session** uses it.

## In the control room

The control room shows the three as a **session canvas** (`/sessions/PATH`):
the steps in a lane in the order they run, the other components above them
grouped as **Shared** (their entry comes from a fragment, with how many
sessions share it), **This session**, and **Framework defaults** (activated,
not written), and a **Session settings** node. Clicking a node opens its
form; a value of a shared component asks whether the change is for this
session only (the default) or for every session sharing it. The **Changes**
window lists the edit, each affected session's check, and saves it, every
file at once or none; **Show source** shows the files it would write. See
[`naavik bridge`](../reference/cli.md#naavik-bridge).
