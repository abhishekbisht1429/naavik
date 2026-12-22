"""A session's metrics from its event store: the `session.metrics` events
`data_recorder.scalars` emits, as the scalars reporting compares.

Tags are named as `tensorboard_summaries` names them, so a metric keeps
its name whichever of the two recorded it: `optimizer/lr/group_<i>`,
`optimizer/grad_norm`, `optimizer/last_loss`, `optimizer/completed_steps`,
and each recorded value by its name (a mapping's entries as `name/key`).

The store is read through `naavik.events`, so whatever `EventFileFormat`
it is written in, it is read here.
"""

from __future__ import annotations

import os
import threading
from collections import OrderedDict
from dataclasses import dataclass, field
from datetime import datetime

from naavik.events import Cursor
from naavik.reporting.events import REMEMBERED_POINTS, Point
from naavik.session.session_events import SESSION_EVENTS_FILE, session_event_store

#: The event `data_recorder.scalars` emits (`SessionMetrics`).
METRICS_EVENT = "session.metrics"
#: How many events one read of the store asks for.
_BATCH = 1000


@dataclass
class EventStoreMetrics:
    """What a session's `session.metrics` events recorded."""

    #: Every tag, sorted by step; a step recorded again by a later writer
    #: (a resume) holds the later value.
    scalars: dict[str, list[Point]]
    #: Points a later writer recorded again, per tag.
    rewritten: dict[str, int]
    #: The writers (launches) that recorded: epoch -> (first wall time, points).
    launches: dict[int, tuple[float, int]] = field(default_factory=dict)
    problems: list[str] = field(default_factory=list)


def tagged_values(data: dict) -> list[tuple[str, float]]:
    """The values of one `session.metrics` event (its `data`), by the tags
    `tensorboard_summaries` gives them."""
    pairs = [(f"optimizer/lr/group_{index}", lr) for index, lr in enumerate(data.get("lrs") or ())]
    for key, tag in (("grad_norm", "optimizer/grad_norm"), ("loss", "optimizer/last_loss"),
                     ("completed_steps", "optimizer/completed_steps")):
        if data.get(key) is not None:
            pairs.append((tag, data[key]))
    pairs.extend((data.get("values") or {}).items())
    return [(tag, float(value)) for tag, value in pairs if value is not None]


@dataclass
class _Folded:
    """A session's `session.metrics` events read so far, and where reading
    stopped (`cursor`): what a later read continues from."""

    cursor: Cursor | None = None
    by_step: dict[str, dict[int, Point]] = field(default_factory=dict)
    written_by: dict[str, dict[int, int]] = field(default_factory=dict)
    rewritten: dict[str, int] = field(default_factory=dict)
    launches: dict[int, tuple[float, int]] = field(default_factory=dict)
    problems: list[str] = field(default_factory=list)
    #: How many points `by_step` holds, counted as they are added.
    points: int = 0
    #: `by_step` with each tag's points sorted by step, made when first asked after an event was added.
    _sorted: dict[str, list[Point]] | None = None

    def scalars(self) -> dict[str, list[Point]]:
        """Every tag's points, sorted by step (each caller its own lists)."""
        if self._sorted is None:
            self._sorted = {tag: [points[step] for step in sorted(points)]
                            for tag, points in sorted(self.by_step.items())}
        return {tag: list(points) for tag, points in self._sorted.items()}

    def add(self, event) -> None:
        try:
            step = int(event.data["iteration"])
            pairs = tagged_values(event.data)
            wall_time = datetime.fromisoformat(event.time).timestamp()
        except (KeyError, TypeError, ValueError) as error:
            self.problems.append(f"{SESSION_EVENTS_FILE}: a {METRICS_EVENT} event (seq {event.seq}) "
                                 f"cannot be read ({error!r}); left out")
            return
        first, count = self.launches.get(event.epoch, (wall_time, 0))
        self.launches[event.epoch] = (first, count + len(pairs))
        for tag, value in pairs:
            writers = self.written_by.setdefault(tag, {})
            previous = writers.get(step)
            if previous == event.epoch:
                self.problems.append(f"{SESSION_EVENTS_FILE}: {tag} is recorded twice at step {step} "
                                     "by one writer; the later value is used")
            elif previous is not None:
                self.rewritten[tag] = self.rewritten.get(tag, 0) + 1
            writers[step] = event.epoch
            points = self.by_step.setdefault(tag, {})
            self.points += step not in points
            points[step] = Point(step=step, value=value, wall_time=wall_time)
            self._sorted = None


#: Sessions read before, by directory, newest read last; together they
#: remember at most `REMEMBERED_POINTS` points (a session with none counts
#: as one), the sessions read longest ago forgotten first.
_remembered: OrderedDict[str, _Folded] = OrderedDict()
_remembered_points = 0
_remembering = threading.Lock()


def _weight(folded: _Folded) -> int:
    return max(folded.points, 1)


def _recall(key: str) -> _Folded | None:
    global _remembered_points
    with _remembering:
        folded = _remembered.pop(key, None)
        if folded is not None:
            _remembered_points -= _weight(folded)
        return folded


def _remember(key: str, folded: _Folded) -> None:
    global _remembered_points
    with _remembering:
        if (old := _remembered.pop(key, None)) is not None:    # read meanwhile by another caller
            _remembered_points -= _weight(old)
        if _weight(folded) <= REMEMBERED_POINTS:
            _remembered[key] = folded
            _remembered_points += _weight(folded)
        while _remembered_points > REMEMBERED_POINTS:
            _, forgotten = _remembered.popitem(last=False)
            _remembered_points -= _weight(forgotten)


def event_store_metrics(session_dir: str) -> EventStoreMetrics | None:
    """The metrics the session's events recorded; None when they recorded
    none (no store, or no `session.metrics` in it).

    Only `session.metrics` events are decoded. A session read before
    continues from where that read stopped: only what was appended since is
    read, unless the store was replaced (another file) or no longer has
    that place, when it is read again from the start."""
    key = os.path.abspath(session_dir)
    warnings: list[str] = []
    # A warning starts with the store's file; said here by its name in the session.
    store = session_event_store(session_dir, on_warning=lambda message: warnings.append(
        f"{SESSION_EVENTS_FILE}: {message.split(': ', 1)[-1]}"))
    folded = _recall(key)
    if folded is None or folded.cursor is None or folded.cursor.identity != store.identity():
        folded = _Folded()
    while True:
        result = store.read(folded.cursor, _BATCH, types=(METRICS_EVENT,))
        if result.reset:
            folded, warnings[:] = _Folded(), []
            continue
        folded.cursor = result.cursor
        if not result.events:
            break
        for event in result.events:
            folded.add(event)
    folded.problems.extend(warnings)
    _remember(key, folded)
    if not folded.by_step:
        return None
    return EventStoreMetrics(scalars=folded.scalars(), rewritten=dict(folded.rewritten), launches=dict(folded.launches),
                             problems=list(folded.problems))


__all__ = ["EventStoreMetrics", "METRICS_EVENT", "event_store_metrics", "tagged_values"]
