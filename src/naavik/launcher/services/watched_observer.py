"""`WatchedObserver`: rounds of observing something on hosts, in a thread of
their own, only while someone reads what they say.

A round (`observe`) runs every `EVERY` seconds while the observer's stream
(`store`) is read: each read marks it watched (`watched`), and it stops
`IDLE_AFTER` seconds after the last, starting again at the next read. What a
round finds it says on the stream (`writer`); a round that raises is said too
(`failure`), and the next round tries again. So a page that stops looking
stops the observing, and two pages looking share it.
"""

from __future__ import annotations

import dataclasses
import threading
import time
from abc import ABC, abstractmethod
from collections.abc import Callable, Collection

from naavik import events


class _WatchedStore(events.MemoryStore):
    """An observer's stream: reading it marks the observer watched. A cursor
    of another store (another observer's, or one from before the bridge
    started again) reads from the start, `reset` when it was past it: its
    places say nothing of this store's."""

    def __init__(self, observer: "WatchedObserver", capacity: int):
        super().__init__(capacity=capacity)
        self._observer = observer

    def read(self, since=None, limit: int = 1000, timeout: float = 0.0, types: Collection[str] | None = None):
        self._observer.watched()
        if since is not None and since.identity != self.identity():
            return dataclasses.replace(super().read(None, limit, timeout, types), reset=since.seq > 0)
        return super().read(since, limit, timeout, types)


class WatchedObserver(ABC):
    #: Seconds between two rounds.
    EVERY = 10.0
    #: Seconds without a reader after which the observer stops.
    IDLE_AFTER = 30.0
    #: How many events the stream keeps.
    CAPACITY = 1_000

    def __init__(self, *, name: str, clock: Callable[[], float] = time.monotonic):
        """`name`: its thread's; `clock`: when it was last watched (a test's
        own clock moves it on)."""
        self._name, self._clock = name, clock
        self._lock = threading.Lock()
        self._watched_at: float | None = None
        self._thread: threading.Thread | None = None
        self._stop = threading.Event()
        #: The stream: what the rounds say.
        self.store = _WatchedStore(self, self.CAPACITY)
        #: Where a round says what it found.
        self.writer = events.EventWriter(self.store)

    @abstractmethod
    def observe(self) -> None:
        """One round: observe, and say on the stream (`writer`) what was found."""

    @abstractmethod
    def failure(self, problem: str) -> object:
        """The event saying a round failed with `problem` (the next round tries again)."""

    def watched(self) -> None:
        """Someone reads the stream: keep observing (start, if stopped)."""
        with self._lock:
            self._watched_at = self._clock()
            if self._stop.is_set() or (self._thread is not None and self._thread.is_alive()):
                return
            self._thread = threading.Thread(target=self._run, name=self._name, daemon=True)
            self._thread.start()

    def stream_start(self) -> events.Cursor:
        """Where a reader starting now begins its stream: after every event so far."""
        return self.store.read(limit=self.CAPACITY).cursor

    def close(self) -> None:
        """Stop observing, for good; the stream says nothing more."""
        self._stop.set()
        thread = self._thread
        if thread is not None:
            thread.join(timeout=30)
        self.writer.close("succeeded")

    def _run(self) -> None:
        while not self._stop.is_set():
            with self._lock:
                if self._watched_at is None or self._clock() - self._watched_at > self.IDLE_AFTER:
                    self._thread = None
                    return
            try:
                self.observe()
            except Exception as error:   # said on the stream; the next round tries again
                self.writer.emit(self.failure(f"{type(error).__name__}: {error}"))
                self.writer.flush()
            self._stop.wait(self.EVERY)
