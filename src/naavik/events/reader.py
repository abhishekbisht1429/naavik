"""Reading a log: snapshots and subscriptions.

Delivery is at-least-once below (a replaced store is re-read by seq) and
exactly-once to a listener (deduplicated by (epoch, seq)). Each
subscription has its own thread and pulls at its own pace from its cursor,
so a slow listener delays only itself, and one that raises is unsubscribed
with the error reported. A subscription ends on `log.closed`, or when the
log has been quiet past a limit AND the state says the producer is gone
(then a derived `log.abandoned`); the end of the file alone never ends it.
"""

from __future__ import annotations

import collections
import threading
from dataclasses import dataclass, field
from typing import Callable, Iterable

from naavik.events.event import DERIVED, Cursor, Event, ReadResult, utc_now
from naavik.events.event_types import type_info
from naavik.events.refs import EventLogRef, Transport
from naavik.events.stores import EventStore, FileStore

#: How long a subscription waits for new events before looking again.
WAIT_INTERVAL = 0.5


def derived(type_name: str, cursor: Cursor | None, **data) -> Event:
    """An event a view derives from state (`source: state`)."""
    info = type_info(type_name)
    return Event(info.name, info.version, cursor.epoch if cursor else 0,
                 cursor.seq if cursor else 0, utc_now(), DERIVED, data)


class _Writers:
    """Detects two writers: an older epoch appending after a newer one
    opened (two writers cannot be prevented on cluster filesystems)."""

    def __init__(self):
        self.newest = 0
        self.conflicting: set[int] = set()

    def see(self, event: Event) -> bool:
        """True the first time `event` shows a conflict."""
        if event.epoch < self.newest:
            first = not self.conflicting
            self.conflicting.update((event.epoch, self.newest))
            return first
        self.newest = max(self.newest, event.epoch)
        return False


@dataclass(frozen=True)
class Snapshot:
    #: The last event of each type.
    latest: dict[str, Event]
    #: Where a subscription continues after this snapshot.
    cursor: Cursor
    #: The outcome when the log is closed, else None.
    closed: str | None
    #: The writer is gone without closing (state says so); derived.
    abandoned: bool = False
    #: Epochs found writing at once; empty when there was one writer.
    conflicting_writers: tuple[int, ...] = ()
    #: True when the events before `cursor` are partly beyond retention.
    reset: bool = False

    def get(self, type_name: str) -> Event | None:
        return self.latest.get(type_name)


class Subscription:
    """A listener following a log on its own thread."""

    def __init__(self, store: EventStore, listener: Callable[[Event], None], *,
                 since: Cursor | None, types: Iterable[str] | None,
                 on_end: Callable[[str], None] | None, on_error: Callable[[BaseException], None] | None,
                 quiet_limit: float | None, producer_gone: Callable[[], bool] | None,
                 batch: int, wait_interval: float):
        self._store = store
        self._listener = listener
        self._types = frozenset(types) if types is not None else None
        self._on_end = on_end
        self._on_error = on_error
        self._quiet_limit = quiet_limit
        self._producer_gone = producer_gone
        self._batch = batch
        self._wait_interval = wait_interval
        self._stop = threading.Event()
        self._seen: collections.deque[tuple[int, int]] = collections.deque(maxlen=100_000)
        self._seen_set: set[tuple[int, int]] = set()
        self._writers = _Writers()
        self.cursor = since
        #: Why it ended (closed, abandoned, listener_failed, cancelled), once it has.
        self.ended: str | None = None
        #: How often the place asked for was beyond the store's retention.
        self.resets = 0
        self._thread = threading.Thread(target=self._run, name="naavik-events-subscription",
                                        daemon=True)
        self._thread.start()

    def _deliver(self, event: Event) -> bool:
        """False when the listener failed (the subscription then ends)."""
        if self._types is not None and event.type not in self._types:
            return True
        try:
            self._listener(event)
        except Exception as error:
            if self._on_error is not None:
                try:
                    self._on_error(error)
                except Exception:
                    pass
            return False
        return True

    def _remember(self, key: tuple[int, int]) -> bool:
        """False when `key` was delivered already."""
        if key in self._seen_set:
            return False
        if len(self._seen) == self._seen.maxlen:
            self._seen_set.discard(self._seen[0])
        self._seen.append(key)
        self._seen_set.add(key)
        return True

    def _run(self) -> None:
        quiet = 0.0
        reason = "cancelled"
        while not self._stop.is_set():
            result: ReadResult = self._store.read(self.cursor, self._batch)
            if result.reset:
                self.resets += 1
            handled = None          # the last event fully handled in this batch
            for event in result.events:
                if not self._remember(event.key):
                    handled = event
                    continue
                if self._writers.see(event) and not self._deliver(derived(
                        "log.conflicting_writers", result.cursor,
                        epochs=tuple(sorted(self._writers.conflicting)))):
                    reason = "listener_failed"
                    break
                if not self._deliver(event):
                    reason = "listener_failed"
                    break
                handled = event
                if event.type == "log.closed":
                    reason = "closed"
                    break
            else:
                self.cursor = result.cursor
                if result.events:
                    quiet = 0.0
                    continue
                if self._store.wait(self.cursor, self._wait_interval):
                    continue
                quiet += self._wait_interval
                if (self._quiet_limit is not None and quiet >= self._quiet_limit
                        and self._producer_gone is not None and self._producer_gone()):
                    reason = "abandoned"
                    self._deliver(derived("log.abandoned", self.cursor))
                    break
                continue
            if handled is not None:      # position 0: found again by seq
                self.cursor = Cursor(result.cursor.identity, handled.epoch, handled.seq, 0)
            break
        self.ended = reason
        if self._on_end is not None:
            try:
                self._on_end(reason)
            except Exception:
                pass

    def close(self, timeout: float | None = 5.0) -> None:
        """Stop following (from any thread but the listener's own)."""
        self._stop.set()
        if threading.current_thread() is not self._thread:
            self._thread.join(timeout)

    def join(self, timeout: float | None = None) -> bool:
        """Wait for the subscription to end; True when it has."""
        self._thread.join(timeout)
        return not self._thread.is_alive()


class EventReader:
    """Everything a reader sees of one log."""

    def __init__(self, store: EventStore, ref: EventLogRef | None = None):
        self.store = store
        self.ref = ref

    def read(self, since: Cursor | None = None, limit: int = 1000) -> ReadResult:
        return self.store.read(since, limit)

    def snapshot(self, *, producer_gone: Callable[[], bool] | None = None) -> Snapshot:
        """The last event of each type, read from the file's summary when it
        has one, plus what was written since. `producer_gone` (state) marks
        an unclosed log as abandoned."""
        latest: dict[str, Event] = {}
        cursor, reset, closed = None, False, None
        summary = self.store.summary() if isinstance(self.store, FileStore) else None
        if summary is not None:
            latest = {name: Event.from_json(raw) for name, raw in summary["latest"].items()}
            epoch, seq = summary["last"]
            cursor = Cursor(summary["identity"], epoch, seq, summary["position"])
            closed = summary["closed"]
        writers = _Writers()
        if summary is not None:
            writers.newest = summary.get("newest_epoch", 0)
            writers.conflicting.update(summary.get("conflicting_writers", ()))
        while True:
            result = self.store.read(cursor, 10_000)
            reset = reset or result.reset
            for event in result.events:
                writers.see(event)
                latest[event.type] = event
                closed = event.data.get("outcome") if event.type == "log.closed" else None
            cursor = result.cursor
            if not result.events:
                break
        abandoned = closed is None and producer_gone is not None and bool(latest) \
            and producer_gone()
        return Snapshot(latest, cursor, closed, abandoned, tuple(sorted(writers.conflicting)),
                        reset)

    def subscribe(self, listener: Callable[[Event], None], *, since: Cursor | None = None,
                  types: Iterable[str] | None = None,
                  on_end: Callable[[str], None] | None = None,
                  on_error: Callable[[BaseException], None] | None = None,
                  quiet_limit: float | None = None,
                  producer_gone: Callable[[], bool] | None = None,
                  batch: int = 1000, wait_interval: float = WAIT_INTERVAL) -> Subscription:
        """Call `listener` with every event after `since` (all of them when
        None), only those of `types` when given."""
        return Subscription(self.store, listener, since=since, types=types, on_end=on_end,
                            on_error=on_error, quiet_limit=quiet_limit,
                            producer_gone=producer_gone, batch=batch,
                            wait_interval=wait_interval)


def open(ref: EventLogRef, *, via: Transport) -> EventReader:   # noqa: A001 (events.open)
    """A reader of the log `ref` names, reached through `via`. Raises
    `LogNotStarted`, `LogMissing` or `LogUnavailable`."""
    return EventReader(via.open_store(ref), ref)


__all__ = ["EventReader", "Snapshot", "Subscription", "WAIT_INTERVAL", "derived", "open"]
