"""Deleting files and launches, kept in the version history, and bringing
them back.

A deletion removes config files (sessions, missions, shared components;
a whole campaign) and launch records on this machine as one, named by its
id: every version it records, in every history it touches (session
configs, mission files, launch records), is about `deletion:<id>`. A file
goes with the launches made from it. What anything not deleted depends on
blocks it: the file-and-launch graph says what (a mission running a
session, a launch run after or analysing another), and so does a launch
still running. Its results (on its host, fetched, copied checkpoints) are
never touched.

Deletions are listed newest first (`deletions`), each as it removed
things and whether each is back; one is restored as a whole (`restore`).
A launch's file gone some other way can be brought back as the launch ran
it (`bring_back_as_launched`), or followed to where it is now when it was
renamed outside naavik (`record_file_now`)."""

from __future__ import annotations

import os
from collections.abc import Callable, Iterable, Sequence
from dataclasses import dataclass
from datetime import datetime
from pathlib import Path

from naavik.config_files import versions
from naavik.config_files.campaigns import CAMPAIGN, CAMPAIGN_FILE, campaign_contents
from naavik.config_files.deletion import (
    DELETE,
    DELETIONS,
    delete_files,
    deletion_name,
    deletion_of,
    new_deletion_id,
    restore_files,
)
from naavik.config_files.graph import FRAGMENT, MISSION, OTHER, SESSION, read_config_file_graph
from naavik.graphs import joined_id_parts
from naavik.launcher.actions.file_and_launch_graph import (
    FILES,
    LAUNCHED_FROM,
    file_and_launch_graph,
    file_node,
    launch_node,
)
from naavik.launcher.config.config_file_kinds import REPOSITORY_KINDS
from naavik.launcher.errors import Location, PlanError, Problem, ProblemKind
from naavik.launcher.services.batches import BatchView, fill_last_observations, load_receipts
from naavik.launcher.services.launch_graph import LAUNCH
from naavik.launcher.services.launch_records import launches_in, record_and_remove, records_tree, restore_records
from naavik.launcher.services.receipt import default_receipts_dir
from naavik.version_tree import Move, Version

#: The kinds of config file that may be deleted on their own (a campaign file only with its campaign).
DELETABLE_KINDS = (SESSION, MISSION, FRAGMENT, OTHER)
#: Why something not deleted blocks a deletion, besides the relation by which it names what would be
#: deleted (`includes`, `runs`, `uses_project`, `installs`, `runs_after`, `analyses`): a launch still running.
RUNNING = "running"


@dataclass(frozen=True)
class DeletionTargets:
    """What is asked to be deleted: files (paths from the repository's
    root), launches (by ID) and campaigns (by name)."""

    files: tuple[str, ...] = ()
    launches: tuple[str, ...] = ()
    campaigns: tuple[str, ...] = ()


@dataclass(frozen=True)
class Blocker:
    """Something that is not deleted and depends on what would be: a file
    (`kind` "file", by path) or a launch (`kind` "launch", by ID); `reason`:
    the relation by which it names `of` (what would be deleted), or
    `RUNNING` for a launch that would be deleted and is still running."""

    kind: str
    name: str
    reason: str
    of: str


@dataclass(frozen=True)
class KeptResults:
    """A deleted launch's results, which are kept: on `host` (the host it
    was launched on; None when its receipt does not say)."""

    launch: str
    host: str | None


@dataclass(frozen=True)
class DeletionPlan:
    """What deleting the targets would remove (`files`, `launches`: those
    made from a deleted file too), what blocks it, the results kept, what to
    know first (`warnings`) and why it cannot be done (`problems`)."""

    files: tuple[str, ...]
    launches: tuple[str, ...]
    blocked_by: tuple[Blocker, ...]
    kept: tuple[KeptResults, ...]
    warnings: tuple[str, ...]
    problems: tuple[Problem, ...]

    @property
    def deletable(self) -> bool:
        return bool(self.files or self.launches) and not self.blocked_by and not self.problems


@dataclass(frozen=True)
class DeletedFile:
    """A file a deletion removed: from the history of `history` (its kind),
    by `version` (whose parent holds it as deleted); `back`: a file is at
    its path now."""

    path: str
    history: str
    version: str
    back: bool


@dataclass(frozen=True)
class DeletedLaunch:
    """A launch a deletion removed; `back`: its receipt is here again."""

    launch: str
    back: bool


@dataclass(frozen=True)
class Deletion:
    """One deletion: its `id`, when, what it said (`summary`), the files and
    launches it removed, and when it was last restored (None: it was not;
    whether each is here now is its `back`)."""

    id: str
    time: datetime
    summary: str
    files: tuple[DeletedFile, ...]
    launches: tuple[DeletedLaunch, ...]
    restored: datetime | None = None

    @property
    def gone(self) -> bool:
        """Whether anything it removed is still gone."""
        return any(not item.back for item in (*self.files, *self.launches))


@dataclass(frozen=True)
class RestorePlan:
    """What restoring a deletion would write back, and why it cannot."""

    deletion: str
    files: tuple[str, ...]
    launches: tuple[str, ...]
    problems: tuple[Problem, ...]

    @property
    def restorable(self) -> bool:
        return bool(self.files or self.launches) and not self.problems


# -- deleting ------------------------------------------------------------------------------------------------


def plan_deletion(root: str | os.PathLike, targets: DeletionTargets, *,
                  receipts_dir: str | None = None) -> DeletionPlan:
    """What deleting `targets` from the repository at `root` would remove,
    read from the file-and-launch graph and the receipts here (no host is
    asked). Nothing is changed."""
    files_graph = read_config_file_graph(root, REPOSITORY_KINDS)
    views = load_receipts(receipts_dir or default_receipts_dir())
    fill_last_observations(views)
    graph = file_and_launch_graph(root, files_graph, views)
    problems: list[Problem] = []
    files: dict[str, None] = {}
    for path in targets.files:
        found = files_graph.file(path)
        if found is None or found.kind not in DELETABLE_KINDS:
            what = "no config file" if found is None or found.kind == "missing" else f"a {found.kind} file"
            problems.append(Problem(f"{path} is {what}: sessions, missions and shared components are deleted",
                                    ProblemKind.INVALID_VALUE, Location(file=path)))
        else:
            files[path] = None
    for name in targets.campaigns:
        contents = next((item for item in campaign_contents(root, graph=files_graph) if item.campaign.name == name),
                        None)
        if contents is None:
            problems.append(Problem(f"there is no campaign {name}", ProblemKind.MISSING_REFERENCE))
            continue
        files.update(dict.fromkeys((*contents.sessions, *contents.missions, *contents.shared_components,
                                    f"{contents.campaign.folder}/{CAMPAIGN_FILE}")))
    launches: dict[str, None] = {}
    for launch in targets.launches:
        if launch_node(launch) not in graph or graph.node(launch_node(launch)).kind != LAUNCH:
            problems.append(Problem(f"there is no launch {launch} of this repository on this machine",
                                    ProblemKind.MISSING_REFERENCE))
        else:
            launches[launch] = None
    for path in files:
        if file_node(path) in graph:
            for edge in graph.in_edges(file_node(path), [LAUNCHED_FROM]):
                launches[joined_id_parts(edge.source)[1]] = None
    deleted = {*(file_node(path) for path in files), *(launch_node(launch) for launch in launches)}
    blocked: list[Blocker] = []
    for node in sorted(deleted):
        if node not in graph:
            continue
        for edge in graph.in_edges(node):
            if edge.source not in deleted:
                namespace, name = joined_id_parts(edge.source)
                blocked.append(Blocker("file" if namespace == FILES else "launch", name, edge.relation,
                                       joined_id_parts(node)[1]))
    views_of = {launch: graph.node(launch_node(launch)).data for launch in launches}
    warnings: list[str] = []
    for launch, view in views_of.items():
        if view.active:
            blocked.append(Blocker("launch", launch, RUNNING, launch))
        elif view.active is None:
            warnings.append(f"{launch} was not seen to end here: if it still runs on its host, it runs on "
                            "(cancel it first to stop it)")
    kept = tuple(KeptResults(launch, view.launched_with_host) for launch, view in views_of.items())
    return DeletionPlan(tuple(files), tuple(launches), tuple(blocked), kept, tuple(warnings), tuple(problems))


def delete(root: str | os.PathLike, targets: DeletionTargets, *, receipts_dir: str | None = None,
           may_write: Callable[[str], None] | None = None, holder: str = "cli",
           annotations_dir: Path | None = None) -> Deletion:
    """Delete `targets` as one deletion, after planning it again: refused
    (`PlanError`, nothing removed) unless it is deletable. The launch
    records first, then the files (put back if the files cannot be)."""
    plan = plan_deletion(root, targets, receipts_dir=receipts_dir)
    if not plan.deletable:
        raise PlanError([*plan.problems, *(_blocking(item) for item in plan.blocked_by)]
                        or [Problem("nothing to delete", ProblemKind.INVALID_VALUE)])
    receipts = receipts_dir or default_receipts_dir()
    base = os.path.realpath(root)
    if may_write is not None:
        for path in plan.files:
            may_write(os.path.join(base, path))
    deletion = new_deletion_id()
    about = [deletion_name(deletion), DELETIONS]
    summary = _summary("delete", plan.files, plan.launches)
    removed = None
    if plan.launches:
        removed = record_and_remove(root, [os.path.join(receipts, f"{launch}.json") for launch in plan.launches],
                                    about=about, summary=summary, holder=holder, annotations_dir=annotations_dir)
    try:
        if plan.files:
            by_history: dict[str, list[str]] = {}
            files_graph = read_config_file_graph(root, REPOSITORY_KINDS)
            for path in plan.files:
                by_history.setdefault(_history_kind(files_graph.file(path).kind), []).append(path)
            delete_files(root, by_history, deletion=deletion, summary=summary, may_write=may_write)
    except BaseException:
        if removed is not None:      # the launches go back: nothing is half deleted
            restore_records(root, removed, plan.launches, receipts_dir=receipts, about=about,
                            summary=f"put back: {summary}", annotations_dir=annotations_dir)
        raise
    return deletion_named(root, deletion, receipts_dir=receipts_dir)


# -- listing -------------------------------------------------------------------------------------------------


def deletions(root: str | os.PathLike, *, receipts_dir: str | None = None) -> list[Deletion]:
    """Every deletion recorded in the histories of the checkout at `root`,
    newest first."""
    receipts = receipts_dir or default_receipts_dir()
    base = os.path.realpath(root)
    found: dict[str, dict] = {}
    for kind, tree in _histories(root):
        for version in tree.about([DELETIONS]):
            deletion = deletion_of(version)
            if deletion is None:
                continue
            entry = found.setdefault(deletion, {"time": None, "summary": "", "files": [], "launches": [],
                                                "restored": None})
            if version.origin == DELETE:
                if entry["time"] is None or version.time < entry["time"]:
                    entry["time"], entry["summary"] = version.time, version.summary
                if kind is None:
                    entry["launches"] += [DeletedLaunch(launch, os.path.lexists(os.path.join(receipts, f"{launch}.json")))
                                          for launch in launches_in(version)]
                else:
                    entry["files"] += [DeletedFile(path, kind, version.id, os.path.lexists(os.path.join(base, path)))
                                       for path in version.files]
            elif version.origin == versions.RESTORE and (entry["restored"] is None or version.time > entry["restored"]):
                entry["restored"] = version.time
    listed = [Deletion(deletion, entry["time"], entry["summary"], tuple(sorted(entry["files"], key=lambda f: f.path)),
                       tuple(entry["launches"]), entry["restored"])
              for deletion, entry in found.items() if entry["time"] is not None]
    return sorted(listed, key=lambda item: (item.time, item.id), reverse=True)


def deletion_named(root: str | os.PathLike, deletion: str, *, receipts_dir: str | None = None) -> Deletion:
    """The deletion `deletion` (`PlanError` when there is none)."""
    found = next((item for item in deletions(root, receipts_dir=receipts_dir) if item.id == deletion), None)
    if found is None:
        raise PlanError([Problem(f"there is no deletion {deletion}", ProblemKind.MISSING_REFERENCE)])
    return found


def deleted_file_text(root: str | os.PathLike, deletion: str, path: str) -> bytes:
    """The file `path` as the deletion `deletion` removed it."""
    item = next((file for file in deletion_named(root, deletion).files if file.path == path), None)
    if item is None:
        raise PlanError([Problem(f"the deletion {deletion} removed no file {path}", ProblemKind.MISSING_REFERENCE)])
    version = versions.tree_of(root, item.history).version(item.version)
    return versions.content(root, item.history, version.parent, path)


# -- restoring -----------------------------------------------------------------------------------------------


def plan_restore(root: str | os.PathLike, deletion: str, *, receipts_dir: str | None = None) -> RestorePlan:
    """What restoring the deletion `deletion` would write back; refused for
    a path a file is at now and a launch here again."""
    found = deletion_named(root, deletion, receipts_dir=receipts_dir)
    problems = [Problem(f"{item.path} is a file again: rename or delete that one first", ProblemKind.CONFLICT,
                        Location(file=item.path)) for item in found.files if item.back]
    problems += [Problem(f"the launch {item.launch} is here again", ProblemKind.CONFLICT)
                 for item in found.launches if item.back]
    return RestorePlan(deletion, tuple(item.path for item in found.files),
                       tuple(item.launch for item in found.launches), tuple(problems))


def restore(root: str | os.PathLike, deletion: str, *, receipts_dir: str | None = None,
            may_write: Callable[[str], None] | None = None, annotations_dir: Path | None = None) -> Deletion:
    """Write back everything the deletion `deletion` removed, as it was
    (files first, then launch records), recorded as versions about it (so a
    restore of a file can be undone). Refused (`PlanError`, nothing
    written) unless `plan_restore` finds it restorable."""
    plan = plan_restore(root, deletion, receipts_dir=receipts_dir)
    if not plan.restorable:
        raise PlanError(list(plan.problems) or [Problem(f"the deletion {deletion} removed nothing",
                                                        ProblemKind.INVALID_VALUE)])
    found = deletion_named(root, deletion, receipts_dir=receipts_dir)
    summary = f"restore deletion {deletion}: {found.summary}"
    for (kind, version), files in _by_version(found.files).items():
        restore_files(root, kind, versions.tree_of(root, kind).version(version), files, deletion=deletion,
                      summary=summary, may_write=may_write)
    if found.launches:
        tree = records_tree(root)
        removing = next(version for version in tree.about([deletion_name(deletion)]) if version.origin == DELETE)
        restore_records(root, removing, plan.launches, receipts_dir=receipts_dir or default_receipts_dir(),
                        about=[deletion_name(deletion), DELETIONS], summary=summary, annotations_dir=annotations_dir)
    return deletion_named(root, deletion, receipts_dir=receipts_dir)


# -- a launch's file gone some other way ---------------------------------------------------------------------


def bring_back_as_launched(root: str | os.PathLike, launch: str, *, receipts_dir: str | None = None,
                           history: versions.History | None = None,
                           may_write: Callable[[str], None] | None = None) -> str:
    """Write the file `launch` was launched from at its path, as the launch
    ran it (read from Git at its commit); refused (`PlanError`) when a file
    is at that path, or the text cannot be read. Returns the path."""
    from naavik.launcher.services.mission_file_versions import launched_file

    view = _view(launch, receipts_dir)
    content = launched_file(view.receipt)
    if content.path is None or content.text is None:
        raise PlanError([Problem(f"the file {launch} was launched from cannot be read: {content.problem}",
                                 ProblemKind.MISSING_REFERENCE)])
    base = os.path.realpath(root)
    target = os.path.join(base, content.path)
    if os.path.lexists(target):
        raise PlanError([Problem(f"{content.path} is a file: rename or delete that one first", ProblemKind.CONFLICT,
                                 Location(file=content.path))])
    if may_write is not None:
        may_write(target)
    from naavik.config_files import writing

    kind = versions.SESSION_CONFIGS if content.generated_from is not None else versions.MISSION_FILES
    with versions.recording(base, kind, [content.path], history, summary=f"brought back as {launch} ran it"):
        made = writing.make_folders(os.path.dirname(target))
        try:
            writing.replace_files({target: (content.text.encode("utf-8"), None)})
        except BaseException:
            writing.remove_empty_folders(made)
            raise
    return content.path


def record_file_now(root: str | os.PathLike, launched: str, now: str, *,
                    history: versions.History) -> Version | None:
    """Record that the file launched as `launched` (gone) is `now` (renamed
    outside naavik), so its launches follow it: a version whose only change
    is that move. Refused (`PlanError`) unless `launched` is gone and `now`
    is a config file."""
    files_graph = read_config_file_graph(root, REPOSITORY_KINDS)
    now_file = files_graph.file(now)
    problems = []
    if os.path.lexists(os.path.join(os.path.realpath(root), launched)):
        problems.append(Problem(f"{launched} is still there", ProblemKind.CONFLICT, Location(file=launched)))
    if now_file is None or now_file.kind == "missing":
        problems.append(Problem(f"{now} is no config file of the repository", ProblemKind.MISSING_REFERENCE,
                                Location(file=now)))
    if problems:
        raise PlanError(problems)
    with versions.recording(root, _history_kind(now_file.kind), [], history, about=[now],
                            summary=f"{launched} is now {now}", moved=[Move(launched, now)]):
        pass
    return history.version


# -- helpers -------------------------------------------------------------------------------------------------


def _history_kind(file_kind: str) -> str:
    return versions.MISSION_FILES if file_kind in (MISSION, CAMPAIGN) else versions.SESSION_CONFIGS


def _histories(root) -> Iterable[tuple[str | None, object]]:
    """Each history a deletion records in (kind None: the launch records)."""
    for kind in versions.KINDS:
        yield kind, versions.tree_of(root, kind)
    yield None, records_tree(root)


def _by_version(files: Sequence[DeletedFile]) -> dict[tuple[str, str], list[str]]:
    grouped: dict[tuple[str, str], list[str]] = {}
    for item in files:
        grouped.setdefault((item.history, item.version), []).append(item.path)
    return grouped


def _blocking(blocker: Blocker) -> Problem:
    if blocker.reason == RUNNING:
        return Problem(f"the launch {blocker.name} is still running", ProblemKind.CONFLICT)
    return Problem(f"{blocker.name} {blocker.reason} {blocker.of}: delete them together, or change it first",
                   ProblemKind.CONFLICT)


def _summary(verb: str, files: Sequence[str], launches: Sequence[str]) -> str:
    parts = [*files[:3], *([f"{len(files) - 3} more files"] if len(files) > 3 else [])]
    if launches:
        parts.append(f"{len(launches)} launch{'es' if len(launches) > 1 else ''}")
    return f"{verb} " + ", ".join(parts)


def _view(launch: str, receipts_dir: str | None) -> BatchView:
    view = next((item for item in load_receipts(receipts_dir or default_receipts_dir())
                 if item.receipt_path and Path(item.receipt_path).stem == launch), None)
    if view is None:
        raise PlanError([Problem(f"there is no launch {launch} on this machine", ProblemKind.MISSING_REFERENCE)])
    return view


__all__ = ["DELETABLE_KINDS", "RUNNING", "Blocker", "DeletedFile", "DeletedLaunch", "Deletion", "DeletionPlan",
           "DeletionTargets", "KeptResults", "RestorePlan", "bring_back_as_launched", "delete", "deleted_file_text",
           "deletion_named", "deletions", "plan_deletion", "plan_restore", "record_file_now", "restore"]
