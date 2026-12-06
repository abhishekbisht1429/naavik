"""The `EventStore` contract, run against every writable backend: a backend
that fails it is unusable."""

from __future__ import annotations

import threading
import time

import pytest

from naavik import events
from tests.events.helpers import Step, read_all, types_of

BACKENDS = ["memory", "file", "tee"]


@pytest.fixture(params=BACKENDS)
def make_store(request, tmp_path):
    """A factory: every call opens the same log again (as a new writer or
    reader would)."""
    path = tmp_path / "events.jsonl"
    memory = events.MemoryStore()

    def make():
        if request.param == "memory":
            return memory
        if request.param == "file":
            return events.FileStore(path)
        return events.TeeStore(events.MemoryStore(), events.FileStore(path))

    return make


def _write(store, count, outcome="succeeded"):
    with events.EventWriter(store) as log:
        for index in range(count):
            log.emit(Step(index))
    return log


def test_events_read_back_in_order_without_gaps(make_store):
    store = make_store()
    _write(store, 5)

    collected = read_all(make_store())
    assert types_of(collected) == ["writer.opened"] + ["test.step"] * 5 + ["writer.closed"]
    assert [event.seq for event in collected] == list(range(1, 8))
    assert [events.decode(event).index for event in collected[1:-1]] == list(range(5))
    assert all(event.source == events.RECORDED for event in collected)


def test_the_store_knows_the_log_closed_and_how(make_store):
    store = make_store()
    with pytest.raises(KeyError):
        with events.EventWriter(store) as log:
            log.emit(Step(0))
            raise KeyError("boom")
    assert make_store().closed() == "failed"


def test_reading_in_pieces_loses_and_repeats_nothing(make_store):
    store = make_store()
    _write(store, 20)
    reader, cursor, collected = make_store(), None, []
    while True:
        result = reader.read(cursor, limit=3)
        assert len(result.events) <= 3
        collected.extend(result.events)
        cursor = result.cursor
        if not result.events:
            break
    assert [event.seq for event in collected] == list(range(1, 23))


def test_a_cursor_survives_serialization(make_store):
    store = make_store()
    _write(store, 4)
    first = make_store().read(None, limit=2)
    cursor = events.Cursor.from_json(first.cursor.as_json())
    rest = read_all_from(make_store(), cursor)
    assert [event.seq for event in first.events + rest] == list(range(1, 7))


def read_all_from(store, cursor):
    collected = []
    while True:
        result = store.read(cursor)
        collected.extend(result.events)
        cursor = result.cursor
        if not result.events:
            return collected


def test_a_new_writer_takes_the_next_epoch_and_continues_seq(make_store):
    _write(make_store(), 2)
    _write(make_store(), 1)

    collected = read_all(make_store())
    assert [event.seq for event in collected] == list(range(1, len(collected) + 1))
    assert [event.epoch for event in collected] == [1] * 4 + [2] * 3
    assert collected[4].type == "writer.opened" and collected[4].data["epoch"] == 2


def test_a_reader_waits_for_events_and_times_out_without_them(make_store):
    store = make_store()
    log = events.EventWriter(store, flush_interval=0.05)
    log.flush()
    reader = make_store()
    cursor = read_cursor_at_end(reader)
    started = time.monotonic()
    assert reader.read(cursor, timeout=0.2).events == []
    assert time.monotonic() - started >= 0.2

    threading.Timer(0.1, lambda: (log.emit(Step(1)), log.flush())).start()
    arrived = reader.read(cursor, timeout=5.0).events
    assert [event.type for event in arrived] == ["test.step"]
    log.close()


@pytest.mark.parametrize("kind", ["memory", "tee"])
def test_an_in_process_store_wakes_a_waiting_reader_when_appended(kind, tmp_path):
    store = (events.MemoryStore() if kind == "memory" else
             events.TeeStore(events.MemoryStore(), events.FileStore(tmp_path / "events.jsonl")))
    log = events.EventWriter(store, flush_interval=3600)
    log.flush()
    cursor = read_cursor_at_end(store)
    threading.Timer(0.05, lambda: log.emit(Step(1))).start()
    started = time.monotonic()
    arrived = store.read(cursor, timeout=5.0).events
    assert [event.type for event in arrived] == ["test.step"]
    assert time.monotonic() - started < 1.0          # woken, not timed out
    log.close()


def test_one_writer_per_store(make_store):
    store = make_store()
    log = events.EventWriter(store)
    with pytest.raises(RuntimeError, match="one writer"):
        store.resume_point()
    log.close()
    events.EventWriter(store).close()          # free again once the writer closed


def test_concurrent_writing_and_reading_lose_and_repeat_nothing(make_store):
    store = make_store()
    log = events.EventWriter(store, flush_interval=0.01)
    received: list[int] = []
    done = threading.Event()

    def dequeue():
        cursor = None
        while True:
            result = store.read(cursor, limit=7, timeout=0.05)
            received.extend(event.seq for event in result.events)
            cursor = result.cursor
            if any(event.type == "writer.closed" for event in result.events):
                done.set()
                return

    readers = [threading.Thread(target=dequeue) for _ in range(3)]
    for thread in readers:
        thread.start()
    for index in range(300):
        log.emit(Step(index))
    log.close()
    for thread in readers:
        thread.join(10)

    assert done.is_set()
    assert sorted(received) == sorted(list(range(1, 303)) * 3)


def read_cursor_at_end(store):
    cursor = None
    while True:
        result = store.read(cursor)
        cursor = result.cursor
        if not result.events:
            return cursor


def test_the_earliest_event_kept_is_the_first(make_store):
    _write(make_store(), 3)
    assert make_store().earliest() == 1


def test_a_store_declares_its_guarantees(make_store):
    guarantees = make_store().guarantees
    assert isinstance(guarantees.durability, events.Durability)


def test_a_memory_store_beyond_its_retention_says_so():
    store = events.MemoryStore(capacity=3)
    _write(store, 10)
    result = store.read(events.Cursor(store.identity(), 1, 1), limit=100)
    assert result.reset is True
    assert result.events[0].seq == store.earliest() == 10
    assert store.guarantees.retention == 3


def _read_of_types(store, types, cursor=None, limit=1000):
    collected = []
    while True:
        result = store.read(cursor, limit, types=types)
        collected.extend(result.events)
        cursor = result.cursor
        if not result.events:
            return collected, cursor


def test_a_read_of_some_types_gives_only_them_in_order(make_store):
    _write(make_store(), 5)

    collected, _ = _read_of_types(make_store(), {"test.step"}, limit=2)
    assert types_of(collected) == ["test.step"] * 5
    assert [events.decode(event).index for event in collected] == list(range(5))


def test_a_read_of_some_types_passes_the_others_and_continues(make_store):
    _write(make_store(), 3)
    first, cursor = _read_of_types(make_store(), {"test.absent"})
    assert first == []
    assert make_store().read(cursor).events == []          # it reached the end

    _write(make_store(), 2)
    later, _ = _read_of_types(make_store(), {"test.step", "writer.closed"}, cursor)
    assert types_of(later) == ["test.step", "test.step", "writer.closed"]
