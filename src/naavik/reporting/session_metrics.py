"""A session's metrics from its event store: the `session.metrics` events
`metrics_recorder` emits, as the scalars reporting compares.

Tags are named as `tensorboard_summaries` names them, so a metric keeps
its name whichever of the two recorded it: `optimizer/lr/group_<i>`,
`optimizer/grad_norm`, `optimizer/last_loss`, `optimizer/completed_steps`,
and each recorded value by its name (a mapping's entries as `name/key`).

The store is read through `naavik.events`, so whatever `EventFileFormat`
it is written in, it is read here.
"""

from __future__ import annotations

from dataclasses import dataclass, field
from datetime import datetime

from naavik.reporting.events import Point
from naavik.session.session_events import SESSION_EVENTS_FILE, session_event_store

#: The event `metrics_recorder` emits (`SessionMetrics`).
METRICS_EVENT = "session.metrics"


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


def _tagged(data: dict) -> list[tuple[str, float]]:
    """One event's values, by the tags `tensorboard_summaries` gives them."""
    pairs = [(f"optimizer/lr/group_{index}", lr) for index, lr in enumerate(data.get("lrs") or ())]
    for key, tag in (("grad_norm", "optimizer/grad_norm"), ("loss", "optimizer/last_loss"),
                     ("completed_steps", "optimizer/completed_steps")):
        if data.get(key) is not None:
            pairs.append((tag, data[key]))
    pairs.extend((data.get("values") or {}).items())
    return [(tag, float(value)) for tag, value in pairs if value is not None]


def event_store_metrics(session_dir: str) -> EventStoreMetrics | None:
    """The metrics the session's events recorded; None when they recorded
    none (no store, or no `session.metrics` in it)."""
    problems: list[str] = []
    # A warning starts with the store's file; said here by its name in the session.
    store = session_event_store(session_dir, on_warning=lambda message: problems.append(
        f"{SESSION_EVENTS_FILE}: {message.split(': ', 1)[-1]}"))
    by_step: dict[str, dict[int, Point]] = {}
    written_by: dict[str, dict[int, int]] = {}
    rewritten: dict[str, int] = {}
    launches: dict[int, tuple[float, int]] = {}
    cursor = None
    while True:
        result = store.read(cursor, 1000)
        cursor = result.cursor
        if not result.events:
            break
        for event in result.events:
            if event.type != METRICS_EVENT:
                continue
            try:
                step = int(event.data["iteration"])
                pairs = _tagged(event.data)
                wall_time = datetime.fromisoformat(event.time).timestamp()
            except (KeyError, TypeError, ValueError) as error:
                problems.append(f"{SESSION_EVENTS_FILE}: a {METRICS_EVENT} event (seq {event.seq}) "
                                f"cannot be read ({error!r}); left out")
                continue
            first, count = launches.get(event.epoch, (wall_time, 0))
            launches[event.epoch] = (first, count + len(pairs))
            for tag, value in pairs:
                writers = written_by.setdefault(tag, {})
                previous = writers.get(step)
                if previous == event.epoch:
                    problems.append(f"{SESSION_EVENTS_FILE}: {tag} is recorded twice at step {step} "
                                    "by one writer; the later value is used")
                elif previous is not None:
                    rewritten[tag] = rewritten.get(tag, 0) + 1
                writers[step] = event.epoch
                by_step.setdefault(tag, {})[step] = Point(step=step, value=value, wall_time=wall_time)
    if not by_step:
        return None
    scalars = {tag: [points[step] for step in sorted(points)] for tag, points in sorted(by_step.items())}
    return EventStoreMetrics(scalars=scalars, rewritten=rewritten, launches=launches, problems=problems)


__all__ = ["EventStoreMetrics", "METRICS_EVENT", "event_store_metrics"]
