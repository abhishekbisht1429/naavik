"""A worker's events reach the engine over its pipe, in order with its
failure report, and the engine writes them: the session's log and the
launch log keep one writer each."""

from __future__ import annotations

import multiprocessing
import threading

import pytest
import torch

from naavik import events
from naavik.engine import supervision
from naavik.engine.session_events import WorkerPipeStore, is_worker_events, worker_event_data
from naavik.runs.registry import EVENTS_FILE, launch_event_store
from tests.events.helpers import Step
from tests.runs.test_engine_records import (  # noqa: F401 (fixtures)
    components, launch_config, only_run, registry, session,
)


def _pipe():
    receiving, sending = multiprocessing.Pipe(duplex=False)
    return receiving, sending


class _Receiver:
    """Reads a pipe as the engine does, while the worker sends (a pipe nobody
    reads fills up and blocks its sender)."""

    def __init__(self, connection):
        self.messages = []
        self._thread = threading.Thread(target=self._read, args=(connection,), daemon=True)
        self._thread.start()

    def _read(self, connection):
        while True:
            try:
                self.messages.append(connection.recv())
            except EOFError:
                return

    def all(self, timeout: float = 10.0) -> list:
        self._thread.join(timeout)
        assert not self._thread.is_alive(), "the pipe never reached its end"
        return self.messages


def test_a_workers_events_arrive_before_its_failure_report():
    receiving, sending = _pipe()
    receiver = _Receiver(receiving)
    pipe = WorkerPipeStore(sending, rank=1)
    log = events.EventWriter(pipe)
    pipe.before_send = log.flush
    log.emit(Step(1))
    log.emit(Step(2))
    pipe.send({"type": "error", "message": "boom"})
    log.close()
    sending.close()

    messages = receiver.all()
    report = next(i for i, m in enumerate(messages) if m.get("type") == "error")
    before = [data for m in messages[:report] if is_worker_events(m)
              for data in worker_event_data(m)]
    assert before == [Step(1), Step(2)]           # the worker's own log events left out


def test_concurrent_sends_on_the_pipe_never_interleave():
    receiving, sending = _pipe()
    receiver = _Receiver(receiving)
    pipe = WorkerPipeStore(sending, rank=0)
    log = events.EventWriter(pipe)
    reports = threading.Thread(target=lambda: [pipe.send({"type": "error", "message": "x" * 5000})
                                               for _ in range(20)])
    reports.start()
    for index in range(300):
        log.emit(Step(index))
    reports.join()
    log.close()
    sending.close()

    messages = receiver.all()              # a torn message would not unpickle
    steps = [data.index for m in messages if is_worker_events(m) for data in worker_event_data(m)]
    assert steps == list(range(300))
    assert sum(m.get("type") == "error" for m in messages) == 20


def test_an_event_type_the_engine_does_not_know_is_one_warning(capsys):
    message = {"type": "events", "rank": 3, "events": [
        events.Event("test.never_registered", 1, 1, seq, "t", events.RECORDED, {}).as_json()
        for seq in (1, 2)]}
    assert worker_event_data(message) == []
    assert worker_event_data(message) == []
    assert capsys.readouterr().err.count("test.never_registered") == 1


class _Process:
    exitcode = 0
    pid = 99

    def __init__(self):
        self.sentinel = object()

    def join(self):
        pass


class _Wrapper:
    rank = 0

    def __init__(self, connection):
        self.error_conn = connection
        self.process = _Process()


def test_the_supervisor_forwards_events_and_reads_the_last_once_the_worker_exits():
    receiving, sending = _pipe()
    log = events.EventWriter(WorkerPipeStore(sending, rank=0))
    for index in range(3):
        log.emit(Step(index))
        log.flush()                                 # three messages on the pipe
    log.close()
    sending.close()
    wrapper = _Wrapper(receiving)
    waitables = {receiving: ("connection", wrapper), wrapper.process.sentinel: ("sentinel", wrapper)}
    forwarded = []

    failure = supervision.process_ready_waitables(
        waitables, [receiving, wrapper.process.sentinel],
        on_worker_events=lambda w, m: forwarded.extend(worker_event_data(m)))

    assert failure is None and waitables == {}
    assert forwarded == [Step(0), Step(1), Step(2)]


# A real launch ---------------------------------------------------------------------------


@pytest.mark.skipif(not torch.distributed.is_available() or not torch.distributed.is_gloo_available(),
                    reason="the run uses gloo DDP")
def test_each_workers_device_reaches_the_launch_log_and_no_rank_file_is_written(
        tmp_path, registry, monkeypatch):
    launch_config(tmp_path, monkeypatch, session(tmp_path, world_size=2))
    run = only_run(registry)
    assert sorted(run.ranks) == [0, 1] and run.ranks[1]["world_size"] == 2
    assert not list(run.directory.glob("rank-*.json"))
    snapshot = events.EventReader(launch_event_store(run.directory)).snapshot()
    assert snapshot.closed == "ok" and snapshot.get("launch.worker") is not None
    assert (run.directory / EVENTS_FILE).exists()
