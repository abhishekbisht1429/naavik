"""A launch's observed state: what its host said of it, and when.

Asking a host how its launches stand (`batches.add_live_state`) is an
observation; it is kept beside the launch's receipt, in
`missions/<launch>/launch-states.jsonl` (`launch_state_store`), so the state
is known at once afterwards, by any process, without asking the host again.
An observation is written only when what was observed changed, so the store
is the launch's state history.

A launch's state is **final** once its host said every experiment ended and
none of its jobs is queued or running: no host is asked about it again. An
observation is of the jobs its receipt had then (`receipt_jobs`); a `resume`
or `extend` adds jobs, which makes the launch's last observation not final.
"""

from __future__ import annotations

import json
import os
from dataclasses import dataclass
from pathlib import Path

from naavik import events
from naavik.launcher.services.file_lock import FileLock
from naavik.launcher.services.mission_lock import mission_files_dir
from naavik.launcher.services.status import Row, has_active_jobs

STATES_FILE = "launch-states.jsonl"
_STATES_LOCK = "launch-states.lock"


@events.event_type("launch.state_observed")
@dataclass(frozen=True)
class LaunchStateObserved:
    """The launch's host said how each of its experiments and steps stands."""

    #: Each experiment's and step's row (`status.Row`, as JSON).
    rows: tuple[dict, ...]
    #: The receipt's jobs it was observed for (`receipt_jobs`).
    jobs: tuple[str, ...] = ()


@events.event_type("launch.state_not_observed")
@dataclass(frozen=True)
class LaunchStateNotObserved:
    """The launch's host was asked, and how it stands could not be read."""

    problem: str
    #: The host SSH could not reach, when that is why.
    unreachable: str | None = None
    #: The receipt's jobs it was asked about (`receipt_jobs`).
    jobs: tuple[str, ...] = ()


@dataclass(frozen=True)
class Observation:
    """A launch's last observation: the rows its host last gave (None: it
    never gave any), and why the last asking found none, when it did not."""

    rows: list[Row] | None
    #: When the rows were observed (UTC, ISO); None when there are none.
    observed_at: str | None
    #: The receipt's jobs the rows are of.
    jobs: tuple[str, ...]
    #: Why the last asking found no rows (newer than the rows); None when it did.
    problem: str | None = None
    unreachable: str | None = None


def receipt_jobs(receipt: dict) -> tuple[str, ...]:
    """The jobs a receipt records: its nodes (a `resume` or `extend` adds
    some), each with its scheduler reference."""
    nodes = receipt.get("nodes") or {}
    return tuple(sorted(f"{name}={node.get('job_ref') or ''}" for name, node in nodes.items()
                        if isinstance(node, dict)))


def launch_state_store(receipt_path: str | os.PathLike) -> events.FileStore:
    """The launch's observations (read them with `last_observation`)."""
    return events.FileStore(mission_files_dir(receipt_path) / STATES_FILE)


def last_observation(receipt_path: str | os.PathLike) -> Observation | None:
    """The launch's last observation; None when it has none."""
    if not (mission_files_dir(receipt_path) / STATES_FILE).exists():
        return None
    latest = _latest(launch_state_store(receipt_path))
    observed, missed = latest.get("launch.state_observed"), latest.get("launch.state_not_observed")
    if observed is None and missed is None:
        return None
    newer_miss = missed is not None and (observed is None or missed.key > observed.key)
    return Observation(
        rows=None if observed is None else [Row(**row) for row in observed.data["rows"]],
        observed_at=None if observed is None else observed.time,
        jobs=tuple((observed or missed).data.get("jobs") or ()),
        problem=missed.data["problem"] if newer_miss else None,
        unreachable=missed.data.get("unreachable") if newer_miss else None)


def is_final(observation: Observation | None, receipt: dict) -> bool:
    """Whether nothing more can change in the observed launch: its rows are
    of the receipt's jobs now, every experiment ended (each row from its
    record, not its queue) and none of its jobs is queued or running."""
    return (observation is not None and observation.rows is not None
            and observation.jobs == receipt_jobs(receipt)
            and not has_active_jobs(observation.rows)
            and not any(row.live or row.in_queue for row in observation.rows))


def record_observation(receipt_path: str | os.PathLike, receipt: dict, *, rows: list[Row] | None,
                       problem: str | None = None, unreachable: str | None = None) -> None:
    """Keep what asking the launch's host found: its `rows`, or (None) the
    `problem` that kept it from them. Written only when it differs from the
    launch's last observation."""
    jobs = receipt_jobs(receipt)
    if rows is not None:
        data = LaunchStateObserved(tuple(_row_json(row) for row in rows), jobs)
    else:
        data = LaunchStateNotObserved(problem or "its state could not be read", unreachable, jobs)
    folder = mission_files_dir(receipt_path)
    lock = FileLock(folder / _STATES_LOCK)
    lock.acquire({"operation": "observe"}, wait=True)
    try:
        store = events.FileStore(folder / STATES_FILE)
        if _unchanged(store, data):
            return
        writer = events.EventWriter(store)
        try:
            writer.emit(data)
        finally:
            writer.close("succeeded")
    finally:
        lock.release()


def keep_observation(receipt_path: str | os.PathLike | None, receipt: dict, *, rows: list[Row] | None,
                     problem: str | None = None, unreachable: str | None = None) -> None:
    """`record_observation`, for a launch with a receipt here (`receipt_path`
    not None), when it can be written: one not kept is found again the next
    time its host is asked."""
    if receipt_path is None:
        return
    try:
        record_observation(receipt_path, receipt, rows=rows, problem=problem, unreachable=unreachable)
    except OSError:
        pass


def _row_json(row: Row) -> dict:
    return dict(row.__dict__)


def _unchanged(store: events.FileStore, data) -> bool:
    """Whether the store's newest observation says what `data` does."""
    if not store.path or not Path(store.path).exists():
        return False
    latest = _latest(store)
    newest = max((event for event in latest.values()), key=lambda event: event.key, default=None)
    return (newest is not None and newest.type == events.type_info(data).name
            and events.decode(newest) == _decoded(data))


def _decoded(data):
    """`data` as it reads back from a store (its tuples as lists, then the type's fields)."""
    as_read = json.loads(json.dumps(data.__dict__))
    return type(data)(**as_read)


def _latest(store: events.FileStore) -> dict[str, events.Event]:
    """The store's last event of each observation type, from its summary
    (no replay) or, without one, read through."""
    names = ("launch.state_observed", "launch.state_not_observed")
    summary = store.summary()
    if summary is not None and summary.get("latest") is not None:
        return {name: events.Event.from_json(raw) for name, raw in summary["latest"].items() if name in names}
    found: dict[str, events.Event] = {}
    cursor = None
    while True:
        result = store.read(cursor, limit=1000, types=names)
        for event in result.events:
            found[event.type] = event
        if result.cursor == cursor or not result.events:
            return found
        cursor = result.cursor
