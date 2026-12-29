"""Config versions: the checkout's histories of saved config files
(`config_files.versions`), their differences, and undo, redo and restore.

Every route is one call of `config_files.versions`; files are named from
the repository's root, as everywhere in the API."""

from __future__ import annotations

from datetime import datetime
from typing import Any, Literal

from fastapi import APIRouter, Request

from naavik.bridge.api.model import ApiModel
from naavik.bridge.api.v1.campaigns import FileMoveView
from naavik.bridge.api.v1.configs import _root, writable_path
from naavik.bridge.api.v1.routing import FromDomain, domain_route
from naavik.config_files import versions

router = APIRouter(tags=["config versions"])

#: The histories: session files with the shared files they include, and mission files.
Kind = Literal["session-configs", "mission-files"]


class ConfigVersionView(FromDomain):
    """One recorded version (`version_tree.Version`): who recorded it
    (`origin`: canvas, editor, outside change, first recorded, undo, redo,
    restore...), what it changed, the files it wrote, what it is about, and
    the version it undoes, redoes or restores."""

    id: str
    parent: str | None
    time: datetime
    origin: str
    summary: str
    files: list[str]
    about: list[str]
    undoes: str | None = None
    redoes: str | None = None
    restores: str | None = None
    #: A mission file's version: the launches made from here that ran it (newest first).
    launches: list[str] = []


class SteppedView(ConfigVersionView):
    """What an undo or redo recorded, and the files it moved (a rename
    undone takes its file back), as a rename or move answers its own."""

    moves: list[FileMoveView]

    @classmethod
    def of(cls, version: versions.Version) -> "SteppedView":
        return cls(**ConfigVersionView.model_validate(version).model_dump(),
                   moves=[FileMoveView(source=move.from_path, destination=move.to_path) for move in version.moved])


class FileChangeView(FromDomain):
    """How one file differs (`version_tree.FileChange`)."""

    path: str
    difference: str
    before_exists: bool
    after_exists: bool


class UndoStateView(FromDomain):
    """What undo and redo of a file would do now (`versions.UndoState`)."""

    undo: ConfigVersionView | None
    redo: ConfigVersionView | None
    barrier: ConfigVersionView | None
    changed_outside: bool


class Stepping(ApiModel):
    """Undo or redo the newest change of `file` in its `kind` history."""

    kind: Kind
    file: str


class Restoring(ApiModel):
    """Write back `files` (none: those the version wrote) as `version` has them."""

    kind: Kind
    version: str
    files: list[str] | None = None


@domain_route(router, "/config-versions", list[ConfigVersionView])
def config_versions(request: Request, kind: Kind, file: str | None = None, limit: int = 100,
                    before: str | None = None) -> Any:
    """The versions of a history, newest first (those writing `file`, when
    given; at most `limit`, older than `before`, when given); a mission
    file's, each with the launches that ran it."""
    if kind == versions.MISSION_FILES and file is not None:
        from naavik.launcher.actions.missions import mission_file_history

        return mission_file_history(_root(request), file, limit=limit, before=before)
    return versions.history(_root(request), kind, file=file, limit=limit, before=before)


@domain_route(router, "/config-versions/undo-state", UndoStateView)
def undo_state(request: Request, kind: Kind, file: str) -> Any:
    """What undo and redo of `file` would do now."""
    return versions.undo_state(_root(request), kind, file)


@domain_route(router, "/config-versions/{version}/difference", list[FileChangeView])
def difference(request: Request, version: str, kind: Kind, to: str | None = None, file: str | None = None) -> Any:
    """How `to` (none: the files as they are now) differs from `version`,
    for `file` when given, else for the files `version` wrote."""
    return versions.difference(_root(request), kind, version, to=to, file=file)


@router.post("/config-versions/undo", response_model=SteppedView)
def undo(body: Stepping, request: Request) -> Any:
    """Undo the newest change of the file (every file it wrote back as it
    was before); refused when one of them changed since."""
    root = _root(request)
    return SteppedView.of(versions.undo(root, body.kind, body.file, may_write=lambda file: writable_path(file, root)))


@router.post("/config-versions/redo", response_model=SteppedView)
def redo(body: Stepping, request: Request) -> Any:
    """Redo the newest undone change of the file."""
    root = _root(request)
    return SteppedView.of(versions.redo(root, body.kind, body.file, may_write=lambda file: writable_path(file, root)))


@router.post("/config-versions/restore", response_model=ConfigVersionView | None)
def restore(body: Restoring, request: Request) -> Any:
    """Write the files back as the version has them, after recording what
    they hold now; none when they already did."""
    root = _root(request)
    return versions.restore(root, body.kind, body.version, files=body.files,
                            may_write=lambda file: writable_path(file, root))
