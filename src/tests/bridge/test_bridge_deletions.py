"""Deleting through the bridge (`/deletions`): planned first (what goes,
what blocks it, the results kept), made, listed, read and restored; a
launch's gone file brought back or followed."""

from __future__ import annotations

import json
import os
import subprocess
from pathlib import Path

import pytest

from tests.bridge.conftest import PORT

SESSION = ("session_config: {rng_seed: 0, sessions_dir: runs, max_iterations: 2, device: cpu, "
           "components_package: naavik.components.builtin}\n")
MISSION = "jobs:\n  j:\n    recipes:\n      - config_file: configs/a.yaml\n"
SWEEP_1 = "sweep-20261217T000001Z-000000000001"


@pytest.fixture
def api(api):
    """The bridge's client, its changes coming from the bridge's own page."""
    api.headers["Origin"] = f"http://127.0.0.1:{PORT}"
    return api


@pytest.fixture
def repository(bridge_repository, tmp_path, monkeypatch):
    monkeypatch.setenv("XDG_STATE_HOME", str(tmp_path / "state"))
    root = bridge_repository
    (root / "naavik-project.yaml").write_text("code: {}\n")
    for name, text in {"configs/a.yaml": SESSION, "missions/sweep.yaml": MISSION}.items():
        (root / name).parent.mkdir(parents=True, exist_ok=True)
        (root / name).write_text(text)
    return root


def _launch(repository: Path, sha: str | None = None) -> Path:
    from naavik.launcher.services.receipt import default_receipts_dir

    receipts = Path(default_receipts_dir())
    receipts.mkdir(parents=True, exist_ok=True)
    receipt = receipts / f"{SWEEP_1}.json"
    receipt.write_text(json.dumps({
        "batch_id": SWEEP_1, "batch_dir": f"/scratch/{SWEEP_1}", "status": "submitted", "nodes": {},
        "created": "2026-12-01T09:00:00+00:00", "manifest": "missions/sweep.yaml", "repository": str(repository),
        "profile": "gpu-box", **({"sha": sha} if sha else {})}))
    return receipt


def test_a_mission_is_deleted_after_a_plan_listed_read_and_restored(api, repository):
    receipt = _launch(repository)
    targets = {"files": ["missions/sweep.yaml"]}

    plan = api.post("/api/v1/deletions/plan", json=targets)
    assert plan.status_code == 200, plan.text
    assert plan.json() == {"files": ["missions/sweep.yaml"], "launches": [SWEEP_1], "blocked_by": [],
                           "kept": [{"launch": SWEEP_1, "host": "gpu-box"}], "warnings": [plan.json()["warnings"][0]],
                           "problems": [], "deletable": True}
    assert (repository / "missions/sweep.yaml").exists()

    made = api.post("/api/v1/deletions", json=targets)
    assert made.status_code == 201, made.text
    deletion = made.json()
    assert deletion["gone"] and [item["path"] for item in deletion["files"]] == ["missions/sweep.yaml"]
    assert deletion["launches"] == [{"launch": SWEEP_1, "back": False}]
    assert not (repository / "missions/sweep.yaml").exists() and not receipt.exists()

    assert [item["id"] for item in api.get("/api/v1/deletions").json()] == [deletion["id"]]
    assert [item["id"] for item in api.get("/api/v1/deletions", params={"file": "missions/sweep.yaml"}).json()] == [
        deletion["id"]]
    assert api.get("/api/v1/deletions", params={"launch": "other"}).json() == []
    assert api.get(f"/api/v1/deletions/{deletion['id']}").json()["id"] == deletion["id"]
    text = api.get(f"/api/v1/deletions/{deletion['id']}/files/missions/sweep.yaml")
    assert text.json() == {"path": "missions/sweep.yaml", "text": MISSION}

    planned = api.post(f"/api/v1/deletions/{deletion['id']}/restore/plan").json()
    assert planned == {"deletion": deletion["id"], "files": ["missions/sweep.yaml"], "launches": [SWEEP_1],
                       "problems": [], "restorable": True}
    restored = api.post(f"/api/v1/deletions/{deletion['id']}/restore")
    assert restored.status_code == 200, restored.text
    assert not restored.json()["gone"] and restored.json()["restored"] is not None
    assert (repository / "missions/sweep.yaml").read_text() == MISSION and receipt.exists()


def test_what_blocks_a_deletion_is_planned_and_the_deletion_refused(api, repository):
    plan = api.post("/api/v1/deletions/plan", json={"files": ["configs/a.yaml"]}).json()
    assert plan["deletable"] is False
    assert plan["blocked_by"] == [{"kind": "file", "name": "missions/sweep.yaml", "reason": "runs",
                                   "of": "configs/a.yaml"}]

    refused = api.post("/api/v1/deletions", json={"files": ["configs/a.yaml"]})
    assert refused.status_code == 409 and "missions/sweep.yaml runs configs/a.yaml" in refused.text
    assert (repository / "configs/a.yaml").exists()


def test_a_restore_onto_a_file_is_refused_and_an_unknown_deletion_is_not_found(api, repository):
    deletion = api.post("/api/v1/deletions", json={"files": ["missions/sweep.yaml"]}).json()
    (repository / "missions").mkdir()
    (repository / "missions/sweep.yaml").write_text("jobs: {}\n")

    plan = api.post(f"/api/v1/deletions/{deletion['id']}/restore/plan").json()
    assert not plan["restorable"] and "is a file again" in plan["problems"][0]["message"]
    assert api.post(f"/api/v1/deletions/{deletion['id']}/restore").status_code == 409
    assert api.get("/api/v1/deletions/nope").status_code == 404
    assert api.get(f"/api/v1/deletions/{deletion['id']}/files/configs/a.yaml").status_code == 404


def _commit(repository: Path) -> str:
    environment = {**os.environ, "GIT_AUTHOR_NAME": "t", "GIT_AUTHOR_EMAIL": "t@t", "GIT_COMMITTER_NAME": "t",
                   "GIT_COMMITTER_EMAIL": "t@t"}
    subprocess.run(["git", "-C", str(repository), "add", "-A"], check=True, env=environment)
    subprocess.run(["git", "-C", str(repository), "commit", "-q", "-m", "files"], check=True, env=environment)
    return subprocess.run(["git", "-C", str(repository), "rev-parse", "HEAD"], check=True, capture_output=True,
                          text=True).stdout.strip()


def test_a_launchs_gone_file_is_brought_back_or_followed(api, repository):
    _launch(repository, sha=_commit(repository))
    os.remove(repository / "missions/sweep.yaml")

    brought = api.post("/api/v1/launched-files/bring-back", json={"launch": SWEEP_1})
    assert brought.status_code == 201 and brought.json() == {"path": "missions/sweep.yaml"}
    assert (repository / "missions/sweep.yaml").read_text() == MISSION

    os.rename(repository / "missions/sweep.yaml", repository / "missions/grid.yaml")
    followed = api.post("/api/v1/launched-files/file-now", json={"launched": "missions/sweep.yaml",
                                                                 "now": "missions/grid.yaml"})
    assert followed.status_code == 204, followed.text
    launches = api.get("/api/v1/missions", params={"launched_file": "missions/grid.yaml"}).json()["items"]
    assert [item["mission"] for item in launches] == [SWEEP_1]
