"""`POST /sessions/new/check`: a new session file checked before it is
written, each problem on its field, the components package imported by the
repository's own code; `POST /sessions/new` refuses what the check finds."""

import pytest

from tests.bridge.conftest import PORT

SETTINGS = {"rng_seed": 0, "sessions_dir": "runs", "max_iterations": 2,
            "components_package": "naavik.components.builtin"}


@pytest.fixture
def api(api):
    """The bridge's client, its changes coming from the bridge's own page."""
    api.headers["Origin"] = f"http://127.0.0.1:{PORT}"
    return api


def test_a_valid_new_session_is_saveable_and_nothing_is_written(api, bridge_repository):
    checked = api.post("/api/v1/sessions/new/check", json={"name": "vit/small", "session_config": SETTINGS})

    assert checked.status_code == 200, checked.text
    assert checked.json() == {"path": "campaigns/scratch/sessions/vit/small.yaml", "field_problems": {},
                              "problems": [], "saveable": True, "components_package": "naavik.components.builtin"}
    assert not (bridge_repository / "campaigns").exists()


def test_a_package_the_project_cannot_import_is_said_on_its_field_and_not_written(api, bridge_repository):
    settings = {**SETTINGS, "components_package": "no_such_project.components"}

    checked = api.post("/api/v1/sessions/new/check", json={"name": "small", "session_config": settings}).json()

    assert not checked["saveable"]
    [message] = checked["field_problems"]["session_config.components_package"]
    assert "cannot import the components package no_such_project.components" in message
    created = api.post("/api/v1/sessions/new", json={"name": "small", "session_config": settings})
    assert (created.status_code, created.json()["code"]) == (422, "invalid")
    [problem] = created.json()["problems"]
    assert problem["location"]["path"] == ["session_config", "components_package"]
    assert not (bridge_repository / "campaigns").exists()


def test_fields_are_checked_without_asking_the_project(api):
    checked = api.post("/api/v1/sessions/new/check", json={
        "name": "../outside", "session_config": {**SETTINGS, "rng_seed": "zero"}}).json()

    assert set(checked["field_problems"]) == {"name", "session_config.rng_seed"}


def test_the_run_length_fields_are_those_of_the_session_type(api):
    assert api.get("/api/v1/session-config").json()["run_length"] == ["max_iterations", "epochs"]
    assert api.get("/api/v1/session-config", params={"session_type": "training"}).json()["run_length"] == [
        "max_iterations", "epochs"]
    # An analysis takes no run length: it runs one pass.
    described = api.get("/api/v1/session-config", params={"session_type": "analysis"})
    assert described.status_code == 200, described.text
    assert described.json()["run_length"] == []

    settings = {name: value for name, value in SETTINGS.items() if name != "max_iterations"}
    checked = api.post("/api/v1/sessions/new/check",
                       json={"name": "probe", "session_type": "analysis", "session_config": settings}).json()
    assert checked["saveable"], checked
