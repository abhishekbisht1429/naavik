"""A launch's records on this machine, kept in the version history when it
is deleted: its receipt, its own files (`missions/<id>/`: its states and
events) and its annotations, recorded in the `launch-records` history of
the checkout as `launches/<id>/receipt.json`, `launches/<id>/files/<path>`
and `launches/<id>/annotations.json`. Then they are removed: the receipt
first (nothing finds the launch after that), its own files next, and its
annotations get removal events. A restore writes them back and sets its
annotations again. Its results (on its host, fetched, copied checkpoints)
are never touched."""

from __future__ import annotations

import contextlib
import json
import os
import shutil
from collections.abc import Sequence
from pathlib import Path

from naavik.config_files.versions import HistoryUnavailable
from naavik.launcher.actions.annotations import annotate, annotated
from naavik.launcher.errors import PlanError, Problem, ProblemKind
from naavik.launcher.services.mission_lock import MissionLock, mission_files_dir
from naavik.version_tree import Version, VersionTree, VersionTreeError

#: The history kind of launch records (beside session configs and mission files).
LAUNCH_RECORDS = "launch-records"
#: The origins of the versions recorded here.
DELETE, RESTORE = "delete", "restore"
_LAUNCHES = "launches"
_RECEIPT = "receipt.json"
_FILES = "files"
_ANNOTATIONS = "annotations.json"


def records_tree(root: str | os.PathLike) -> VersionTree:
    """The `launch-records` history of the checkout at `root`."""
    return VersionTree.of(LAUNCH_RECORDS, os.path.realpath(root))


def records_of(receipt_path: str | os.PathLike, *, annotations_dir: Path | None = None) -> dict[str, bytes]:
    """What is kept of the launch whose receipt is at `receipt_path`, by its
    path in the history."""
    receipt = Path(receipt_path)
    launch = receipt.stem
    found = {f"{_LAUNCHES}/{launch}/{_RECEIPT}": receipt.read_bytes()}
    own = mission_files_dir(receipt)
    if own.is_dir():
        for file in sorted(own.rglob("*")):
            if file.is_file() and not file.is_symlink():
                found[f"{_LAUNCHES}/{launch}/{_FILES}/{file.relative_to(own).as_posix()}"] = file.read_bytes()
    marks = _annotations_of(json.loads(found[f"{_LAUNCHES}/{launch}/{_RECEIPT}"])["batch_id"], annotations_dir)
    if marks:
        found[f"{_LAUNCHES}/{launch}/{_ANNOTATIONS}"] = json.dumps(marks, indent=1, sort_keys=True).encode()
    return found


def launches_in(version: Version) -> tuple[str, ...]:
    """The launches whose receipt `version` wrote or removed."""
    return tuple(dict.fromkeys(_launch_of(path) for path in version.files
                               if _launch_of(path) is not None and path.endswith(f"/{_RECEIPT}")))


def record_and_remove(root: str | os.PathLike, receipt_paths: Sequence[str | os.PathLike], *, about: Sequence[str],
                      summary: str, holder: str = "cli", annotations_dir: Path | None = None) -> Version | None:
    """Record the records of the launches whose receipts are at
    `receipt_paths`, then remove them, holding each launch's lock (refused,
    `MissionLocked`, when another operation holds one), as one version about
    `about` and the launches. Refused (`HistoryUnavailable`) before
    anything is removed when the history cannot record."""
    tree = records_tree(root)
    try:
        with tree.writing(), contextlib.ExitStack() as held:
            for path in receipt_paths:
                held.enter_context(MissionLock(path, operation="delete", holder=holder))
            contents: dict[str, bytes | None] = {}
            for path in receipt_paths:
                contents.update(records_of(path, annotations_dir=annotations_dir))
            tree.record_found(contents)
            for path in receipt_paths:
                _removed(Path(path), annotations_dir)
            return tree.record(dict.fromkeys(contents), origin=DELETE, summary=summary,
                               about=[*about, *(f"launch:{Path(path).stem}" for path in receipt_paths)])
    except VersionTreeError as error:
        raise HistoryUnavailable("Nothing was deleted: the launch records' history cannot be used",
                                 [str(error)]) from error


def restore_records(root: str | os.PathLike, version: Version, launches: Sequence[str], *, receipts_dir: str,
                    about: Sequence[str], summary: str, annotations_dir: Path | None = None) -> Version | None:
    """Write back the records of `launches` as they were before `version`
    (the version that removed them), receipts in `receipts_dir`, and set
    their annotations again; recorded as a version about `about`. Refused
    (`PlanError`) for a launch whose receipt is here again."""
    back = [launch for launch in launches if os.path.lexists(os.path.join(receipts_dir, f"{launch}.json"))]
    if back:
        raise PlanError([Problem(f"the launch {launch} is here again", ProblemKind.CONFLICT) for launch in back])
    if version.parent is None:
        raise PlanError([Problem("the launch records' history has nothing before that deletion",
                                 ProblemKind.INVALID_VALUE)])
    tree = records_tree(root)
    try:
        with tree.writing():
            paths = [path for path in version.files if _launch_of(path) in launches]
            contents = tree.contents(version.parent, paths)
            for launch in launches:
                _written_back(launch, contents, receipts_dir, annotations_dir)
            return tree.record(contents, origin=RESTORE, summary=summary,
                               about=[*about, *(f"launch:{launch}" for launch in launches)], restores=version.parent)
    except VersionTreeError as error:
        raise HistoryUnavailable("Nothing was restored: the launch records' history cannot be used",
                                 [str(error)]) from error


def _launch_of(path: str) -> str | None:
    """The launch whose record is at `path` in the history."""
    parts = path.split("/")
    return parts[1] if len(parts) > 2 and parts[0] == _LAUNCHES else None


def _annotations_of(mission: str, annotations_dir: Path | None) -> list[dict]:
    return [{"target": item.target, "starred": item.starred, "tags": list(item.tags), "note": item.note}
            for item in annotated(directory=annotations_dir) if item.target.get("mission") == mission]


def _removed(receipt: Path, annotations_dir: Path | None) -> None:
    mission = json.loads(receipt.read_bytes())["batch_id"]
    marks = _annotations_of(mission, annotations_dir)
    os.remove(receipt)                                       # first: nothing finds the launch after this
    if mission_files_dir(receipt).is_dir():
        shutil.rmtree(mission_files_dir(receipt))
    for mark in marks:
        if mark["starred"]:
            annotate(mark["target"], "star", present=False, directory=annotations_dir)
        for tag in mark["tags"]:
            annotate(mark["target"], "tag", tag, present=False, directory=annotations_dir)
        if mark["note"] is not None:
            annotate(mark["target"], "note", present=False, directory=annotations_dir)


def _written_back(launch: str, contents: dict[str, bytes | None], receipts_dir: str,
                  annotations_dir: Path | None) -> None:
    receipt = Path(receipts_dir) / f"{launch}.json"
    prefix = f"{_LAUNCHES}/{launch}/"
    own = mission_files_dir(receipt)
    for path, data in contents.items():
        if data is None or not path.startswith(prefix):
            continue
        part = path[len(prefix):]
        if part.startswith(f"{_FILES}/"):
            target = own / part[len(_FILES) + 1:]
            target.parent.mkdir(parents=True, exist_ok=True)
            target.write_bytes(data)
        elif part == _ANNOTATIONS:
            for mark in json.loads(data):
                if mark["starred"]:
                    annotate(mark["target"], "star", directory=annotations_dir)
                for tag in mark["tags"]:
                    annotate(mark["target"], "tag", tag, directory=annotations_dir)
                if mark["note"] is not None:
                    annotate(mark["target"], "note", mark["note"], directory=annotations_dir)
    receipt.parent.mkdir(parents=True, exist_ok=True)
    receipt.write_bytes(contents[f"{prefix}{_RECEIPT}"])          # last: the launch is found once all is back


__all__ = ["LAUNCH_RECORDS", "launches_in", "record_and_remove", "records_of", "records_tree", "restore_records"]
