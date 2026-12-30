"""The bridge's campaigns: listed with their files, made, files moved into
one, new sessions and missions in one, sharing a component between levels
through the session edit, launches by campaign, and what a
session_config holds. The bridge reflects `config_files`; these check the
API's shapes and that it passes everything through."""

from __future__ import annotations

import json
from pathlib import Path

import pytest

from tests.bridge.conftest import PORT

SETTINGS = {"rng_seed": 0, "sessions_dir": "runs", "max_iterations": 2, "device": "cpu",
            "components_package": "naavik.components.builtin"}
SESSION = ("session_config: {rng_seed: 0, sessions_dir: runs, max_iterations: 2, device: cpu, "
           "components_package: naavik.components.builtin}\n")


@pytest.fixture
def api(api):
    """The bridge's client, its changes coming from the bridge's own page."""
    api.headers["Origin"] = f"http://127.0.0.1:{PORT}"
    return api


@pytest.fixture
def repository(bridge_repository):
    root = bridge_repository
    (root / "naavik-project.yaml").write_text("code: {}\n")
    return root


def test_a_campaign_is_made_and_listed_with_its_files(api, repository):
    made = api.post("/api/v1/campaigns", json={"name": "vit", "description": "how ViTs scale"})
    assert made.status_code == 201, made.text
    assert made.json()["path"] == "campaigns/vit/campaign.yaml"

    session = api.post("/api/v1/sessions/new", json={"name": "small", "session_config": SETTINGS,
                                                      "campaign": "vit"})
    assert session.status_code == 201, session.text
    assert session.json()["path"] == "campaigns/vit/sessions/small.yaml"
    mission = api.post("/api/v1/mission-files/new", json={
        "name": "sweep", "campaign": "vit",
        "mission": {"jobs": {"main": {"recipes": [{"config_file": "campaigns/vit/sessions/small.yaml"}]}}}})
    assert mission.status_code == 201, mission.text
    assert mission.json()["path"] == "campaigns/vit/missions/sweep.yaml"

    listed = api.get("/api/v1/campaigns").json()
    assert listed == [{"name": "vit", "description": "how ViTs scale", "folder": "campaigns/vit", "problem": None,
                       "sessions": ["campaigns/vit/sessions/small.yaml"],
                       "missions": ["campaigns/vit/missions/sweep.yaml"], "shared_components": []}]
    assert api.get("/api/v1/campaigns/vit").json() == listed[0]
    assert api.get("/api/v1/campaigns/nothing").status_code == 404


@pytest.mark.parametrize("request_, body", [
    ("/api/v1/campaigns", {"name": "bad name"}),
    ("/api/v1/sessions/new", {"name": "s", "session_config": SETTINGS, "campaign": "nowhere"}),
    ("/api/v1/mission-files/new", {"name": "m", "mission": {"name": "no jobs"}}),
])
def test_what_cannot_be_made_is_refused_with_its_reason(api, repository, request_, body):
    response = api.post(request_, json=body)

    assert (response.status_code, response.json()["code"]) == (422, "invalid")


def test_a_mission_running_another_campaigns_session_is_refused(api, repository):
    api.post("/api/v1/campaigns", json={"name": "vit"})
    api.post("/api/v1/sessions/new", json={"name": "small", "session_config": SETTINGS})      # scratch

    response = api.post("/api/v1/mission-files/new", json={
        "name": "sweep", "campaign": "vit",
        "mission": {"jobs": {"main": {"recipes": [{"config_file": "campaigns/scratch/sessions/small.yaml"}]}}}})

    assert response.status_code == 422
    assert "runs only its own campaign's sessions" in json.dumps(response.json())


def test_files_are_moved_into_a_campaign_after_a_plan(api, repository):
    (repository / "configs").mkdir()
    (repository / "configs/a.yaml").write_text(SESSION)
    (repository / "missions").mkdir()
    (repository / "missions/m.yaml").write_text("jobs:\n  j:\n    recipes:\n      - config_file: configs/a.yaml\n")
    api.post("/api/v1/campaigns", json={"name": "vit"})
    move = {"paths": ["configs/a.yaml", "missions/m.yaml"], "campaign": "vit"}

    plan = api.post("/api/v1/campaign-moves/plan", json=move).json()

    assert plan["movable"] and plan["problems"] == []
    assert plan["moves"] == [{"source": "configs/a.yaml", "destination": "campaigns/vit/sessions/a.yaml"},
                             {"source": "missions/m.yaml", "destination": "campaigns/vit/missions/m.yaml"}]
    assert plan["rewritten"] == [{"file": "campaigns/vit/missions/m.yaml", "old": "configs/a.yaml",
                                  "new": "campaigns/vit/sessions/a.yaml"}]
    assert (repository / "configs/a.yaml").exists()

    moved = api.post("/api/v1/campaign-moves", json=move)

    assert moved.status_code == 201, moved.text
    assert (repository / "campaigns/vit/sessions/a.yaml").exists() and not (repository / "configs/a.yaml").exists()


def test_a_move_that_cannot_be_made_says_why(api, repository):
    (repository / "configs").mkdir()
    (repository / "configs/a.yaml").write_text(SESSION)

    plan = api.post("/api/v1/campaign-moves/plan", json={"paths": ["configs/a.yaml"], "campaign": "vit"}).json()
    moved = api.post("/api/v1/campaign-moves", json={"paths": ["configs/a.yaml"], "campaign": "vit"})

    assert not plan["movable"] and "no campaign vit" in plan["problems"][0]["message"]
    assert moved.status_code == 422 and (repository / "configs/a.yaml").exists()


def test_a_path_outside_the_repository_is_refused(api, repository):
    response = api.post("/api/v1/campaign-moves/plan", json={"paths": ["../outside.yaml"], "campaign": "vit"})

    assert response.status_code == 403


def test_a_component_is_shared_and_copied_back_through_the_session_edit(api, repository):
    api.post("/api/v1/campaigns", json={"name": "vit"})
    (repository / "campaigns/vit/sessions").mkdir(parents=True)
    session = repository / "campaigns/vit/sessions/small.yaml"
    session.write_text(SESSION + "checkpointer: {checkpoint_every: 10}\n")

    def edit(*changes):
        sources = api.get("/api/v1/configs/campaigns/vit/sessions/small.yaml").json()["sources"]
        return {"session_file": "campaigns/vit/sessions/small.yaml", "sources": sources, "changes": list(changes)}

    share = {"kind": "share_component", "entry": "checkpointer", "level": "campaign"}
    plan = api.post("/api/v1/session-edits/plan", json=edit(share)).json()
    assert plan["saveable"], plan["problems"]
    assert plan["placed"][0]["file"] == "campaigns/vit/shared-components/checkpointer.yaml"

    assert api.post("/api/v1/session-edits", json=edit(share)).status_code == 201
    assert api.get("/api/v1/campaigns/vit").json()["shared_components"] == [
        "campaigns/vit/shared-components/checkpointer.yaml"]

    copy = {"kind": "stop_taking_component", "entry": "checkpointer"}
    assert api.post("/api/v1/session-edits", json=edit(copy)).status_code == 201
    assert "checkpoint_every: 10" in session.read_text()


def test_a_change_without_a_kind_is_an_override(api, repository):
    (repository / "configs").mkdir()
    (repository / "configs/a.yaml").write_text(SESSION)
    sources = api.get("/api/v1/configs/configs/a.yaml").json()["sources"]

    plan = api.post("/api/v1/session-edits/plan", json={
        "session_file": "configs/a.yaml", "sources": sources,
        "changes": [{"override": {"path": "session_config.rng_seed", "value": {"text": "3", "tag": "int"}}}]}).json()

    assert plan["saveable"], plan["problems"]


def test_an_unknown_change_kind_is_refused(api, repository):
    (repository / "configs").mkdir()
    (repository / "configs/a.yaml").write_text(SESSION)
    sources = api.get("/api/v1/configs/configs/a.yaml").json()["sources"]

    response = api.post("/api/v1/session-edits/plan", json={
        "session_file": "configs/a.yaml", "sources": sources, "changes": [{"kind": "explode", "entry": "x"}]})

    assert response.status_code == 422


def test_what_a_session_config_holds_is_served(api):
    from naavik.session.config import RUN_LENGTH_FIELDS

    described = api.get("/api/v1/session-config").json()

    assert set(described["required"]) == {"rng_seed", "sessions_dir", "components_package"}
    assert described["optional"]["device"] == "cpu"
    assert described["run_length"] == list(RUN_LENGTH_FIELDS)


def test_launches_are_listed_with_their_campaign(api, repository, tmp_path, monkeypatch):
    monkeypatch.setenv("XDG_STATE_HOME", str(tmp_path / "state"))
    from naavik.launcher.services.receipt import default_receipts_dir

    receipts = Path(default_receipts_dir())
    receipts.mkdir(parents=True)
    for batch_id, manifest in (("vit-1", "campaigns/vit/missions/m.yaml"), ("old-1", "missions/m.yaml")):
        (receipts / f"{batch_id}.json").write_text(json.dumps({
            "batch_id": batch_id, "batch_dir": f"/scratch/{batch_id}", "status": "submitted", "staged": True,
            "nodes": {}, "profile": "cluster", "created": "2026-12-01T09:00:00+00:00", "task_count": 1,
            "ssh_host": "cluster", "manifest": manifest, "repository": str(repository)}))

    listed = api.get("/api/v1/missions").json()["items"]
    only = api.get("/api/v1/missions", params={"campaign": "vit"}).json()["items"]

    assert {item["mission"]: item["campaign"] for item in listed} == {"vit-1": "vit", "old-1": None}
    assert [item["mission"] for item in only] == ["vit-1"]


def test_the_files_outside_campaigns_are_the_shared_components_and_those_to_move(api, repository):
    files = {"configs/a.yaml": "includes: [../shared-components/data.yaml]\n" + SESSION,
             "configs/common/opt.yaml": "optimizer: {}\n",
             "configs/b.yaml": "includes: [common/opt.yaml]\n" + SESSION,
             "missions/m.yaml": "jobs:\n  j:\n    recipes:\n      - config_file: configs/a.yaml\n",
             "shared-components/data.yaml": "data: {}\n",
             "campaigns/vit/campaign.yaml": "", "campaigns/vit/sessions/s.yaml": SESSION}
    for name, text in files.items():
        (repository / name).parent.mkdir(parents=True, exist_ok=True)
        (repository / name).write_text(text)

    outside = api.get("/api/v1/outside-campaigns").json()

    assert outside == {"shared_components": ["shared-components/data.yaml"],
                       "in_no_campaign": ["configs/a.yaml", "configs/b.yaml", "configs/common/opt.yaml",
                                          "missions/m.yaml"]}



def test_a_shared_file_moves_between_its_campaign_and_the_global_components(api, repository):
    for name in ("vit", "resnet"):
        api.post("/api/v1/campaigns", json={"name": name})
    files = {
        "campaigns/vit/sessions/small.yaml": "includes: [../shared-components/optim.yaml]\n" + SESSION,
        "campaigns/vit/shared-components/optim.yaml": "checkpointer: {checkpoint_every: 10}\n",
        "campaigns/resnet/sessions/big.yaml": SESSION,
    }
    for name, text in files.items():
        (repository / name).parent.mkdir(parents=True, exist_ok=True)
        (repository / name).write_text(text)
    share = {"paths": ["campaigns/vit/shared-components/optim.yaml"], "level": "repository"}

    plan = api.post("/api/v1/shared-file-moves/plan", json=share).json()

    assert plan["movable"], plan["problems"]
    assert plan["campaign"] is None
    assert plan["moves"] == [{"source": "campaigns/vit/shared-components/optim.yaml",
                              "destination": "shared-components/optim.yaml"}]
    assert plan["rewritten"] == [{"file": "campaigns/vit/sessions/small.yaml", "old": "../shared-components/optim.yaml",
                                  "new": "../../../shared-components/optim.yaml"}]
    assert api.post("/api/v1/shared-file-moves", json=share).status_code == 201
    assert "shared-components/optim.yaml" in api.get("/api/v1/outside-campaigns").json()["shared_components"]

    # Used by resnet too, it cannot come back into vit; used by vit only, it can.
    (repository / "campaigns/resnet/sessions/big.yaml").write_text(
        "includes: [../../../shared-components/optim.yaml]\n" + SESSION)
    back = {"paths": ["shared-components/optim.yaml"], "level": "campaign", "campaign": "vit"}
    refused = api.post("/api/v1/shared-file-moves/plan", json=back).json()
    assert not refused["movable"] and "campaigns/resnet/sessions/big.yaml" in refused["problems"][0]["message"]
    assert api.post("/api/v1/shared-file-moves", json=back).status_code == 422
    (repository / "campaigns/resnet/sessions/big.yaml").write_text(SESSION)
    assert api.post("/api/v1/shared-file-moves", json=back).status_code == 201
    assert api.get("/api/v1/campaigns/vit").json()["shared_components"] == ["campaigns/vit/shared-components/optim.yaml"]


@pytest.mark.parametrize("body", [
    {"paths": ["shared-components/a.yaml"], "level": "campaign"},
    {"paths": ["shared-components/a.yaml"], "level": "repository", "campaign": "vit"},
    {"paths": ["shared-components/a.yaml"], "level": "everywhere"},
])
def test_a_shared_file_move_needs_a_campaign_with_its_level_only(api, repository, body):
    assert api.post("/api/v1/shared-file-moves/plan", json=body).status_code == 422
