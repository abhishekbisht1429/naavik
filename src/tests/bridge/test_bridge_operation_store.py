"""`naavik.bridge.operations`: how an operation runs, ends, is cancelled
between its steps, expires before it is confirmed, and is read back after
the bridge starts again."""

import threading
from datetime import timedelta

import pytest

from naavik import events
from naavik.bridge.operations import (
    OperationEnded,
    OperationState,
    Operations,
    PreparedGone,
)
from naavik.launcher.actions.cancellation import check
from naavik.launcher.errors import NotFound


def _failure(error):
    return {"code": type(error).__name__, "message": str(error), "problems": []}


def prepared(operations, run, *, kind="probe", mission="m1"):
    return operations.prepare(kind, mission=mission, summary={"would": "probe"}, run=run,
                              outcome=lambda result: result, failure=_failure)


def test_an_operation_reports_as_it_runs_and_its_record_says_how_it_ended(tmp_path):
    operations = Operations(tmp_path)

    def run(report, cancellation):
        report.progress("probing")
        report.warning("a warning")
        return {"found": 3}

    started = operations.start(prepared(operations, run).prepared, "probe")
    assert started.state is OperationState.RUNNING and started.mission == "m1"
    done = operations.wait(started.operation, 10)
    assert done.state is OperationState.SUCCEEDED and done.result == {"found": 3}
    assert done.summary == {"would": "probe"} and done.finished >= done.created
    kinds = [event.type for event in events.EventReader(operations.events(done.operation)).read().events]
    assert kinds == ["writer.opened", "operation.started", "operation.progress", "operation.warning",
                     "operation.finished", "writer.closed"]


def test_a_failed_operation_keeps_its_error(tmp_path):
    operations = Operations(tmp_path)

    def run(report, cancellation):
        raise ValueError("it broke")

    done = operations.wait(operations.start(prepared(operations, run).prepared, "probe").operation, 10)
    assert done.state is OperationState.FAILED and done.error["message"] == "it broke"


def test_a_cancelled_operation_stops_at_its_next_step(tmp_path):
    operations = Operations(tmp_path)
    started_step, may_go_on = threading.Event(), threading.Event()
    steps = []

    def run(report, cancellation):
        steps.append("first")
        started_step.set()
        may_go_on.wait(10)
        check(cancellation, "the second step")
        steps.append("second")

    started = operations.start(prepared(operations, run).prepared, "probe")
    started_step.wait(10)
    assert operations.cancel(started.operation).cancel_requested
    may_go_on.set()
    done = operations.wait(started.operation, 10)
    assert done.state is OperationState.CANCELLED and done.cancel_requested
    assert steps == ["first"] and "the second step" in done.error["message"]
    with pytest.raises(OperationEnded):
        operations.cancel(started.operation)


def test_what_was_prepared_expires_and_runs_once(tmp_path):
    now = [0.0]
    operations = Operations(tmp_path, prepared_for=60, clock=lambda: now[0])
    first = prepared(operations, lambda report, cancellation: None)
    expiring = prepared(operations, lambda report, cancellation: None)
    with pytest.raises(PreparedGone):
        operations.start(first.prepared, "another kind")
    operations.wait(operations.start(first.prepared, "probe").operation, 10)
    with pytest.raises(PreparedGone):
        operations.start(first.prepared, "probe")
    now[0] = 61.0
    with pytest.raises(PreparedGone, match="expired"):
        operations.start(expiring.prepared, "probe")


def test_after_a_restart_what_ran_is_interrupted_and_old_operations_are_gone(tmp_path):
    operations = Operations(tmp_path)
    holding = threading.Event()
    running = operations.start(prepared(operations, lambda report, cancellation: holding.wait(10)).prepared,
                               "probe")
    old = operations.wait(operations.start(prepared(operations, lambda r, c: None).prepared,
                                           "probe").operation, 10)

    again = Operations(tmp_path)
    assert again.get(running.operation).state is OperationState.INTERRUPTED
    snapshot = events.EventReader(again.events(running.operation)).snapshot()
    assert "operation.finished" not in snapshot.latest and snapshot.closed is None
    # An operation ages from its end: an interrupted one from its last event.
    later = Operations(tmp_path, kept_for=timedelta(seconds=0))
    with pytest.raises(NotFound):
        later.get(old.operation)
    assert later.listing() == []
    holding.set()


def test_an_operation_is_found_only_by_its_own_name(tmp_path):
    operations = Operations(tmp_path)
    for name in ("", "..", "a/b", "nothing"):
        with pytest.raises(NotFound):
            operations.get(name)
        with pytest.raises(NotFound):
            operations.events(name)


# An operation is what its log says ------------------------------------------------------------


def _log(operations, operation):
    return events.EventReader(operations.events(operation)).snapshot()


def _cancelled_run(report, cancellation):
    import time

    for _ in range(500):
        check(cancellation, "the next step")
        time.sleep(0.01)


@pytest.mark.parametrize("run, state", [
    (lambda report, cancellation: {"found": 1}, OperationState.SUCCEEDED),
    (lambda report, cancellation: 1 / 0, OperationState.FAILED),
    (_cancelled_run, OperationState.CANCELLED),
])
def test_an_ended_operation_and_its_log_agree(tmp_path, run, state):
    operations = Operations(tmp_path)
    started = operations.start(prepared(operations, run).prepared, "probe")
    assert started.kind == "probe" and started.summary == {"would": "probe"}
    assert [item.operation for item in operations.listing()] == [started.operation]
    if state is OperationState.CANCELLED:
        assert operations.cancel(started.operation).cancel_requested
    done = operations.wait(started.operation, 10)
    log = _log(operations, started.operation)
    assert done.state is state and log.closed == state.value
    assert log.latest["operation.finished"].data["state"] == state.value
    assert (done.result, done.error) == (log.latest["operation.finished"].data["result"],
                                         log.latest["operation.finished"].data["error"])
    assert done.finished is not None and done.finished >= done.created
    with pytest.raises(OperationEnded):
        operations.cancel(started.operation)


def test_an_operation_is_never_listed_as_ended_before_its_log_is(tmp_path):
    operations = Operations(tmp_path)
    started = [operations.start(prepared(operations, lambda report, cancellation: None).prepared, "probe")
               for _ in range(20)]
    seen_ended = set()
    while len(seen_ended) < len(started):
        for operation in operations.listing():
            if operation.state is not OperationState.RUNNING:
                log = _log(operations, operation.operation)
                assert log.closed is not None and "operation.finished" in log.latest
                seen_ended.add(operation.operation)


def test_a_log_left_open_by_a_stopped_bridge_is_interrupted_and_left_as_it_is(tmp_path):
    first = Operations(tmp_path)
    holding = threading.Event()
    running = first.start(prepared(first, lambda report, cancellation: holding.wait(10)).prepared, "probe")
    log = tmp_path / running.operation / "events.jsonl"
    written = log.read_bytes()

    again = Operations(tmp_path)          # as after a restart: not this bridge's to run
    found = again.get(running.operation)
    assert found.state is OperationState.INTERRUPTED and found.finished is not None
    assert found.kind == "probe" and found.summary == {"would": "probe"}
    assert log.read_bytes() == written
    assert again.listing()[0].state is OperationState.INTERRUPTED
    with pytest.raises(OperationEnded):
        again.cancel(running.operation)
    holding.set()


def test_an_operation_kept_by_the_previous_version_is_still_listed(tmp_path):
    """Before its log said what it was, an operation also had a record
    (`operation.json`): what it is comes from there, how it ended from its log."""
    import json

    from naavik.bridge.operations import OperationFinished
    from naavik.launcher.actions.reporting import OperationReporter

    folder = tmp_path / "20261127T100000000000Z-abcdef012345"
    folder.mkdir()
    writer = events.EventWriter(events.FileStore(folder / "events.jsonl"))
    OperationReporter(writer).progress("syncing")
    writer.emit(OperationFinished("succeeded", {"copied": 2}))
    writer.close("succeeded")
    (folder / "operation.json").write_text(json.dumps({
        "operation": folder.name, "kind": "sync", "mission": None, "state": "succeeded",
        "summary": {"hosts": ["cluster"]}, "created": "2026-11-27T10:00:00+00:00",
        "finished": "2026-11-27T10:00:05+00:00", "cancel_requested": False,
        "result": {"copied": 2}, "error": None}))
    (found,) = Operations(tmp_path).listing()
    assert (found.kind, found.mission, found.summary) == ("sync", None, {"hosts": ["cluster"]})
    assert (found.state, found.result) == (OperationState.SUCCEEDED, {"copied": 2})
