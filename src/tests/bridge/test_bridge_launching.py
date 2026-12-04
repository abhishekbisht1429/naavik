"""A mission that is launching, as the API tells it, and what the bridge's
own operations hold a mission as."""

from __future__ import annotations

import json

from naavik.bridge.operations import Operations
from naavik.launcher.actions.receipts import load_receipt
from naavik.launcher.services.file_lock import FileLock
from naavik.launcher.services.mission_lock import MissionLock
from tests.bridge.test_bridge_missions import hosts  # noqa: F401 (fixture)
from tests.bridge.test_bridge_operations import api, ended  # noqa: F401 (fixture)
from tests.hpc.fake_cluster import fake_cluster  # noqa: F401 (fixture)
from tests.launcher.test_local_target import launched  # noqa: F401 (fixture)


def test_a_launching_mission_is_the_same_on_its_page_and_in_every_listing(hosts, api):  # noqa: F811
    batch_dir, *_ = hosts
    path, receipt = load_receipt(batch_dir.name)
    path.write_text(json.dumps({**receipt, "status": "submitting"}))

    def states():
        page = api.get(f"/api/v1/missions/{batch_dir.name}").json()["mission"]
        listed = [api.get("/api/v1/missions", params=params).json()["items"][0]
                  for params in ({}, {"live": True})]
        return page, {item["state"] for item in [page, *listed]}

    with MissionLock(path, operation="launch"):
        page, found = states()
        assert found == {"launching"} and page["active"] and page["launch_notice"] is None
    page, found = states()
    assert found == {"submit_interrupted"} and "launch it again" in page["launch_notice"]


def test_the_bridge_holds_a_mission_as_the_bridge(hosts, api, monkeypatch):  # noqa: F811
    batch_dir, *_ = hosts
    holders, acquire = [], FileLock.acquire

    def noted(self, holder, *, wait):
        holders.append(holder.get("holder"))
        return acquire(self, holder, wait=wait)

    monkeypatch.setattr(FileLock, "acquire", noted)
    prepared = api.post("/api/v1/operations/cancel/prepare", json={"mission": batch_dir.name}).json()
    started = api.post("/api/v1/operations/cancel", json={"prepared": prepared["prepared"]}).json()
    ended(api, started["operation"])
    assert holders == ["bridge"]


def test_an_operation_that_makes_a_mission_is_the_missions_while_it_runs(tmp_path):
    import threading
    import time

    operations, go_on = Operations(tmp_path), threading.Event()

    def run(report, cancellation):
        report.mission("made-1")
        go_on.wait(30)

    kept = operations.prepare("launch", mission=None, summary={}, run=run, outcome=lambda result: result,
                              failure=lambda error: {"message": str(error)})
    started = operations.start(kept.prepared, "launch")
    try:
        deadline = time.monotonic() + 20
        while not operations.listing(mission="made-1") and time.monotonic() < deadline:
            time.sleep(0.05)
        (found,) = operations.listing(mission="made-1")
        assert found.state.value == "running" and found.operation == started.operation
    finally:
        go_on.set()
    assert operations.wait(started.operation, 10).mission == "made-1"


def test_a_step_on_the_login_node_has_its_log_on_the_missions_page(hosts, api):  # noqa: F811
    batch_dir, *_ = hosts
    body = api.get(f"/api/v1/missions/{batch_dir.name}").json()
    (setup,) = [row for row in body["steps"] if row["name"] == "setup"]
    assert setup["log"] == "logs/setup/login.out"
    assert all(row["log"] is None for row in body["experiments"])
    output = api.get(f"/api/v1/missions/{batch_dir.name}/experiments/setup/output", params={"follow": False})
    assert output.status_code == 200 and "environment ready" in output.text
