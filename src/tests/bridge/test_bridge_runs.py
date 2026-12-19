"""The run registry's API over three recorded launches."""

import os

import pytest

pytest.importorskip("fastapi")

from tests.runs.test_cli import recorded  # noqa: F401,E402 (fixture)
from tests.runs.test_engine_records import components  # noqa: F401,E402 (fixture)


def test_runs_are_listed_newest_first_a_page_at_a_time(recorded, api):
    registry, ids = recorded
    first = api.get("/api/v1/runs", params={"limit": 2}).json()
    assert first["registry"] == str(registry) and first["problems"] == []
    second = api.get("/api/v1/runs", params={"cursor": first["next_cursor"]}).json()
    listed = [item["run_id"] for item in first["items"] + second["items"]]
    assert listed == sorted(ids, reverse=True) and second["next_cursor"] is None
    states = {item["run_id"]: item["state"] for item in first["items"] + second["items"]}
    assert states[ids[0]] == "done" and states[ids[2]] == "failed"
    assert all(item["launch"]["command"] and item["started"] for item in first["items"])


def test_runs_are_listed_by_state(recorded, api):
    _, ids = recorded
    failed = api.get("/api/v1/runs", params={"state": "failed"}).json()
    assert [item["run_id"] for item in failed["items"]] == [ids[2]]
    assert api.get("/api/v1/runs", params={"state": "running"}).json()["items"] == []


def test_a_run_is_shown_by_the_start_of_its_id(recorded, api):
    _, (first, *_) = recorded
    body = api.get(f"/api/v1/runs/{first[:-4]}").json()
    assert body["summary"]["run_id"] == first and body["record"]["run_id"] == first
    assert body["config"]["optimizer"]["optimizer"]["kwargs"]["lr"] == 0.1
    assert isinstance(body["events"], list) and isinstance(body["checkpoints"], list)


def test_two_runs_differ_in_what_was_changed(recorded, api):
    _, (first, second, _) = recorded
    body = api.get(f"/api/v1/runs/{first}/diff/{second}").json()
    assert {"key": "optimizer.optimizer.kwargs.lr", "left": 0.1, "right": 0.2,
            "in_left": True, "in_right": True} in body["config"]
    assert "ddp.master_port" in body["not_compared"] and body["code"] is None
    compared = api.get(f"/api/v1/runs/{first}/diff/{second}", params={"all_keys": True}).json()
    assert "ddp.master_port" in {change["key"] for change in compared["config"]}
    assert compared["not_compared"] == []


def test_an_unknown_run_is_not_found_and_a_shared_prefix_is_ambiguous(recorded, api):
    _, ids = recorded
    response = api.get("/api/v1/runs/ZZZZ")
    assert response.status_code == 404 and response.json()["code"] == "not_found"
    response = api.get(f"/api/v1/runs/{os.path.commonprefix(ids)}")
    assert response.status_code == 409 and response.json()["code"] == "ambiguous"


def test_a_turned_off_registry_is_said(api, monkeypatch):
    monkeypatch.delenv("TRAINING_FRAMEWORK_RUNS", raising=False)
    monkeypatch.setenv("NAAVIK_RUNS", "off")
    response = api.get("/api/v1/runs")
    assert response.status_code == 404 and response.json()["code"] == "registry_off"
