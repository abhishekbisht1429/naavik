"""`LaunchProgressObserver`: how far each run of a launch is, read from the
runs' own session events where they run, every run in one read a round.

Every run writes its progress to its session's events file
(`session_events.SESSION_EVENTS_FILE`): `session.progress` (its iteration and
the stage it is at, at most once a second), `session.plan` (the stages it
goes through), `session.metrics` (with `max_iterations`),
`checkpoint.saved`, `run.started`, `run.stopping`, `run.finished`. The
observer reads every run's file together (`events.ByteSourceBatch`: one
round trip for all of them), each from where it left off; a run seen for
the first time starts from the summary its writer keeps beside the file
(`events.EventReader.snapshot`), so its history is not replayed. On its
stream (`store`) it says each run's state whenever it changes
(`RunProgress`, the whole state each time: a reader needs only the last of
each run), and which attempt that state is about. As a `WatchedObserver`, it reads only while its stream is read.
"""

from __future__ import annotations

import posixpath
import threading
import time
from collections.abc import Callable, Mapping
from dataclasses import dataclass, replace

from naavik import events
from naavik.launcher.services.watched_observer import WatchedObserver

#: The session events a run's progress is told by.
PROGRESS_EVENT_TYPES = frozenset({"session.progress", "session.plan", "session.metrics", "checkpoint.saved",
                                  "run.started", "run.stopping", "run.finished"})

#: What a run's plan says (`naavik.session.stages.SessionPlan`), as `RunProgress.plan` carries it.
_PLAN_FIELDS = ("iterations", "epochs", "setup", "pre_iteration", "steps", "post_iteration", "teardown")


@events.event_type("launch.run_progress")
@dataclass(frozen=True)
class RunProgress:
    """How far one run of the launch is, as its session events say."""

    #: The run (the launch's experiment), as the launch names it.
    experiment: str
    #: The iteration it is at (None: not said yet).
    iteration: int | None = None
    #: Iterations a second over the last few seconds (None: not known).
    per_second: float | None = None
    #: The iteration it trains to (None: not said yet).
    max_iterations: int | None = None
    #: The iterations of the checkpoints it saved since it was first read
    #: (the latest one before that too); those before are the launch's
    #: checkpoint listing's.
    checkpoints: tuple[int, ...] = ()
    #: Why it is stopping (`run.stopping`), None while it is not.
    stopping: str | None = None
    #: How its run ended (`run.finished`: ok, failed, interrupted), None while it runs.
    finished: str | None = None
    #: The attempt its state is about (`run.started`'s, a resume or retry is 2 and
    #: on; None: not said, the launch's own). A resumed run's status moves to its
    #: new attempt before that attempt writes here: a reader tells the two apart by it.
    attempt: int | None = None
    #: The stage it is at (`session.progress`): its phase (`naavik.session.stages`)
    #: and the component whose work it is; None: not said (a run from before
    #: sessions said it, or a worker starting).
    phase: str | None = None
    component: str | None = None
    #: The stages it goes through (`session.plan`: `iterations`, `epochs`, and
    #: the component ids of `setup`, `pre_iteration`, `steps`, `post_iteration`
    #: and `teardown`); None: not said.
    plan: Mapping | None = None


@events.event_type("launch.progress_failed")
@dataclass(frozen=True)
class LaunchProgressFailed:
    """A round of reading the runs failed; the next round tries again."""

    problem: str


def _applied(progress: RunProgress, event: events.Event) -> RunProgress:
    """`progress` after one session event of its run."""
    data = event.data
    if event.type == "session.progress":
        return replace(progress, iteration=data.get("iteration"), per_second=data.get("per_second"),
                       phase=data.get("phase"), component=data.get("component"))
    if event.type == "session.plan":
        plan = {name: data.get(name) for name in _PLAN_FIELDS}
        return replace(progress, plan=plan, max_iterations=plan["iterations"] if progress.max_iterations is None
                       else progress.max_iterations)
    if event.type == "session.metrics":
        found = data.get("max_iterations")
        return progress if found is None else replace(progress, max_iterations=found)
    if event.type == "checkpoint.saved":
        iteration = data.get("iteration")
        if iteration is None or iteration in progress.checkpoints:
            return progress
        return replace(progress, checkpoints=tuple(sorted((*progress.checkpoints, iteration))))
    if event.type == "run.started":                     # another attempt: it runs again
        return replace(progress, stopping=None, finished=None, attempt=data.get("attempt"), phase=None, component=None)
    if event.type == "run.stopping":
        return replace(progress, stopping=data.get("reason"))
    if event.type == "run.finished":
        return replace(progress, finished=data.get("status"))
    return progress


@dataclass
class _Followed:
    """A run being read: its events and where its reading is."""

    path: str
    summary: str
    store: events.FileStore
    cursor: events.Cursor | None = None


class LaunchProgressObserver(WatchedObserver):
    #: Seconds between two rounds.
    EVERY = 2.0
    #: While some run has no events file yet, its runs are listed again every
    #: this many rounds.
    LIST_EVERY = 5
    #: How many events one read of a run takes at most.
    BATCH = 1_000

    def __init__(self, batch: events.ByteSourceBatch, runs: Callable[[], Mapping[str, str]], expected: int, *,
                 clock: Callable[[], float] = time.monotonic):
        """`batch`: where the runs' files are read together. `runs()`: each
        run's events file, by the run's name, for the runs that have one
        (listed again while fewer than `expected` do)."""
        super().__init__(name="launch-progress-observer", clock=clock)
        self._batch, self._runs, self._expected = batch, runs, expected
        self._followed: dict[str, _Followed] = {}
        self._progress: dict[str, RunProgress] = {}
        self._rounds = 0
        self._round = threading.Lock()   # one round at a time: its own thread's and a caller's

    def failure(self, problem: str) -> LaunchProgressFailed:
        return LaunchProgressFailed(problem)

    def observe(self) -> None:
        """One round: every run's new session events read together; each run
        whose progress changed said on the stream."""
        with self._round:
            self._observe()

    def _observe(self) -> None:
        if len(self._followed) < self._expected and self._rounds % self.LIST_EVERY == 0:
            self._add_runs(self._runs())
        self._rounds += 1
        opening = {name: run for name, run in self._followed.items() if run.cursor is None}
        if opening:
            # Where each new run's summary says its new events start.
            self._batch.fetch(read for run in opening.values()
                              for read in (events.FileRead(run.summary), events.FileRead(run.path, 0, 0)))
        starts = {name: self._start(run) for name, run in self._followed.items()}
        self._batch.fetch([*(events.FileRead(self._followed[name].summary) for name in opening),
                           *(events.FileRead(self._followed[name].path, start) for name, start in starts.items())])
        for name, run in self._followed.items():
            before = self._progress.get(name, RunProgress(name))
            now = self._opened(name, run, before) if name in opening else self._read(run, before)
            if now != before or name not in self._progress:
                self._progress[name] = now
                self.writer.emit(now)
        self.writer.flush()

    def _add_runs(self, runs: Mapping[str, str]) -> None:
        for name, path in runs.items():
            if name not in self._followed:
                store = events.FileStore(self._batch.source(path))
                summary = posixpath.join(posixpath.dirname(path), events.summary_name(posixpath.basename(path)))
                self._followed[name] = _Followed(path, summary, store)

    @staticmethod
    def _start(run: _Followed) -> int:
        """Where a run's new events start: after what was read, or where its summary ends."""
        if run.cursor is not None:
            return run.cursor.position
        summary = run.store.summary()
        return summary["position"] if summary is not None else 0

    def _opened(self, name: str, run: _Followed, progress: RunProgress) -> RunProgress:
        snapshot = events.EventReader(run.store).snapshot()
        run.cursor = snapshot.cursor
        latest = sorted((event for kind, event in snapshot.latest.items() if kind in PROGRESS_EVENT_TYPES),
                        key=lambda event: event.key)
        for event in latest:
            progress = _applied(progress, event)
        return progress

    def _read(self, run: _Followed, progress: RunProgress) -> RunProgress:
        reader = events.EventReader(run.store)
        while True:
            result = reader.read(run.cursor, self.BATCH, types=PROGRESS_EVENT_TYPES)
            run.cursor = result.cursor
            for event in result.events:
                progress = _applied(progress, event)
            if len(result.events) < self.BATCH:
                return progress
