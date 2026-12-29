"""A launch's later attempts (each `resume` or extension) as the missions API
serves them: what each ran, from where, how it went."""

import json

import pytest

pytest.importorskip("fastapi")

from tests.bridge.test_bridge_missions import hosts, receipts  # noqa: F401,E402 (fixture)
from tests.hpc.fake_cluster import fake_cluster  # noqa: F401,E402 (fixture)
from tests.launcher.test_local_target import launched  # noqa: F401,E402 (fixture)

RESUMED = {
    "attempt": 2, "created": "2026-12-17T07:30:00+00:00", "submitted_from": "workstation",
    "resources": {"frozen": {"walltime": "02:00:00", "cpus": 4, "memory": "16G", "max_parallel": None}},
    "kind": "resume",
    "tasks": {"probes/frozen/001": {"group": "frozen", "index": 1, "checkpoint": "/ckpt/1000", "iteration": 1000},
              "probes/frozen/002": {"group": "frozen", "index": 2, "checkpoint": None, "iteration": None}},
    "nodes": ["group-frozen.resume-2"], "status": "submitted", "error": None,
}
#: As a receipt from before attempts recorded when, where from and what they asked for.
EARLIER = {"attempt": 3, "status": "failed", "error": "submitting group-frozen.resume-3 failed: refused",
           "tasks": {"probes/frozen/003": {}}}


@pytest.fixture
def resumed(hosts, tmp_path):
    batch_dir, *_ = hosts
    path = receipts(tmp_path) / f"{batch_dir.name}.json"
    receipt = json.loads(path.read_text())
    receipt["attempts"] = [RESUMED, EARLIER]
    path.write_text(json.dumps(receipt))
    return batch_dir.name


def test_a_launchs_attempts_say_what_each_ran_from_where_and_how_it_went(resumed, api):
    (listed,) = api.get("/api/v1/missions").json()["items"]
    second, third = listed["attempts"]
    assert second["attempt"] == 2 and second["kind"] == "resume" and second["status"] == "submitted"
    assert second["created"].startswith("2026-12-17T07:30:00") and second["submitted_from"] == "workstation"
    assert second["tasks"]["probes/frozen/001"] == {"group": "frozen", "index": 1, "checkpoint": "/ckpt/1000",
                                                    "iteration": 1000}
    assert second["tasks"]["probes/frozen/002"]["checkpoint"] is None         # started again from its config
    assert second["resources"]["frozen"]["walltime"] == "02:00:00" and second["overrides"] == []
    assert third["status"] == "failed" and third["error"].endswith("refused")


def test_an_attempt_recorded_before_attempts_said_more_is_still_served(resumed, api):
    third = api.get("/api/v1/missions").json()["items"][0]["attempts"][1]
    assert third["kind"] == "resume" and third["created"] is None and third["submitted_from"] is None
    assert third["resources"] == {} and third["tasks"]["probes/frozen/003"]["checkpoint"] is None


def test_a_launchs_status_carries_the_same_attempts(resumed, api):
    status = api.get(f"/api/v1/missions/{resumed}").json()
    assert [item["attempt"] for item in status["mission"]["attempts"]] == [2, 3]
