"""Readers: snapshots, subscriptions and how they end, listener isolation,
two writers, and opening a log by its reference."""

from __future__ import annotations

import threading

import pytest

from naavik import events
from tests.events.helpers import Step, wait_until


def _collector():
    received = []
    return received, received.append


def test_a_subscription_gets_every_event_and_ends_when_the_log_closes():
    store = events.MemoryStore()
    log = events.EventLog(store)
    received, listener = _collector()
    ended = []
    subscription = events.EventReader(store).subscribe(listener, on_end=ended.append,
                                                       wait_interval=0.05)
    for index in range(3):
        log.emit(Step(index))
    log.close()

    assert subscription.join(5)
    assert [event.type for event in received] == \
        ["log.opened"] + ["test.step"] * 3 + ["log.closed"]
    assert ended == ["closed"] and subscription.ended == "closed"


def test_a_subscription_from_a_snapshot_gets_only_what_follows(tmp_path):
    path = tmp_path / "events.jsonl"
    log = events.EventLog(events.FileStore(path), flush_interval=0.02)
    log.emit(Step(1))
    log.flush()
    snapshot = events.EventReader(events.FileStore(path)).snapshot()
    received, listener = _collector()
    subscription = events.EventReader(events.FileStore(path)).subscribe(
        listener, since=snapshot.cursor, types={"test.step"}, wait_interval=0.02)
    log.emit(Step(2))
    log.close()

    assert subscription.join(5)
    assert [events.decode(event).index for event in received] == [2]


def test_a_raising_listener_is_unsubscribed_and_others_go_on():
    store = events.MemoryStore()
    log = events.EventLog(store)
    errors = []

    def broken(event):
        raise ValueError("listener bug")

    received, listener = _collector()
    reader = events.EventReader(store)
    failing = reader.subscribe(broken, on_error=errors.append, wait_interval=0.02)
    healthy = reader.subscribe(listener, wait_interval=0.02)
    log.emit(Step(1))
    log.close()

    assert failing.join(5) and healthy.join(5)
    assert failing.ended == "listener_failed" and isinstance(errors[0], ValueError)
    assert [event.type for event in received][-1] == "log.closed"


def test_a_slow_listener_delays_neither_the_producer_nor_other_listeners():
    store = events.MemoryStore()
    log = events.EventLog(store)
    gate = threading.Event()
    received, listener = _collector()
    reader = events.EventReader(store)
    slow = reader.subscribe(lambda event: gate.wait(10), wait_interval=0.02)
    fast = reader.subscribe(listener, wait_interval=0.02)
    for index in range(50):
        log.emit(Step(index))
    log.close()

    assert fast.join(5)
    assert sum(event.type == "test.step" for event in received) == 50
    gate.set()
    assert slow.join(5) and slow.ended == "closed"


def test_an_unclosed_log_ends_only_when_the_state_says_its_producer_is_gone(tmp_path):
    path = tmp_path / "events.jsonl"
    store = events.FileStore(path)
    log = events.EventLog(store)                 # its writer is "killed": never closed
    log.emit(Step(1))
    log.flush()

    gone = threading.Event()
    received, listener = _collector()
    subscription = events.EventReader(events.FileStore(path)).subscribe(
        listener, quiet_limit=0.1, producer_gone=gone.is_set, wait_interval=0.02)
    assert not subscription.join(0.5)            # the end of the file alone never ends it

    gone.set()
    assert subscription.join(5) and subscription.ended == "abandoned"
    assert received[-1].type == "log.abandoned" and received[-1].source == events.DERIVED
    snapshot = events.EventReader(events.FileStore(path)).snapshot(producer_gone=gone.is_set)
    assert snapshot.abandoned and snapshot.closed is None


def test_two_writers_at_once_are_detected(tmp_path):
    path = tmp_path / "events.jsonl"
    old = events.EventLog(events.FileStore(path))
    old.flush()
    new = events.EventLog(events.FileStore(path))   # e.g. a requeue while the old one lives
    new.flush()
    old.emit(Step(1))
    old.flush()

    snapshot = events.EventReader(events.FileStore(path)).snapshot()
    assert snapshot.conflicting_writers == (1, 2)
    received, listener = _collector()
    subscription = events.EventReader(events.FileStore(path)).subscribe(
        listener, wait_interval=0.02)
    assert wait_until(lambda: any(e.type == "log.conflicting_writers" for e in received))
    subscription.close()
    old.close()
    new.close()


def test_one_writer_shows_no_conflict(tmp_path):
    path = tmp_path / "events.jsonl"
    with events.EventLog(events.FileStore(path)) as log:
        log.emit(Step(1))
    with events.EventLog(events.FileStore(path)) as log:
        log.emit(Step(2))
    assert events.EventReader(events.FileStore(path)).snapshot().conflicting_writers == ()


def test_resuming_continues_the_epoch_and_seq_for_a_reader(tmp_path):
    path = tmp_path / "events.jsonl"
    with events.EventLog(events.FileStore(path)) as log:
        log.emit(Step(1))
    reader = events.EventReader(events.FileStore(path))
    cursor = reader.snapshot().cursor
    with events.EventLog(events.FileStore(path)) as log:
        log.emit(Step(2))

    later = reader.read(cursor).events
    assert [(event.epoch, event.type) for event in later] == \
        [(2, "log.opened"), (2, "test.step"), (2, "log.closed")]
    assert later[0].seq == cursor.seq + 1


def test_opening_a_reference_says_whether_the_log_exists_or_started(tmp_path):
    session = events.EventLogRef("session", "file", mission="m", experiment="e/000")
    unknown = events.EventLogRef("session", "file", mission="m", experiment="nope")
    files = events.LocalFiles(lambda ref: tmp_path / "events.jsonl"
                              if ref.experiment == "e/000" else None)

    with pytest.raises(events.LogNotStarted):
        events.open(session, via=files)
    with pytest.raises(events.LogMissing):
        events.open(unknown, via=files)

    with events.EventLog(events.FileStore(tmp_path / "events.jsonl")) as log:
        log.emit(Step(1))
    assert events.open(session, via=files).snapshot().closed == "succeeded"


def test_a_log_of_another_process_is_not_reachable_in_process():
    ref = events.EventLogRef("operation", "memory", operation="elsewhere")
    with pytest.raises(events.LogUnavailable, match="this process"):
        events.open(ref, via=events.InProcess())
    with pytest.raises(events.LogUnavailable, match="memory only"):
        events.open(ref, via=events.LocalFiles(lambda ref: None))


def test_text_output_opens_as_a_text_store(tmp_path):
    (tmp_path / "job.out").write_text("hello\n")
    ref = events.EventLogRef("session", "text", mission="m", experiment="e", attempt=0)
    reader = events.open(ref, via=events.LocalFiles(lambda ref: tmp_path / "job.out"))
    [chunk] = reader.read().events
    assert events.decode(chunk).text == "hello\n"
