"""The launch dialog's check of GPUs against the session an edit makes
(`POST /session-edits/launch-check`)."""

import pytest
import yaml

pytest.importorskip("fastapi")

HOSTS = {"default_host": "box", "hosts": {"box": {
    "connection": "local", "scheduler": {"builtin": {"gpus": 2}}, "missions_directory": "/d/m", "datasets_directory": "/d/s"}}}
SETTINGS = "session_config: {rng_seed: 0, sessions_dir: runs, max_iterations: 1, device: cuda}\n"


@pytest.fixture
def api(api):
    api.headers["Origin"] = str(api.base_url).rstrip("/")
    return api


@pytest.fixture
def repository(bridge_repository, tmp_path, monkeypatch):
    folder = tmp_path / "config" / "naavik"
    folder.mkdir(parents=True)
    monkeypatch.setenv("XDG_CONFIG_HOME", str(tmp_path / "config"))
    (folder / "hosts.yaml").write_text(yaml.safe_dump(HOSTS))
    (bridge_repository / "naavik-project.yaml").write_text("code: {}\n")
    (bridge_repository / "session.yaml").write_text("ddp: {world_size: 2, backend: nccl}\n" + SETTINGS)
    return bridge_repository


def asked(api, overrides=(), **choices):
    started = api.get("/api/v1/configs/session.yaml").json()
    edit = {"base_file": "session.yaml", "overrides": list(overrides),
            "sources": [{"path": source["path"], "sha256": source["sha256"]} for source in started["sources"]]}
    return api.post("/api/v1/session-edits/launch-check", json={"edit": edit, **choices})


def test_the_gpus_chosen_are_checked_against_the_session_the_edit_makes(api, repository):
    fits = asked(api, gpus=2)
    assert fits.status_code == 200, fits.text
    assert fits.json() == {"warnings": [], "gpus_needed": 2, "problems": []}

    (problem,) = asked(api, gpus=3).json()["problems"]
    assert "world_size == gpus" in problem
    # An override not saved yet is what is checked.
    grown = asked(api, [{"path": "ddp.world_size", "value": {"text": "3", "tag": "int"}}], gpus=3).json()
    assert (grown["gpus_needed"], grown["problems"]) == (3, [])
    # None chosen: the host's pool of 2.
    (problem,) = asked(api, [{"path": "ddp.world_size", "value": {"text": "4", "tag": "int"}}]).json()["problems"]
    assert "the 2 GPU(s)" in problem


def test_a_host_that_is_not_known_or_a_changed_file_is_refused(api, repository):
    assert asked(api, host="nowhere").status_code == 422
    assert asked(api, gpus=-1).status_code == 422
    started = api.get("/api/v1/configs/session.yaml").json()
    (repository / "session.yaml").write_text("ddp: {world_size: 1, backend: nccl}\n" + SETTINGS)
    edit = {"base_file": "session.yaml", "overrides": [],
            "sources": [{"path": source["path"], "sha256": source["sha256"]} for source in started["sources"]]}
    refused = api.post("/api/v1/session-edits/launch-check", json={"edit": edit})
    assert refused.status_code == 409
    assert "has changed since the edit started" in refused.text
