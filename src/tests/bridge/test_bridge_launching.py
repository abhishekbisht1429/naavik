"""A mission that is launching, as the API tells it, and what the bridge's
own operations hold a mission as."""

from __future__ import annotations

import json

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
