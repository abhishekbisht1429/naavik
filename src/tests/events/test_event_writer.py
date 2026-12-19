"""The writer's rules: emitting never blocks or fails the producer; progress
is coalesced; the log always ends with its last values and `writer.closed`."""

from __future__ import annotations

import threading
import time

import pytest

from naavik import events
from tests.events.helpers import Progress, Step, read_all, types_of, wait_until


class _Clock:
    def __init__(self):
        self.now = 1000.0

    def __call__(self):
        return self.now


def test_latest_events_are_coalesced_and_the_last_value_always_written():
    store = events.MemoryStore()
    with events.EventWriter(store, clock=_Clock()) as log:
        for iteration in range(100):
            log.emit(Progress(iteration))

    written = [events.decode(event).iteration for event in read_all(store)
               if event.type == "test.progress"]
    assert written == [0, 99]


def test_a_latest_event_is_written_again_once_its_interval_passed():
    store, clock = events.MemoryStore(), _Clock()
    log = events.EventWriter(store, clock=clock, flush_interval=0.05)
    log.emit(Progress(1))
    log.emit(Progress(2))
    clock.now += 61
    assert wait_until(lambda: [events.decode(e).iteration for e in read_all(store)
                               if e.type == "test.progress"] == [1, 2])
    log.close()


def test_emitting_an_unknown_type_or_after_closing_is_refused():
    log = events.EventWriter(events.MemoryStore())

    @__import__("dataclasses").dataclass(frozen=True)
    class NotRegistered:
        x: int

    with pytest.raises(LookupError):
        log.emit(NotRegistered(1))
    log.close()
    with pytest.raises(RuntimeError):
        log.emit(Step(1))
    log.close()                     # closing twice does nothing


class _BlockingStore(events.MemoryStore):
    def __init__(self):
        super().__init__()
        self.entered = threading.Event()
        self.release = threading.Event()

    def append(self, batch):
        self.entered.set()
        self.release.wait(10)
        super().append(batch)


def test_a_full_queue_drops_and_counts_instead_of_blocking():
    store = _BlockingStore()
    log = events.EventWriter(store, max_pending=2, on_error=lambda message: None)
    assert store.entered.wait(5)            # the writer is busy with writer.opened

    started = time.monotonic()
    for index in range(5):
        log.emit(Step(index))
    assert time.monotonic() - started < 1.0
    assert log.dropped == 3

    store.release.set()
    log.close()
    assert [events.decode(e).index for e in read_all(store) if e.type == "test.step"] == [0, 1]


class _FailingStore(events.MemoryStore):
    def append(self, batch):
        raise OSError("disk full")


def test_a_failing_store_is_reported_once_and_the_producer_goes_on():
    reports = []
    log = events.EventWriter(_FailingStore(), on_error=reports.append, flush_interval=0.01)
    for index in range(10):
        log.emit(Step(index))
        log.flush()
    log.close()

    assert len(reports) == 1 and "disk full" in reports[0]
    assert log.failed_writes == 12          # opened + 10 steps + closed


class _FailingFile(events.FileStore):
    def append(self, batch):
        raise OSError("disk full")


def test_when_the_file_fails_in_process_readers_still_get_the_events(tmp_path):
    memory = events.MemoryStore()
    tee = events.TeeStore(memory, _FailingFile(tmp_path / "events.jsonl"))
    with events.EventWriter(tee, on_error=lambda message: None) as log:
        log.emit(Step(7))

    collected = read_all(memory)
    assert types_of(collected) == ["writer.opened", "test.step", "writer.closed"]
    assert all(event.durable is False for event in collected)


def test_flush_makes_emitted_events_readable_by_another_reader(tmp_path):
    path = tmp_path / "events.jsonl"
    log = events.EventWriter(events.FileStore(path), flush_interval=3600)
    log.emit(Step(1))
    log.flush()
    assert "test.step" in types_of(read_all(events.FileStore(path)))
    log.close()


def test_a_waiting_latest_value_is_written_before_the_next_lifecycle_event():
    store = events.MemoryStore()
    with events.EventWriter(store, clock=_Clock()) as log:
        log.emit(Progress(1))
        log.emit(Progress(2))               # waits out its interval
        log.emit(Step(9))                   # every-time: progress 2 goes first
    types = [(event.type, event.data) for event in read_all(store)][1:-1]
    assert types == [("test.progress", {"iteration": 1}), ("test.progress", {"iteration": 2}),
                     ("test.step", {"index": 9})]
