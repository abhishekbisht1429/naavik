"""Annotations: stars, tags and a note on a mission, one of its
experiments, or a run, kept on this machine apart from what they are about
(records stay write-once).

They are an event store (`naavik.events`), `$XDG_STATE_HOME/naavik/
annotations/events.jsonl`, read by folding: each `AnnotationChanged` sets
or removes one annotation, and the latest for (target, kind, value) wins. A
target has at most one note: setting one replaces it. The CLI and the
bridge both write it, one at a time, each write holding the store's file
lock (`services.file_lock`)."""

from __future__ import annotations

from dataclasses import dataclass, field
from pathlib import Path
from typing import Any

from naavik import events
from naavik.launcher.errors import HpcError
from naavik.launcher.services.file_lock import FileLock

#: The kinds of annotation: a star (no value), a tag (its text), a note (its text).
KINDS = ("star", "tag", "note")
EVENTS_FILE = "events.jsonl"
LOCK_FILE = "lock"


@events.event_type("annotation.changed")
@dataclass(frozen=True)
class AnnotationChanged:
    """One annotation set (`present`) or removed on `target`."""

    #: {"mission"}, {"mission", "experiment"} or {"run"}.
    target: dict
    kind: str
    #: The tag or the note's text; None for a star.
    value: str | None
    present: bool


@dataclass(frozen=True)
class Annotations:
    """What a target has: a star, its tags (sorted), its note."""

    target: dict
    starred: bool = False
    tags: tuple[str, ...] = ()
    note: str | None = None
    #: When it last changed (the latest event's time, UTC).
    changed: str | None = None


@dataclass
class _Folded:
    starred: bool = False
    tags: set = field(default_factory=set)
    note: str | None = None
    changed: str | None = None


def annotations_dir() -> Path:
    from naavik.paths import app_dir

    return app_dir("state") / "annotations"


def target_of(*, mission: str | None = None, experiment: str | None = None, run: str | None = None) -> dict:
    """The target named, checked: a mission (by id), one of its experiments,
    or a run (by run id). HpcError when it names none of them or a malformed one."""
    from naavik.launcher.names import check_mission_id, check_name
    from naavik.runs.ids import is_run_id

    if run is not None:
        if mission is not None or experiment is not None:
            raise HpcError("a run is annotated by its run id alone")
        if not is_run_id(run):
            raise HpcError(f"{run!r} is not a run id")
        return {"run": run}
    if mission is None:
        raise HpcError("an annotation is on a mission, one of its experiments, or a run")
    if problem := check_mission_id(mission, "the mission"):
        raise HpcError(problem)
    if experiment is None:
        return {"mission": mission}
    if not experiment or any(check_name(part, "an experiment name") for part in experiment.split("/")):
        raise HpcError(f"{experiment!r} is not an experiment name (such as run/seeds/000)")
    return {"mission": mission, "experiment": experiment}


def annotate(target: dict, kind: str, value: str | None = None, *, present: bool = True,
             directory: Path | None = None) -> Annotations:
    """Set (`present`) or remove one annotation on `target` (from `target_of`)
    and return what the target has now. A star takes no value; a tag and a
    note take text (removing the note needs none). HpcError when it does not
    read."""
    if set(target) not in ({"mission"}, {"mission", "experiment"}, {"run"}):
        raise HpcError(f"{target!r} is not an annotation target (use target_of)")
    if kind not in KINDS:
        raise HpcError(f"an annotation is one of {', '.join(KINDS)}; got {kind!r}")
    if kind == "star":
        if value is not None:
            raise HpcError("a star takes no value")
    elif kind == "tag":
        if not isinstance(value, str) or not value.strip() or value != value.strip() or "\n" in value:
            raise HpcError(f"a tag is a word or words on one line, without surrounding spaces; got {value!r}")
    elif present:
        if not isinstance(value, str) or not value.strip():
            raise HpcError("a note needs its text")
    else:
        value = None                                  # the note is removed, whatever it said
    folder = directory if directory is not None else annotations_dir()
    lock = FileLock(folder / LOCK_FILE)
    lock.acquire({"operation": "annotate"}, wait=True)
    try:
        writer = events.EventWriter(events.FileStore(folder / EVENTS_FILE))
        try:
            writer.emit(AnnotationChanged(dict(target), kind, value, present))
        finally:
            writer.close("succeeded")
    finally:
        lock.release()
    return next(item for item in annotated(directory=folder, include_empty=True) if item.target == target)


def annotated(*, starred: bool = False, tag: str | None = None, directory: Path | None = None,
              include_empty: bool = False) -> list[Annotations]:
    """Every annotated target, in the order each was first annotated; only
    those starred (`starred`) or tagged `tag`, when asked. A target left
    with nothing is listed only with `include_empty`."""
    folder = directory if directory is not None else annotations_dir()
    store = folder / EVENTS_FILE
    folded: dict[str, tuple[dict, _Folded]] = {}
    if store.is_file():
        import json

        reader = events.EventReader(events.FileStore(store))
        cursor = None
        while (result := reader.read(cursor)).events:
            cursor = result.cursor
            for event in result.events:
                if event.type != "annotation.changed":
                    continue
                change: dict[str, Any] = event.data
                key = json.dumps(change["target"], sort_keys=True)
                _, state = folded.setdefault(key, (change["target"], _Folded()))
                state.changed = event.time
                if change["kind"] == "star":
                    state.starred = change["present"]
                elif change["kind"] == "tag":
                    (state.tags.add if change["present"] else state.tags.discard)(change["value"])
                else:
                    state.note = change["value"] if change["present"] else None
    found = []
    for target, state in folded.values():
        item = Annotations(target, state.starred, tuple(sorted(state.tags)), state.note, state.changed)
        if not include_empty and not (item.starred or item.tags or item.note):
            continue
        if (starred and not item.starred) or (tag is not None and tag not in item.tags):
            continue
        found.append(item)
    return found


__all__ = ["AnnotationChanged", "Annotations", "KINDS", "annotate", "annotated", "annotations_dir", "target_of"]
