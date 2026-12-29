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


def test_the_launchs_own_overrides_and_varied_values_are_what_is_checked(api, repository):
    (repository / "session.yaml").write_text(SETTINGS)        # one process, on cuda
    started = api.get("/api/v1/configs/session.yaml").json()
    edit = {"base_file": "session.yaml", "overrides": [],
            "sources": [{"path": source["path"], "sha256": source["sha256"]} for source in started["sources"]]}

    def asked(api, gpus, rows=None):
        return api.post("/api/v1/session-edits/launch-check", json={"edit": edit, "gpus": gpus, **(rows or {})})

    (problem,) = asked(api, gpus=0).json()["problems"]
    assert "session_config.device is 'cuda' but the group requests no GPUs" in problem

    # Overridden for this launch, as a recipe's row has it: the session it runs asks for none.
    on_cpu = asked(api, gpus=0, rows={"overrides": [{"path": "session_config.device", "value": "cpu"}]}).json()
    assert (on_cpu["gpus_needed"], on_cpu["problems"]) == (0, [])

    # Varied: each experiment is checked, the most any needs is what is needed, a problem said once.
    varied = asked(api, gpus=0, rows={"vary": [{"path": "session_config.device", "values": ["cpu", "cuda", "cuda"]},
                                               {"path": "session_config.rng_seed", "values": [1, 2]}]}).json()
    assert varied["gpus_needed"] == 1 and varied["problems"] == [problem]
    every_on_cpu = asked(api, gpus=0, rows={"vary": [{"path": "session_config.device", "values": ["cpu"]}]}).json()
    assert (every_on_cpu["gpus_needed"], every_on_cpu["problems"]) == (0, [])
    # A device left to the launch is nobody's value yet: nothing is said of it until it is given.
    left = asked(api, gpus=0, rows={"overrides": [{"path": "session_config.device", "value": "ask_at_launch"}]}).json()
    assert left["problems"] == []
