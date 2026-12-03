"""An experiment whose job never ran says why: the step before it that did
not complete, or what its scheduler kept of the job."""

from __future__ import annotations

import json

import pytest

from naavik.bridge.api.v1.missions import ExperimentState
from naavik.launcher.actions.experiments import _failed
from naavik.launcher.ports import LiveStates
from naavik.launcher.ports.local import LocalExecutor
from naavik.launcher.scheduler.host_submitter import job_states
from naavik.launcher.services.resume import DEFAULT_STATES
from naavik.launcher.services.status import BatchFiles, mission_state, summarize, task_rows
from tests.launcher.test_host_runner import host, job, submit, wait_final  # noqa: F401 (fixture)

TABLE = "index\ttask\tvariant\tconfig\tconfig_hash\n0\tg/e/000\t[]\ttasks/g/e/000/config.yaml\th\n"


def receipt(steps=("setup",), group="submitted", step="submitted"):
    """Each step runs after the one before it, the group after the last."""
    nodes, before = {}, []
    for number, name in enumerate(steps):
        nodes[name] = {"status": step, "job_ref": f"h{number}.1", "depends_on": before}
        before = [name]
    nodes["group-g"] = {"status": group, "job_ref": "h9.1", "depends_on": before}
    return {"batch_id": "b", "batch_dir": "/b", "status": "submitted", "nodes": nodes}


def table(data, records=None, live=None):
    files = BatchFiles({f"nodes/{name}/record.json": record for name, record in (records or {}).items()}, {"g": TABLE})
    return {row.name: row for row in task_rows(data, files, live if live is not None else LiveStates())}


FAILED = {"status": "failed", "error": "SetupFailed: Traceback\nconda create exited 1"}


def test_after_a_failed_step_it_never_started_and_says_why():
    data = receipt()
    rows = table(data, {"setup": FAILED})
    row = rows["g/e/000"]
    assert (row.state, row.blocked_by) == ("not started", "setup")
    assert row.detail == "setup failed (conda create exited 1); see: naavik logs b setup"
    assert mission_state(data, list(rows.values())) == "failed"
    assert "1 not started" in summarize(data, list(rows.values()))
    assert _failed(row.state) and row.state not in DEFAULT_STATES
    assert ExperimentState.model_validate(row, from_attributes=True).blocked_by == "setup"


def test_a_step_that_wrote_no_record_is_not_shown_as_submitted():
    data = receipt()
    rows = table(data)
    assert (rows["setup"].state, rows["setup"].detail) == ("ended without a record", "see logs/setup/h0.1.out")
    assert rows["g/e/000"].state == "not started"
    assert "setup failed" in summarize(data, list(rows.values()))


def test_the_first_of_several_steps_is_the_cause():
    rows = table(receipt(("setup", "prepare-d")), {"setup": FAILED})
    assert rows["prepare-d"].state == "not started" and rows["prepare-d"].blocked_by == "setup"
    assert rows["g/e/000"].blocked_by == "setup"


@pytest.mark.parametrize("records, live", [
    ({"setup": {"status": "built"}}, None),
    (None, LiveStates({"h0.1": "running"})),
])
def test_where_the_steps_completed_or_run_it_is_not_blamed_on_them(records, live):
    row = table(receipt(), records, live)["g/e/000"]
    assert row.state == "ended without a record" and row.blocked_by is None
    assert row.detail == "see logs/g/h9.1_0.out"


def test_a_job_in_the_queue_or_cancelled_is_what_it_is():
    assert table(receipt(), {"setup": FAILED}, LiveStates({"h9.1_0": "pending"}))["g/e/000"].state == "pending"
    assert table(receipt(group="cancelled"), {"setup": FAILED})["g/e/000"].state == "cancelled"
    assert table(receipt(step="cancelled"))["g/e/000"].state == "not started"


def test_an_earlier_receipt_without_dependencies_is_read():
    data = receipt()
    for node in data["nodes"].values():
        del node["depends_on"]
    assert table(data, {"setup": FAILED})["g/e/000"].state == "ended without a record"


def test_a_later_attempt_is_not_blamed_on_the_steps():
    data = receipt()
    data["nodes"]["group-g.resume-2"] = {"status": "submitted", "job_ref": "h12.1", "attempt": 2, "group": "g",
                                         "tasks": [0], "depends_on": []}
    row = table(data, {"setup": FAILED}, LiveStates(ended={"h12.1": "no GPUs"}))["g/e/000"]
    assert (row.state, row.detail) == ("ended without a record", "no GPUs (attempt 2)")


def test_what_the_scheduler_kept_is_the_reason():
    ended = LiveStates(ended={"h9.1": "cannot use the GPU pool", "h0.1": "x"})
    assert table(receipt(), {"setup": {"status": "built"}}, ended)["g/e/000"].detail == "cannot use the GPU pool"
    assert table(receipt(), None, ended)["setup"].detail == "x"


def test_the_runner_says_why_a_finished_job_ran_nothing(host):
    batch, started = host
    failing = submit(batch, started, job(batch, "one", "exit 3"))
    after = submit(batch, started, job(batch, "two", "true"), after=[failing])
    wait_final(after)
    live = job_states(LocalExecutor())([failing, after])
    assert live == {} and live.ended == {after: "a job it runs after did not complete"}


def test_a_host_that_says_nothing_of_finished_jobs_is_read():
    class Older:
        def run(self, argv, context=None, timeout=None):
            return type("Result", (), {"status": 0, "stdout": json.dumps({"states": {}}), "stderr": ""})()
    assert job_states(Older())(["h1.1"]).ended == {}
