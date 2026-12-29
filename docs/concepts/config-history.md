# Config history: saved versions, undo, redo and restore

[← Docs](../README.md) · [Project README](../../README.md)

Every time naavik saves a config file, it records the save as a **version**
in the checkout's **config history**. The control room's canvases save as you
change them (auto-save). Undo and Redo reach changes you saved before a
reload or a restart. **History** lists every version, shows what each one
changed, and restores any of them. This page describes what is recorded,
where it is kept, and how undo follows it.

## What is recorded

A checkout has two histories, one per kind of file:

| History | Files | Saved by |
|---|---|---|
| `session-configs` | session files and the shared component files they include | the session canvas (`canvas`), a shared file's canvas (`shared canvas`), the configuration editor (`editor`), new sessions, campaigns and shared components, moves into a campaign and shared-file moves, the `naavik campaign` commands (`command line`) |
| `mission-files` | mission files | the mission editor (`mission editor`), new mission files |

Each version records:

- when it was made;
- who made it (its **origin**: the words in brackets above, or `undo`, `redo`, `restore`);
- a one-line summary of what it changed;
- the files it wrote or removed;
- what it is **about**.

A canvas save is about its session, also when it only wrote a shared file
that the session includes. So the session's Undo finds the save, and other
sessions' Undo does not.

A summary names everything a save reaches. For example,
`set optimizer.lr (shared) (also changes 2 other sessions)`.

Each save works in three steps:

1. Before writing, naavik records the files as they are on disk.
   - A file it has never recorded is recorded as `first recorded`.
   - A file that changed since its last version (an edit in your text
     editor, a `git checkout`) is recorded as an `outside change`.
2. Naavik writes the files, all of them or none.
3. Naavik records what it wrote.

If the history cannot record the files before the save, **nothing is
written**. The save says so (`history_unavailable`). The control room then
offers **Save without history**, which writes the files and records nothing.

If the history cannot record what was written, the files stay written and
the save reports the problem (`history_problem`). The next save records
them.

A save that changes nothing records nothing. Python code that saves without
passing a `History` records nothing either.

## Where it lives

The history is kept in naavik's own state folder, never in your repository:
`$XDG_STATE_HOME/naavik/version-trees/<history>/<checkout>/`. The state
folder defaults to `~/.local/state/naavik/version-trees/…`. Each checkout
of a repository has its own history. The checkout's folder name comes from
its resolved path.

Naavik uses Git as a tool here. Each history folder is an ordinary Git
repository that holds copies of the recorded files, and each version is one
of its commits. Your project's Git is never involved:

- No branch, ref, stash or commit is added to your repository.
- `git status` and `git log` in your repository show nothing new.
- Git variables set in your shell (`GIT_DIR`, `GIT_WORK_TREE`,
  `GIT_INDEX_FILE` …), your Git configuration, your hooks and commit
  signing are all ignored.

Git is not part of the interface: the module that keeps the history,
`naavik.version_tree`, writes its rules (what counts as a change, undo,
redo, outside changes) once on a store interface, and the Git store is one
implementation of it. Another store passing the same conformance suite
could replace it without anything else changing. If `git` cannot be run, the history is unavailable, as described
above.

Only one save records at a time: a lock in the history folder makes the
bridge, the CLI and other processes take turns. The bridge packs the
histories (Git's `gc`) in the background when it starts, never while
saving. A long-running process also packs them every 1000 versions.

## Undo, redo and restore

Undo and redo of a file follow the versions about it, oldest first:

- A new version goes on the undo stack and clears the redo stack.
- An `undo` version moves the change it undoes to the redo stack.
- A `redo` version moves it back.

The stacks are worked out from the history each time, so they survive
reloads and restarts. Undo and redo are recorded as versions too, so the
history only grows and nothing is lost.

- **Undo** writes back every file the change wrote, as it was before the
  change. A file that was new is removed again. All files are written or
  none.
- Undo is **refused when a file changed since** the change it would undo
  (a `conflict`). The refusal names what changed the file: another session's
  save of the same shared file, say, or an edit outside naavik. Undo never
  writes over such a change. Restore an earlier version from History
  instead.
- An `outside change` stops undo: the file holds an edit naavik did not
  make, and undoing past it would lose that edit. A file's first recording
  never stops undo.
- **Restore** writes the files back as a version had them. It records first
  what they hold now, so a restore is itself a version that can be undone.

## In the control room

- **Auto-save.** The session canvas and a shared file's canvas save a change
  by themselves once its check is back and it can be saved.
  - One save runs at a time. Changes made meanwhile wait for the next save.
  - The header says **Saving…**, **Saved** (with how many other sessions the
    save also changed), or **Not saved**.
  - A refused save (a file changed since, say) pauses auto-save on that page
    until **Retry** succeeds or the changes are discarded.
  - The header's **Auto-save** switch, remembered by the browser, turns it
    off. Changes then wait in **Changes** until you press **Save**, as
    before. Saves are recorded either way.
- **Undo / Redo** (the header's buttons, or Ctrl+Z and Ctrl+Shift+Z /
  Ctrl+Y).
  - Unsaved changes, and moves of cards, are undone in memory first.
  - After them come the saved changes about the page's file, through the
    history. This also works after a reload.
  - The tooltip says what an undo would do (`Undo: set optimizer.lr`), or
    that the file changed outside naavik.
  - A refused undo says why.
- **History** opens a drawer from the session canvas, a shared file's
  canvas, the configuration editor and a mission's page. It lists the
  file's versions, newest first, with their origin and summary.
  - A burst of auto-saves minutes apart is folded into one row.
  - **Its change** shows what a version changed. **Compare with now** shows
    how the version differs from the file as it is now.
  - **Restore** writes the version back. It waits while the page has
    unsaved changes.
  - A mission file's versions are marked with the launches that ran the
    file as that version has it.

## From Python and the bridge

```python
from naavik.config_files import versions
from naavik.config_files.session_edit import save_session_edit

history = versions.History(origin="my script")
save_session_edit(edit, root=".", history=history)
history.version        # the version recorded (None: nothing changed)
history.problem        # why it was saved but not recorded, or None

versions.history(".", versions.SESSION_CONFIGS, file="configs/a.yaml", limit=20)
versions.undo_state(".", versions.SESSION_CONFIGS, "configs/a.yaml")   # undo, redo, barrier, changed_outside
versions.undo(".", versions.SESSION_CONFIGS, "configs/a.yaml")
versions.restore(".", versions.SESSION_CONFIGS, version_id)
```

The bridge serves the same functions:

| Route | Does |
|---|---|
| `GET /api/v1/config-versions?kind&file&limit&before` | List versions, newest first |
| `GET /api/v1/config-versions/{id}/difference?kind&to&file` | Show differences between versions, or with the files now |
| `GET /api/v1/config-versions/undo-state?kind&file` | Say what undo and redo would do now |
| `POST /api/v1/config-versions/undo`, `…/redo` with `{kind, file}` | Undo or redo; the answer says the files it moved (`moves`) |
| `POST /api/v1/config-versions/restore` with `{kind, version, files}` | Restore a version |

Every save route takes `without_history` and answers `version` and
`history_problem`. See the [API summary](../reference/api.md).
