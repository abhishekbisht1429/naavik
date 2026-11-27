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
    assert kinds == ["writer.opened", "operation.progress", "operation.warning", "operation.finished",
                     "writer.closed"]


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

    again = Operations(tmp_path, kept_for=timedelta(seconds=0))
    assert again.get(running.operation).state is OperationState.INTERRUPTED
    snapshot = events.EventReader(again.events(running.operation)).snapshot()
    assert snapshot.latest["operation.finished"].data["state"] == "interrupted"
    with pytest.raises(NotFound):
        again.get(old.operation)
    assert [operation.operation for operation in again.listing()] == [running.operation]
    holding.set()


def test_an_operation_is_found_only_by_its_own_name(tmp_path):
    operations = Operations(tmp_path)
    for name in ("", "..", "a/b", "nothing"):
        with pytest.raises(NotFound):
            operations.get(name)
        with pytest.raises(NotFound):
            operations.events(name)
