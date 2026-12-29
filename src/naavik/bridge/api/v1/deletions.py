"""Deletions (`launcher.actions.deletion`): planned, made, listed, read and
restored; a launch's gone file brought back as the launch ran it, or
followed to where it is now. Paths are the repository's, checked inside
it; a deletion or restore changes only files the editor may write
(`configs.writable_path`). Results on hosts are never touched."""

from __future__ import annotations

from datetime import datetime
from typing import Any

from fastapi import APIRouter, Request

from naavik.bridge.api.errors import ErrorProblem
from naavik.bridge.api.model import ApiModel
from naavik.bridge.api.v1.configs import _config_file, _problems, _root, history_for, writable_path
from naavik.bridge.api.v1.routing import FromDomain, domain_route
from naavik.bridge.api.v1.sessions import FileText

router = APIRouter(tags=["deletions"])

#: Who holds a launch's lock while the bridge deletes it.
HOLDER = "bridge"


class DeletionTargetsBody(ApiModel):
    """What to delete: files (the repository's paths: sessions, missions,
    shared components), launches (by ID) and campaigns (by name). A file
    goes with the launches made from it."""

    files: list[str] = []
    launches: list[str] = []
    campaigns: list[str] = []


class BlockerView(FromDomain):
    """Something not deleted that depends on what would be: a file or a
    launch (`kind`), by path or ID (`name`); `reason`: the relation by which
    it names `of` (`includes`, `runs`, `uses_project`, `installs`,
    `runs_after`, `analyses`, `trained_from`), or `running` (a launch still
    running)."""

    kind: str
    name: str
    reason: str
    of: str


class KeptResultsView(FromDomain):
    """A deleted launch's results, kept on `host` (None: not known)."""

    launch: str
    host: str | None


class DeletionPlanView(ApiModel):
    """What deleting would remove (files, and launches: those made from a
    deleted file too), what blocks it, the results kept, what to know first
    and why it cannot be done; `deletable` when nothing blocks it."""

    files: list[str]
    launches: list[str]
    blocked_by: list[BlockerView]
    kept: list[KeptResultsView]
    warnings: list[str]
    problems: list[ErrorProblem]
    deletable: bool


class DeletedFileView(FromDomain):
    """A file a deletion removed (`back`: a file is at its path again)."""

    path: str
    history: str
    back: bool


class DeletedLaunchView(FromDomain):
    """A launch a deletion removed (`back`: it is here again)."""

    launch: str
    back: bool


class DeletionView(FromDomain):
    """One deletion: when, what it said, what it removed, when it was last
    restored (None: never), and whether anything it removed is still gone."""

    id: str
    time: datetime
    summary: str
    files: list[DeletedFileView]
    launches: list[DeletedLaunchView]
    restored: datetime | None
    gone: bool


class RestorePlanView(ApiModel):
    """What restoring a deletion would write back, and why it cannot."""

    deletion: str
    files: list[str]
    launches: list[str]
    problems: list[ErrorProblem]
    restorable: bool


class BringBack(ApiModel):
    """A launch whose file is gone: its file is written back as it ran it."""

    launch: str


class BroughtBack(ApiModel):
    path: str


class FileNow(ApiModel):
    """A file launched as `launched`, gone, renamed outside naavik to `now`."""

    launched: str
    now: str


def _targets(body: DeletionTargetsBody, root):
    from naavik.launcher.actions.deletion import DeletionTargets

    return DeletionTargets(files=tuple(_config_file(path, root).relative_to(root).as_posix() for path in body.files),
                           launches=tuple(body.launches), campaigns=tuple(body.campaigns))


def _plan_view(plan, root) -> DeletionPlanView:
    return DeletionPlanView(
        files=list(plan.files), launches=list(plan.launches),
        blocked_by=[BlockerView.model_validate(item) for item in plan.blocked_by],
        kept=[KeptResultsView.model_validate(item) for item in plan.kept], warnings=list(plan.warnings),
        problems=_problems(plan.problems, root), deletable=plan.deletable)


@router.post("/deletions/plan", response_model=DeletionPlanView)
def plan_deletion(body: DeletionTargetsBody, request: Request) -> Any:
    """What deleting would remove and what blocks it; nothing is changed
    (no host is asked)."""
    from naavik.launcher.actions.deletion import plan_deletion as planned

    root = _root(request)
    return _plan_view(planned(root, _targets(body, root)), root)


@router.post("/deletions", response_model=DeletionView, status_code=201)
def delete(body: DeletionTargetsBody, request: Request) -> Any:
    """Delete as one deletion, kept in the version history (refused when
    something blocks it, the history cannot record it, or a launch is being
    changed now). Never commits."""
    from naavik.launcher.actions.deletion import delete as deleted

    root = _root(request)
    return DeletionView.model_validate(deleted(root, _targets(body, root), holder=HOLDER,
                                               may_write=lambda file: writable_path(file, root)))


@domain_route(router, "/deletions", list[DeletionView])
def list_deletions(request: Request, file: str | None = None, launch: str | None = None):
    """Every deletion, newest first; only those that removed the file `file`
    or the launch `launch`, when asked."""
    from naavik.launcher.actions.deletion import deletions

    found = deletions(_root(request))
    if file is not None:
        found = [item for item in found if any(deleted.path == file for deleted in item.files)]
    if launch is not None:
        found = [item for item in found if any(deleted.launch == launch for deleted in item.launches)]
    return found


@domain_route(router, "/deletions/{deletion}", DeletionView)
def deletion(deletion: str, request: Request):
    """One deletion."""
    from naavik.launcher.actions.deletion import deletion_named

    return deletion_named(_root(request), deletion)


@router.get("/deletions/{deletion}/files/{path:path}", response_model=FileText)
def deleted_file(deletion: str, path: str, request: Request) -> Any:
    """A file as the deletion removed it."""
    from naavik.launcher.actions.deletion import deleted_file_text

    return FileText(path=path, text=deleted_file_text(_root(request), deletion, path).decode("utf-8", "replace"))


@router.post("/deletions/{deletion}/restore/plan", response_model=RestorePlanView)
def plan_restore(deletion: str, request: Request) -> Any:
    """What restoring the deletion would write back; nothing is written."""
    from naavik.launcher.actions.deletion import plan_restore as planned

    root = _root(request)
    plan = planned(root, deletion)
    return RestorePlanView(deletion=plan.deletion, files=list(plan.files), launches=list(plan.launches),
                           problems=_problems(plan.problems, root), restorable=plan.restorable)


@router.post("/deletions/{deletion}/restore", response_model=DeletionView)
def restore(deletion: str, request: Request) -> Any:
    """Write back everything the deletion removed (refused, nothing
    written, for a path a file is at again or a launch here again)."""
    from naavik.launcher.actions.deletion import restore as restored

    root = _root(request)
    return DeletionView.model_validate(restored(root, deletion, may_write=lambda file: writable_path(file, root)))


@router.post("/launched-files/bring-back", response_model=BroughtBack, status_code=201)
def bring_back(body: BringBack, request: Request) -> Any:
    """Write the gone file a launch was launched from at its path, as the
    launch ran it (refused when a file is at that path); recorded in the
    version history. Never commits."""
    from naavik.launcher.actions.deletion import bring_back_as_launched

    root = _root(request)
    return BroughtBack(path=bring_back_as_launched(root, body.launch, history=history_for("bring back"),
                                                   may_write=lambda file: writable_path(file, root)))


@router.post("/launched-files/file-now", status_code=204)
def file_now(body: FileNow, request: Request) -> None:
    """Record that a gone file launched as `launched` is `now` (renamed
    outside naavik), so its launches follow it."""
    from naavik.launcher.actions.deletion import record_file_now

    root = _root(request)
    record_file_now(root, _config_file(body.launched, root).relative_to(root).as_posix(),
                    _config_file(body.now, root).relative_to(root).as_posix(), history=history_for("file now"))
