"""Renaming a file through the bridge (`/file-renames`): planned first, then
carried out and recorded, with the launches made from it following it."""

from __future__ import annotations

import json
from pathlib import Path

import pytest

from tests.bridge.conftest import PORT

SESSION = ("session_config: {rng_seed: 0, sessions_dir: runs, max_iterations: 2, device: cpu, "
           "components_package: naavik.components.builtin}\n")
MISSION = "name: sweep\njobs:\n  j:\n    recipes:\n      - config_file: configs/a.yaml\n"


@pytest.fixture
def api(api):
    """The bridge's client, its changes coming from the bridge's own page."""
    api.headers["Origin"] = f"http://127.0.0.1:{PORT}"
    return api


@pytest.fixture
def repository(bridge_repository):
    root = bridge_repository
    (root / "naavik-project.yaml").write_text("code: {}\n")
    for name, text in {"configs/a.yaml": SESSION, "missions/sweep.yaml": MISSION}.items():
        (root / name).parent.mkdir(parents=True, exist_ok=True)
        (root / name).write_text(text)
    return root


def test_a_file_is_renamed_after_a_plan_and_its_launches_follow_it(api, repository, tmp_path, monkeypatch):
    monkeypatch.setenv("XDG_STATE_HOME", str(tmp_path / "state"))
    from naavik.launcher.services.receipt import default_receipts_dir

    receipts = Path(default_receipts_dir())
    receipts.mkdir(parents=True)
    (receipts / "sweep-1.json").write_text(json.dumps({
        "batch_id": "sweep-1", "batch_dir": "/scratch/sweep-1", "status": "submitted", "nodes": {},
        "created": "2026-12-01T09:00:00+00:00", "manifest": "missions/sweep.yaml", "repository": str(repository)}))
    rename = {"path": "missions/sweep.yaml", "name": "grid"}

    plan = api.post("/api/v1/file-renames/plan", json=rename).json()

    assert plan["movable"] and plan["moves"] == [{"source": "missions/sweep.yaml", "destination": "missions/grid.yaml"}]
    assert plan["mission_names"] == [{"file": "missions/grid.yaml", "old": "sweep", "new": "grid"}]
    assert (repository / "missions/sweep.yaml").exists()

    renamed = api.post("/api/v1/file-renames", json=rename)

    assert renamed.status_code == 201, renamed.text
    assert renamed.json()["version"] is not None
    assert not (repository / "missions/sweep.yaml").exists() and (repository / "missions/grid.yaml").exists()
    (launch,) = api.get("/api/v1/missions", params={"launched_file": "missions/grid.yaml"}).json()["items"]
    assert (launch["mission"], launch["launched_file"], launch["file_now"]) == (
        "sweep-1", "missions/sweep.yaml", "missions/grid.yaml")


def test_a_rename_that_cannot_be_made_says_why_and_writes_nothing(api, repository):
    rename = {"path": "configs/a.yaml", "name": "../b"}

    plan = api.post("/api/v1/file-renames/plan", json=rename).json()
    renamed = api.post("/api/v1/file-renames", json=rename)

    assert not plan["movable"] and "is not a file name" in plan["problems"][0]["message"]
    assert renamed.status_code == 422 and (repository / "configs/a.yaml").exists()


def test_a_rename_without_history_is_refused(api, repository):
    renamed = api.post("/api/v1/file-renames", json={"path": "configs/a.yaml", "name": "b", "without_history": True})

    assert renamed.status_code >= 400 and "version history" in renamed.text
    assert (repository / "configs/a.yaml").exists() and not (repository / "configs/b.yaml").exists()


def test_a_path_outside_the_repository_is_refused(api, repository):
    assert api.post("/api/v1/file-renames/plan", json={"path": "../outside.yaml", "name": "b"}).status_code == 403


def test_undoing_and_redoing_a_rename_say_where_its_file_went(api, repository):
    api.post("/api/v1/file-renames", json={"path": "configs/a.yaml", "name": "b"})
    step = {"kind": "session-configs", "file": "configs/b.yaml"}

    undone = api.post("/api/v1/config-versions/undo", json=step)

    assert undone.status_code == 200, undone.text
    assert undone.json()["moves"] == [{"source": "configs/b.yaml", "destination": "configs/a.yaml"}]
    assert (repository / "configs/a.yaml").exists() and not (repository / "configs/b.yaml").exists()

    redone = api.post("/api/v1/config-versions/redo", json={**step, "file": "configs/a.yaml"}).json()

    assert redone["moves"] == [{"source": "configs/a.yaml", "destination": "configs/b.yaml"}]


def test_undoing_an_edit_moves_nothing(api, repository):
    text = SESSION.replace("rng_seed: 0", "rng_seed: 1")
    api.post("/api/v1/file-renames", json={"path": "configs/a.yaml", "name": "b"})
    api.post("/api/v1/config-versions/undo", json={"kind": "session-configs", "file": "configs/b.yaml"})
    (repository / "configs/a.yaml").write_text(text)
    first = api.get("/api/v1/config-versions", params={"kind": "session-configs", "file": "configs/a.yaml"}).json()[-1]
    api.post("/api/v1/config-versions/restore", json={"kind": "session-configs", "version": first["id"], "files": ["configs/a.yaml"]})

    undone = api.post("/api/v1/config-versions/undo", json={"kind": "session-configs", "file": "configs/a.yaml"}).json()

    assert undone["moves"] == [] and "rng_seed: 1" in (repository / "configs/a.yaml").read_text()
