"""How a mission stands, as one word a client branches on."""

import pytest

from naavik.launcher.services.batches import BatchView
from naavik.launcher.services.status import Row, experiment_states, mission_state


def receipt(status="submitted", job_ref="7"):
    return {"status": status, "batch_id": "b", "nodes": {"setup": {"job_ref": job_ref}, "group-g": {"job_ref": job_ref}}}


def row(state, name="g/e/0", live=False):
    return Row(name, "", state, "", live=live)


@pytest.mark.parametrize("rows, state", [
    ([row("done"), row("done")], "succeeded"),
    ([row("done"), row("failed (exit 1)")], "partly_failed"),
    ([row("ended without a record")], "failed"),
    ([row("failed", "setup"), row("cancelled")], "failed"),
    ([row("cancelled"), row("done")], "cancelled"),
    ([row("interrupted"), row("cancelled")], "interrupted"),
    ([row("something new")], "finished"),
    ([], "finished"),
    ([row("pending", live=True)], "queued"),
    ([row("pending", live=True), row("running", live=True), row("failed")], "running"),
])
def test_a_missions_state_is_its_experiments(rows, state):
    assert mission_state(receipt(), rows) == state


@pytest.mark.parametrize("rows, state", [
    ([row("done"), row("failed (exit 1)"), row("cancelled")], "partly_failed"),
    ([row("done"), row("ended without a record")], "partly_failed"),
    ([row("done"), row("not started")], "partly_failed"),
    ([row("failed (exit 1)"), row("failed (exit 2)")], "failed"),
    ([row("failed (exit 1)"), row("cancelled")], "failed"),
    ([row("done"), row("failed (exit 1)"), row("failed", "setup")], "failed"),
    ([row("done"), row("failed", "setup")], "failed"),
])
def test_a_mission_with_experiments_done_and_others_failed_partly_failed(rows, state):
    """Some done and some failed is partly failed; none done, or a failed step, is failed."""
    assert mission_state(receipt(), rows) == state


@pytest.mark.parametrize("status, job_ref, state", [
    ("staged", None, "not_submitted"), ("failed", None, "submit_failed"), ("submitting", "7", "submit_interrupted"),
    ("needs reconciliation", "7", "needs_reconciliation"), ("failed", "7", "succeeded"),
])
def test_a_mission_not_wholly_submitted_says_so(status, job_ref, state):
    assert mission_state(receipt(status, job_ref), [row("done")]) == state


def test_experiments_are_counted_by_state_without_the_steps():
    rows = [row("done"), row("failed (exit 1)"), row("failed (exit 2)"), row("done", "setup")]
    assert experiment_states(receipt(), rows) == {"done": 1, "failed": 2}


def test_a_listed_missions_state_is_known_only_live():
    view = BatchView(receipt(), "local")
    assert (view.state, view.active, view.experiment_states) == (None, None, None)
    view.rows = [row("running", live=True)]
    assert (view.state, view.active, view.experiment_states) == ("running", True, {"running": 1})
