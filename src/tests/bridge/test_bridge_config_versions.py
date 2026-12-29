"""Config versions through the API: saves recorded with who made them,
undo, redo and restore of a session's changes, and their refusals."""

from pathlib import Path

import pytest

pytest.importorskip("fastapi")

from tests.bridge.conftest import PORT  # noqa: E402

SETTINGS = ("session_config: {rng_seed: 0, sessions_dir: runs, max_iterations: 2, device: cpu, "
            "components_package: naavik.components.builtin}\n")
FRAGMENT = "checkpointer:\n  checkpoint_every: 10\n"
SESSIONS = "session-configs"


@pytest.fixture
def api(api):
    """The bridge's client, its changes coming from the bridge's own page."""
    api.headers["Origin"] = f"http://127.0.0.1:{PORT}"
    return api


@pytest.fixture
def repository(bridge_repository):
    root = bridge_repository
    (root / "configs" / "common").mkdir(parents=True)
    (root / "configs" / "common" / "checkpoints.yaml").write_text(FRAGMENT)
    for name in ("a", "b"):
        (root / "configs" / f"{name}.yaml").write_text("includes: [common/checkpoints.yaml]\n" + SETTINGS)
    (root / "naavik-project.yaml").write_text("code: {}\n")
    return root


def save(api, value, scope="shared", session="configs/a.yaml", **extra):
    started = api.get(f"/api/v1/configs/{session}").json()
    body = {"session_file": session, "sources": [{"path": s["path"], "sha256": s["sha256"]} for s in started["sources"]],
            "changes": [{"override": {"component": "checkpointer", "path": "checkpoint_every",
                                      "value": {"text": str(value), "tag": "int"}}, "scope": scope}], **extra}
    response = api.post("/api/v1/session-edits", json=body)
    assert response.status_code == 201, response.text
    return response.json()


def versions(api, **query):
    response = api.get("/api/v1/config-versions", params={"kind": SESSIONS, **query})
    assert response.status_code == 200, response.text
    return response.json()


def test_a_canvas_save_is_recorded_and_its_version_answered(api, repository):
    (saved,) = save(api, 20)

    assert saved["history_problem"] is None
    newest = versions(api)[0]
    assert newest["id"] == saved["version"] and newest["origin"] == "canvas"
    assert newest["files"] == ["configs/common/checkpoints.yaml"] and newest["about"] == ["configs/a.yaml"]
    assert "also changes 1 other session" in newest["summary"]
    assert [v["id"] for v in versions(api, file="configs/common/checkpoints.yaml", limit=1)] == [saved["version"]]
    assert versions(api, before=saved["version"])[0]["origin"] == "first recorded"


def test_undo_and_redo_of_a_session_through_the_api(api, repository):
    (saved,) = save(api, 20)
    state = api.get("/api/v1/config-versions/undo-state", params={"kind": SESSIONS, "file": "configs/a.yaml"}).json()
    assert state["undo"]["id"] == saved["version"] and state["redo"] is None and not state["changed_outside"]

    undone = api.post("/api/v1/config-versions/undo", json={"kind": SESSIONS, "file": "configs/a.yaml"})
    assert undone.status_code == 200, undone.text
    assert undone.json()["undoes"] == saved["version"]
    assert (repository / "configs/common/checkpoints.yaml").read_text() == FRAGMENT

    nothing = api.post("/api/v1/config-versions/undo", json={"kind": SESSIONS, "file": "configs/a.yaml"})
    assert (nothing.status_code, nothing.json()["code"]) == (409, "nothing_to_undo")
    redone = api.post("/api/v1/config-versions/redo", json={"kind": SESSIONS, "file": "configs/a.yaml"})
    assert redone.status_code == 200 and "checkpoint_every: 20" in (
        repository / "configs/common/checkpoints.yaml").read_text()


def test_undo_over_a_change_made_since_is_a_conflict(api, repository):
    save(api, 20)
    save(api, 30, session="configs/b.yaml")

    refused = api.post("/api/v1/config-versions/undo", json={"kind": SESSIONS, "file": "configs/a.yaml"})

    assert (refused.status_code, refused.json()["code"]) == (409, "conflict")
    assert refused.json()["problems"][0]["location"]["file"] == "configs/common/checkpoints.yaml"
    assert "checkpoint_every: 30" in (repository / "configs/common/checkpoints.yaml").read_text()


def test_the_difference_and_a_restore_through_the_api(api, repository):
    (first,) = save(api, 20)
    save(api, 30)

    changes = api.get(f"/api/v1/config-versions/{first['version']}/difference", params={"kind": SESSIONS}).json()
    assert [c["path"] for c in changes] == ["configs/common/checkpoints.yaml"]
    assert "-  checkpoint_every: 20" in changes[0]["difference"] and "+  checkpoint_every: 30" in changes[0]["difference"]

    restored = api.post("/api/v1/config-versions/restore", json={"kind": SESSIONS, "version": first["version"]})
    assert restored.status_code == 200, restored.text
    assert restored.json()["restores"] == first["version"]
    assert "checkpoint_every: 20" in (repository / "configs/common/checkpoints.yaml").read_text()
    again = api.post("/api/v1/config-versions/restore", json={"kind": SESSIONS, "version": first["version"]})
    assert again.status_code == 200 and again.json() is None
    missing = api.post("/api/v1/config-versions/restore", json={"kind": SESSIONS, "version": "0123abcd"})
    assert (missing.status_code, missing.json()["code"]) == (404, "not_found")


def test_a_save_without_history_is_not_recorded(api, repository):
    (saved,) = save(api, 20, without_history=True)
    assert saved["version"] is None and versions(api) == []


def test_when_history_cannot_record_the_save_is_refused_and_nothing_written(api, repository, tmp_path, monkeypatch):
    blocked = tmp_path / "not-a-folder"
    blocked.write_text("")
    monkeypatch.setenv("XDG_STATE_HOME", str(blocked))
    started = api.get("/api/v1/configs/configs/a.yaml").json()
    body = {"session_file": "configs/a.yaml",
            "sources": [{"path": s["path"], "sha256": s["sha256"]} for s in started["sources"]],
            "changes": [{"override": {"component": "checkpointer", "path": "checkpoint_every",
                                      "value": {"text": "20", "tag": "int"}}, "scope": "shared"}]}

    refused = api.post("/api/v1/session-edits", json=body)

    assert (refused.status_code, refused.json()["code"]) == (503, "history_unavailable")
    assert (repository / "configs/common/checkpoints.yaml").read_text() == FRAGMENT
    assert api.post("/api/v1/session-edits", json={**body, "without_history": True}).status_code == 201


def test_mission_file_saves_go_to_their_own_history(api, repository):
    (repository / "missions").mkdir()
    mission = {"jobs": {"short": {"recipes": [{"config_file": "configs/a.yaml"}]}}}
    saved = api.post("/api/v1/mission-files", json={"path": "missions/sweep.yaml", "mission": mission})
    assert saved.status_code == 201, saved.text
    assert saved.json()["version"]

    recorded = api.get("/api/v1/config-versions", params={"kind": "mission-files"}).json()
    assert recorded[0]["origin"] == "mission editor" and recorded[0]["files"] == ["missions/sweep.yaml"]
    assert versions(api) == []
    unknown = api.get("/api/v1/config-versions", params={"kind": "everything"})
    assert unknown.status_code == 422


def test_a_mission_files_history_marks_the_versions_launches_ran(api, repository, tmp_path, monkeypatch):
    from naavik.launcher.services.mission_file_versions import content_version
    from tests.bridge.test_bridge_mission_file_versions import write_receipt

    monkeypatch.setenv("XDG_STATE_HOME", str(tmp_path / "state"))
    from naavik.launcher.services.receipt import default_receipts_dir

    receipts = Path(default_receipts_dir())
    receipts.mkdir(parents=True)
    (repository / "missions").mkdir()
    path = "missions/sweep.yaml"
    mission = {"jobs": {"short": {"recipes": [{"config_file": "configs/a.yaml"}]}}}
    first = api.post("/api/v1/mission-files", json={"path": path, "mission": mission}).json()
    launched = content_version(str(repository), (repository / path).read_bytes())
    write_receipt(receipts, "sweep-1", repository, manifest=path, mission_file_version=launched)
    mission["note"] = "longer"
    api.post("/api/v1/mission-files", json={"path": path, "mission": mission, "expected_sha256": first["sha256"]})

    listed = api.get("/api/v1/config-versions", params={"kind": "mission-files", "file": path}).json()

    assert [item["launches"] for item in listed] == [[], ["sweep-1"]]
    change = api.get(f"/api/v1/config-versions/{listed[1]['id']}/difference",
                     params={"kind": "mission-files", "to": listed[0]["id"]}).json()
    assert [item["path"] for item in change] == [path] and "+note: longer" in change[0]["difference"]
