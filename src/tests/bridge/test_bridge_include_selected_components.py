"""Including only some components of a shared file, and no longer taking
one from it, through the API: the edit drawn before it is saved, the
change saved, and a config's sources saying what is taken."""

import pytest
import yaml

pytest.importorskip("fastapi")

from tests.bridge.conftest import PORT  # noqa: E402

SETTINGS = ("session_config: {rng_seed: 0, sessions_dir: runs, max_iterations: 2, device: cpu, "
            "components_package: naavik.components.builtin}\n")
HOOKS = "checkpointer: {checkpoint_every: 10}\nmetrics_recorder: {call_every: 3}\n"


@pytest.fixture
def api(api):
    """The bridge's client, its changes coming from the bridge's own page."""
    api.headers["Origin"] = f"http://127.0.0.1:{PORT}"
    return api


@pytest.fixture
def repository(bridge_repository):
    root = bridge_repository
    (root / "configs").mkdir()
    (root / "shared-components").mkdir()
    (root / "shared-components" / "hooks.yaml").write_text(HOOKS)
    return root


def _started(api, session):
    started = api.get(f"/api/v1/configs/{session}").json()
    return {"session_file": session,
            "sources": [{"path": source["path"], "sha256": source["sha256"]} for source in started["sources"]]}


def test_some_components_of_a_shared_file_are_drawn_before_and_included_when_saved(api, repository):
    (repository / "configs" / "a.yaml").write_text(SETTINGS)
    started = _started(api, "configs/a.yaml")
    taking = {"file": "shared-components/hooks.yaml", "components": ["metrics_recorder"]}

    resolved = api.post("/api/v1/configs/resolve", json={
        "base_file": "configs/a.yaml", "sources": started["sources"], "overrides": [], "includes": [taking]})
    saved = api.post("/api/v1/session-edits", json={
        **started, "changes": [{"kind": "include_shared", **taking}]})

    assert resolved.status_code == 200, resolved.text
    instances = [item["instance"] for item in resolved.json()["components"]]
    assert "metrics_recorder" in instances and "checkpointer" not in instances
    assert saved.status_code == 201, saved.text
    assert yaml.safe_load((repository / "configs/a.yaml").read_text())["includes"] == [
        {"file": "../shared-components/hooks.yaml", "components": ["metrics_recorder"]}]
    sources = api.get("/api/v1/configs/configs/a.yaml").json()["sources"]
    assert [source["components"] for source in sources] == [None, ["metrics_recorder"]]


def test_a_component_taken_from_a_shared_file_stops_being_taken_from_it(api, repository):
    (repository / "configs" / "a.yaml").write_text("includes: [../shared-components/hooks.yaml]\n" + SETTINGS)

    saved = api.post("/api/v1/session-edits", json={
        **_started(api, "configs/a.yaml"), "changes": [{"kind": "stop_taking_component", "entry": "checkpointer"}]})

    assert saved.status_code == 201, saved.text
    written = yaml.safe_load((repository / "configs/a.yaml").read_text())
    assert written["includes"] == [{"file": "../shared-components/hooks.yaml", "components": ["metrics_recorder"]}]
    assert written["checkpointer"] == {"checkpoint_every": 10}
