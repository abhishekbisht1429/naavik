"""`LaunchStateObserver`: asks each host how its launches stand, on its own
schedule, while someone watches, and says so on a stream.

Each round asks the hosts whose turn it is, all at once (`batches.observe_host`),
about their launches whose state is not final (`batches.hosts_to_ask`); what
they say is kept (`launch_states`), so readers read the launches as last
observed and need no host themselves. The stream (`store`) says which host
was asked about which launches (`LaunchStatesObserved`), so a reader knows
when to read them again, and a round that failed (`LaunchObservingFailed`).

A host is asked every `EVERY` seconds; one that cannot be read, after
`BACKOFF` (longer each time it cannot, back to `EVERY` once it can). It runs
while its stream is read, as every `watched_observer.WatchedObserver` does.
Connections are the caller's (`connect`), so a host's are shared as every
other command's are (`ports.ssh.SharedConnections`).
"""

from __future__ import annotations

import threading
import time
from collections.abc import Callable
from concurrent.futures import ThreadPoolExecutor
from dataclasses import dataclass

from naavik import events
from naavik.launcher.services.batches import BatchView, hosts_to_ask, observe_host
from naavik.launcher.services.watched_observer import WatchedObserver


@events.event_type("launch.states_observed")
@dataclass(frozen=True)
class LaunchStatesObserved:
    """A host was asked how its launches stand; what it said is kept
    (`launch_states`), each launch's own."""

    #: The host, as its target names it.
    host: str
    #: The launches it was asked about.
    missions: tuple[str, ...]
    #: Why the host could not be read; None when it was.
    problem: str | None = None


@events.event_type("launch.observing_failed")
@dataclass(frozen=True)
class LaunchObservingFailed:
    """A round of asking the hosts failed before any was asked (e.g. the
    receipts could not be read); the next round tries again."""

    problem: str


class LaunchStateObserver(WatchedObserver):
    """Asks each host how its launches stand (`observe_due`), as a
    `WatchedObserver`: while its stream is read."""

    #: Seconds before asking again a host that could not be read: the first
    #: time, the second, ... (the last for every time after).
    BACKOFF = (60.0, 120.0, 300.0, 600.0)

    def __init__(self, launches: Callable[[], list[BatchView]], connect, fallback=None, *,
                 clock: Callable[[], float] = time.monotonic):
        """`launches()`: the launches to observe, read afresh each round (a
        launch made meanwhile is asked about in the next). `connect` and
        `fallback`: as `batches.add_live_state` takes them."""
        super().__init__(name="launch-state-observer", clock=clock)
        self._launches, self._connect, self._fallback, self._clock = launches, connect, fallback, clock
        self._round = threading.Lock()   # one round at a time: a host is never asked twice at once
        self._due: dict[tuple, float] = {}
        self._failures: dict[tuple, int] = {}

    def observe(self) -> None:
        self.observe_due()

    def failure(self, problem: str) -> LaunchObservingFailed:
        return LaunchObservingFailed(problem)

    def observe_due(self) -> list[tuple]:
        """One round: ask each host whose turn it is, all at once, about its
        launches whose state is not final; the (host, scheduler) asked."""
        with self._round:
            return self._observe_due()

    def _observe_due(self) -> list[tuple]:
        now = self._clock()
        due = {host: members for host, members in hosts_to_ask(self._launches(), self._fallback).items()
               if now >= self._due.get(host, 0.0)}
        if not due:
            return []
        with ThreadPoolExecutor(max_workers=len(due), thread_name_prefix="observe-host") as pool:
            asked = {host: pool.submit(observe_host, host[0], host[1], members, self._connect)
                     for host, members in due.items()}
        for host, done in asked.items():
            read = done.result()
            failures = 0 if read else self._failures.get(host, 0) + 1
            self._failures[host] = failures
            self._due[host] = self._clock() + (self.EVERY if read else self.BACKOFF[min(failures, len(self.BACKOFF)) - 1])
            members = due[host]
            problem = None if read else next((view.problem for view in members if view.problem), "it could not be read")
            self.writer.emit(LaunchStatesObserved(host[0].host, tuple(sorted(view.batch_id for view in members)), problem))
        self.writer.flush()
        return list(due)
