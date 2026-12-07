"""Launches grouped by a value of their experiments' sessions
(`GET /missions?session_path=`), and the places that differ between them
(`GET /missions/session-paths`)."""

import json
from pathlib import Path

import pytest

pytest.importorskip("fastapi")

BASE = {"session_config": {"max_iterations": 100, "rng_seed": 0},
        "optimizer": {"lr": 0.1},
        "param_groups": [{"name": "head", "lr": 0.1}, {"name": "body", "lr": 0.2}]}


@pytest.fixture
def receipts(tmp_path, monkeypatch):
    monkeypatch.setenv("XDG_STATE_HOME", str(tmp_path / "state"))
    from naavik.launcher.services.receipt import default_receipts_dir

    folder = Path(default_receipts_dir())
    folder.mkdir(parents=True)

    def write(batch_id, created, sessions=None, **more):
        receipt = {"batch_id": batch_id, "batch_dir": f"/scratch/{batch_id}", "status": "submitted", "staged": True,
                   "nodes": {}, "profile": "cluster", "created": created, "task_count": 2, "ssh_host": "cluster"}
        if sessions is not None:
            receipt["experiment_sessions"] = sessions
        receipt.update(more)
        (folder / f"{batch_id}.json").write_text(json.dumps(receipt))

    return write


def values(api, path):
    response = api.get("/api/v1/missions", params={"session_path": path} if path else {})
    assert response.status_code == 200, response.text
    return {item["mission"]: item["session_values"] for item in response.json()["items"]}


def test_each_launch_is_listed_with_the_values_its_experiments_have_at_a_place(api, receipts):
    receipts("sweep", "2026-12-03T09:00:00+00:00", {"base": BASE, "changes": {
        "run/seeds/000": [], "run/seeds/001": [{"path": ["session_config", "rng_seed"], "value": 1}]}})
    longer = {**BASE, "session_config": {"max_iterations": 200, "rng_seed": 0}}
    receipts("longer", "2026-12-02T09:00:00+00:00", {"base": longer, "changes": {"run/one/000": []}})
    receipts("from-before", "2026-12-01T09:00:00+00:00")

    assert values(api, "session_config.max_iterations") == {"sweep": [100], "longer": [200], "from-before": None}
    assert values(api, "session_config.rng_seed")["sweep"] == [0, 1]
    assert values(api, "param_groups[name=head].lr")["sweep"] == [0.1]
    # No experiment has that place.
    assert values(api, "optimizer.momentum")["sweep"] == []
    # Nothing asked.
    assert set(values(api, None).values()) == {None}


def test_the_places_that_differ_between_launches_are_those_to_group_by(api, receipts):
    head_lr = [{"path": ["param_groups", 0, "lr"], "value": 0.3}]
    receipts("sweep", "2026-12-03T09:00:00+00:00", {"base": BASE, "changes": {
        "run/seeds/000": [], "run/seeds/001": [{"path": ["session_config", "rng_seed"], "value": 1}]}})
    receipts("other", "2026-12-02T09:00:00+00:00", {"base": BASE, "changes": {
        "run/head/000": head_lr, "run/head/001": head_lr + [{"path": ["optimizer", "momentum"], "value": 0.9}]}})
    receipts("from-before", "2026-12-01T09:00:00+00:00")

    response = api.get("/api/v1/missions/session-paths")

    assert response.status_code == 200, response.text
    assert response.json()["paths"] == ["optimizer.momentum", "param_groups[name=head].lr", "session_config.rng_seed"]


def test_a_place_that_is_not_a_path_is_refused_and_a_malformed_record_is_an_unreadable_receipt(api, receipts):
    receipts("broken", "2026-12-03T09:00:00+00:00", {"base": BASE, "changes": {"run/a/000": [{"path": [], "value": 1}]}})

    assert 400 <= api.get("/api/v1/missions", params={"session_path": "a[b"}).status_code < 500
    (item,) = api.get("/api/v1/missions").json()["items"]
    assert item["status"] == "unreadable receipt"
    assert "malformed: experiment_sessions" in item["error"]
