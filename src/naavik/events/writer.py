"""`EventWriter`: the producer's handle on its store (its one writer).

Emitting never blocks and never fails the producer: `emit` queues the
event and returns; a writer thread appends batches and flushes on a timer.
A `latest` value waiting out its interval is written before the next `all`
event, so the store keeps the order things happened in.
A failed write is reported once and counted, and the producer goes on.
"""

from __future__ import annotations

import collections
import dataclasses
import sys
import threading
import time
import uuid
from typing import Any, Callable

from naavik.events.event import RECORDED, Event, utc_now
from naavik.events.event_types import (
    Delivery, EventTypeInfo, WriterClosed, WriterOpened, StoreRepaired, type_info,
)
from naavik.events.stores import EventStore


def _warn(message: str) -> None:
    print(f"warning: events: {message}", file=sys.stderr, flush=True)


class EventWriter:
    """Opens `store` as its writer: the next epoch, seq continuing from the
    store's last event, `writer.opened` first (and `store.repaired` when a partly
    written event was cut). `close` (or leaving a `with` block) writes the
    pending latest values and `writer.closed{outcome}`."""

    def __init__(self, store: EventStore, *, writer_id: str | None = None, flush_interval: float = 2.0,
                 max_pending: int = 100_000, on_error: Callable[[str], None] | None = None,
                 clock: Callable[[], float] = time.monotonic):
        self.store = store
        self.writer_id = writer_id or uuid.uuid4().hex
        self._flush_interval = flush_interval
        self._max_pending = max_pending
        self._report = on_error or _warn
        self._reported: set[str] = set()
        self._clock = clock
        self._changed = threading.Condition()
        self._queue: collections.deque[Event] = collections.deque()
        self._pending_latest: dict[str, tuple[EventTypeInfo, Any]] = {}
        self._last_written: dict[str, float] = {}
        self._flush_requested = 0
        self._flushes_done = 0
        self._closing = False
        self._closed = False
        #: Events never queued because the queue was full.
        self.dropped = 0
        #: Events whose durable write failed.
        self.failed_writes = 0

        point = store.resume_point()
        self.epoch = point.epoch + 1
        self._seq = point.seq
        self._thread = threading.Thread(target=self._write_loop, name="naavik-events-writer",
                                        daemon=True)
        self._thread.start()
        self.emit(WriterOpened(writer_id=self.writer_id, epoch=self.epoch))
        if point.bytes_dropped:
            self.emit(StoreRepaired(bytes_dropped=point.bytes_dropped))

    # Producing.

    def emit(self, data: Any) -> None:
        """Queue `data`, an instance of a registered event type."""
        info = type_info(data)          # LookupError: not an event type
        with self._changed:
            if self._closing:
                raise RuntimeError("emit on a closed EventWriter")
            if info.delivery is Delivery.LATEST and info.min_interval > 0:
                last = self._last_written.get(info.name)
                if last is not None and self._clock() - last < info.min_interval:
                    self._pending_latest[info.name] = (info, data)
                    self._changed.notify_all()
                    return
                self._last_written[info.name] = self._clock()
                self._pending_latest.pop(info.name, None)
            elif info.delivery is Delivery.ALL:
                # The latest values so far come first, so the store keeps the
                # order things happened in (progress, then the checkpoint).
                self._promote_latest(force=True)
            self._enqueue(info, data)

    def _enqueue(self, info: EventTypeInfo, data: Any) -> None:
        if len(self._queue) >= self._max_pending:
            self.dropped += 1
            self._report_once("queue", f"the queue is full ({self._max_pending} events); "
                                       "dropping events (counted in EventWriter.dropped)")
            return
        self._seq += 1
        self._queue.append(Event(info.name, info.version, self.epoch, self._seq, utc_now(),
                                 RECORDED, dataclasses.asdict(data)))
        self._changed.notify_all()

    def _promote_latest(self, *, force: bool) -> None:
        now = self._clock()
        for name, (info, data) in list(self._pending_latest.items()):
            if force or now - self._last_written.get(name, float("-inf")) >= info.min_interval:
                del self._pending_latest[name]
                self._last_written[name] = now
                self._enqueue(info, data)

    def _next_due(self) -> float | None:
        if not self._pending_latest:
            return None
        return min(self._last_written.get(name, 0.0) + info.min_interval
                   for name, (info, _) in self._pending_latest.items())

    # Writing (the writer thread).

    def _report_once(self, key: str, message: str) -> None:
        if key not in self._reported:
            self._reported.add(key)
            try:
                self._report(message)
            except Exception:       # a broken reporter never stops the writer
                pass

    def _write_loop(self) -> None:
        next_flush = self._clock() + self._flush_interval
        dirty = False
        while True:
            with self._changed:
                while not (self._queue or self._closing or self._flush_requested
                           > self._flushes_done):
                    due = self._next_due()
                    timeout = min(next_flush, due if due is not None else next_flush) - self._clock()
                    if timeout <= 0:
                        break
                    self._changed.wait(timeout)
                self._promote_latest(force=self._closing)
                batch = list(self._queue)
                self._queue.clear()
                closing = self._closing
                flush_target = self._flush_requested
            if batch:
                dirty = True
                try:
                    self.store.append(batch)
                except Exception as error:
                    self.failed_writes += len(batch)
                    self._report_once("append", f"writing events failed ({type(error).__name__}: "
                                                f"{error}); the producer goes on")
            timer = self._clock() >= next_flush
            if closing or flush_target > self._flushes_done or (timer and dirty):
                self._flush_store()
                dirty = False
            if timer or closing or flush_target > self._flushes_done:
                next_flush = self._clock() + self._flush_interval
                with self._changed:
                    self._flushes_done = flush_target
                    self._changed.notify_all()
            if closing:
                with self._changed:
                    if not self._queue and not self._pending_latest:
                        return

    def _flush_store(self) -> None:
        try:
            self.store.flush()
        except Exception as error:
            self._report_once("flush", f"flushing events failed ({type(error).__name__}: "
                                       f"{error}); the producer goes on")

    def flush(self, timeout: float | None = 10.0) -> None:
        """Block until everything emitted so far is appended and flushed."""
        with self._changed:
            self._flush_requested += 1
            target = self._flush_requested
            self._changed.notify_all()
            self._changed.wait_for(lambda: self._flushes_done >= target or self._closed, timeout)

    def close(self, outcome: str = "succeeded") -> None:
        """Write the pending latest values and `writer.closed{outcome}`; then
        the store is closed. Closing twice does nothing."""
        with self._changed:
            if self._closing:
                return
            self._promote_latest(force=True)
            self._enqueue(type_info("writer.closed"), WriterClosed(outcome=outcome))
            self._closing = True
            self._changed.notify_all()
        self._thread.join()
        try:
            self.store.close()
        except Exception as error:
            self._report_once("close", f"closing the store failed ({type(error).__name__}: {error})")
        with self._changed:
            self._closed = True
            self._changed.notify_all()

    @property
    def closed(self) -> bool:
        return self._closed

    def __enter__(self) -> "EventWriter":
        return self

    def __exit__(self, kind, error, traceback) -> None:
        self.close("succeeded" if kind is None else "failed")


__all__ = ["EventWriter"]
