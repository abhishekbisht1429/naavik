"""Including only some components of a shared file, and no longer taking
one from it, through the API: the edit drawn before it is saved, the
change saved, and a config's sources saying what is taken."""

import pytest
import yaml

pytest.importorskip("fastapi")

from tests.bridge.conftest import PORT  # noqa: E402

SETTINGS = ("session_config: {rng_seed: 0, sessions_dir: runs, max_iterations: 2, device: cpu, "
            "components_package: naavik.components.builtin}\n")
HOOKS = "checkpointer: {checkpoint_every: 10}\ndata_recorder: {scalars: {call_every: 3}}\n"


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
    taking = {"file": "shared-components/hooks.yaml", "components": ["data_recorder"]}

    resolved = api.post("/api/v1/configs/resolve", json={
        "base_file": "configs/a.yaml", "sources": started["sources"], "overrides": [], "includes": [taking]})
    saved = api.post("/api/v1/session-edits", json={
        **started, "changes": [{"kind": "include_shared", **taking}]})

    assert resolved.status_code == 200, resolved.text
    instances = [item["instance"] for item in resolved.json()["components"]]
    assert "data_recorder" in instances and "checkpointer" not in instances
    assert saved.status_code == 201, saved.text
    assert yaml.safe_load((repository / "configs/a.yaml").read_text())["includes"] == [
        {"file": "../shared-components/hooks.yaml", "components": ["data_recorder"]}]
    sources = api.get("/api/v1/configs/configs/a.yaml").json()["sources"]
    assert [source["components"] for source in sources] == [None, ["data_recorder"]]


def test_a_component_taken_from_a_shared_file_stops_being_taken_from_it(api, repository):
    (repository / "configs" / "a.yaml").write_text("includes: [../shared-components/hooks.yaml]\n" + SETTINGS)

    saved = api.post("/api/v1/session-edits", json={
        **_started(api, "configs/a.yaml"), "changes": [{"kind": "stop_taking_component", "entry": "checkpointer"}]})

    assert saved.status_code == 201, saved.text
    written = yaml.safe_load((repository / "configs/a.yaml").read_text())
    assert written["includes"] == [{"file": "../shared-components/hooks.yaml", "components": ["data_recorder"]}]
    assert written["checkpointer"] == {"checkpoint_every": 10}


def test_a_component_listed_under_its_group_is_taken_out_by_the_name_its_view_gives(api, repository):
    (repository / "shared-components/hooks.yaml").write_text(
        "hooks:\n  checkpointer: {checkpoint_every: 10}\n  data_recorder: {scalars: {call_every: 3}}\n")
    (repository / "configs" / "a.yaml").write_text(
        "includes: [../shared-components/hooks.yaml]\n" + SETTINGS + "hooks:\n  timer: {call_every: 4}\n")
    listed = {item["instance"]: item["path"] for item in api.get("/api/v1/configs/configs/a.yaml").json()["components"]}
    assert listed["checkpointer"] == ["hooks", "checkpointer"]

    saved = api.post("/api/v1/session-edits", json={
        **_started(api, "configs/a.yaml"), "changes": [{"kind": "stop_taking_component", "entry": "checkpointer"}]})

    assert saved.status_code == 201, saved.text
    written = yaml.safe_load((repository / "configs/a.yaml").read_text())
    assert written["includes"] == [{"file": "../shared-components/hooks.yaml", "components": ["data_recorder"]}]
    assert written["hooks"] == {"timer": {"call_every": 4}, "checkpointer": {"checkpoint_every": 10}}


@pytest.mark.parametrize("whole_first", [True, False])
def test_saving_a_draft_preserves_both_include_forms(api, repository, whole_first):
    (repository / "shared-components/timer.yaml").write_text("timer: {call_every: 4}\n")
    whole = "shared-components/timer.yaml"
    selective = {"file": "shared-components/hooks.yaml", "components": ["data_recorder"]}
    includes = [whole, selective] if whole_first else [selective, whole]
    (repository / "configs/a.yaml").write_text(SETTINGS)
    started = _started(api, "configs/a.yaml")

    saved = api.post("/api/v1/configs", json={
        "target": "configs/copy.yaml",
        "edit": {"base_file": "configs/a.yaml", "sources": started["sources"], "includes": includes},
    })

    assert saved.status_code == 201, saved.text
    copy = yaml.safe_load((repository / "configs/copy.yaml").read_text())
    expected_whole = f"../{whole}"
    expected_selective = {**selective, "file": f"../{selective['file']}"}
    assert copy["includes"] == ([expected_whole, expected_selective] if whole_first else
                                [expected_selective, expected_whole])
    reopened = api.get("/api/v1/configs/configs/copy.yaml")
    assert reopened.status_code == 200, reopened.text
    assert {item["instance"] for item in reopened.json()["components"]} == {"timer", "data_recorder"}


def test_removing_shared_components_narrows_only_their_include(api, repository):
    (repository / "shared-components/timer.yaml").write_text("timer: {call_every: 4}\n")
    (repository / "shared-components/logger.yaml").write_text("logger: {}\n")
    file = repository / "configs/a.yaml"
    file.write_text("includes:\n"
                    "  - ../shared-components/hooks.yaml\n"
                    "  - {file: ../shared-components/timer.yaml, components: [timer]}\n"
                    "  - ../shared-components/logger.yaml\n" + SETTINGS
                    + "checkpointer: {checkpoint_every: 4}\n")
    timer = {"file": "../shared-components/timer.yaml", "components": ["timer"]}
    logger = "../shared-components/logger.yaml"

    def remove(name):
        saved = api.post("/api/v1/session-edits", json={
            **_started(api, "configs/a.yaml"), "allow_invalid_sessions": True,
            "changes": [{"override": {"path": name, "remove": True}, "scope": "this_session"}],
        })
        assert saved.status_code == 201, saved.text
        reopened = api.get("/api/v1/configs/configs/a.yaml")
        assert reopened.status_code == 200, reopened.text
        assert name not in {item["instance"] for item in reopened.json()["components"]}
        return yaml.safe_load(file.read_text())

    after_one = remove("checkpointer")
    assert "checkpointer" not in after_one
    assert after_one["includes"] == [
        {"file": "../shared-components/hooks.yaml", "components": ["data_recorder"]}, timer, logger]
    assert remove("data_recorder")["includes"] == [timer, logger]


@pytest.mark.parametrize("shared, includes", [
    ("resources: {tensorboard: {}}\n", None),
    ("resources: {tensorboard: {}}\nhooks: {data_recorder: {scalars: {call_every: 3}}}\n",
     [{"file": "../shared-components/observing.yaml", "components": ["data_recorder"]}]),
])
def test_removing_the_last_component_of_a_group_taken_from_a_shared_file(api, repository, shared, includes):
    (repository / "shared-components/observing.yaml").write_text(shared)
    file = repository / "configs/a.yaml"
    file.write_text("includes: [../shared-components/observing.yaml]\n" + SETTINGS)
    edit = {**_started(api, "configs/a.yaml"),
            "changes": [{"override": {"path": "resources.tensorboard", "remove": True}, "scope": "this_session"}]}

    planned = api.post("/api/v1/session-edits/plan", json=edit)
    saved = api.post("/api/v1/session-edits", json=edit)

    assert planned.status_code == 200, planned.text
    assert planned.json()["problems"] == [] and planned.json()["saveable"]
    assert saved.status_code == 201, saved.text
    assert yaml.safe_load(file.read_text()).get("includes") == includes
    reopened = api.get("/api/v1/configs/configs/a.yaml")
    assert reopened.status_code == 200, reopened.text
    assert "tensorboard" not in {item["instance"] for item in reopened.json()["components"]}


def test_a_component_whose_shared_file_gives_more_than_components_is_refused_as_a_problem(api, repository):
    (repository / "shared-components/observing.yaml").write_text(
        "role_bindings: {model: shared_model}\nresources: {tensorboard: {}}\n")
    (repository / "configs/a.yaml").write_text("includes: [../shared-components/observing.yaml]\n" + SETTINGS)

    planned = api.post("/api/v1/session-edits/plan", json={
        **_started(api, "configs/a.yaml"),
        "changes": [{"override": {"path": "resources.tensorboard", "remove": True}, "scope": "this_session"}]})

    assert planned.status_code == 200, planned.text
    assert not planned.json()["saveable"]
    assert any("role_bindings" in problem["message"] for problem in planned.json()["problems"])


def test_session_settings_in_a_shared_file_stop_a_launch_until_moved_into_the_sessions(api, repository):
    (repository / "shared-components/common.yaml").write_text(
        SETTINGS + "resources: {tensorboard: {serve: false}}\n")
    for name in ("a", "b"):
        (repository / "configs" / f"{name}.yaml").write_text("includes: [../shared-components/common.yaml]\n")

    read = api.get("/api/v1/configs/configs/a.yaml").json()
    moved = api.post("/api/v1/session-edits", json={**_started(api, "configs/a.yaml"), "changes": [
        {"kind": "move_session_settings_into_sessions", "file": "shared-components/common.yaml"}]})
    after = {name: api.get(f"/api/v1/configs/configs/{name}.yaml").json() for name in ("a", "b")}

    assert read["problems"] == []
    assert [problem["location"] for problem in read["launch_problems"]] == [
        {"file": "shared-components/common.yaml", "path": ["session_config"]}]
    assert moved.status_code == 201, moved.text
    assert {item["path"] for item in moved.json()} == {
        "configs/a.yaml", "configs/b.yaml", "shared-components/common.yaml"}
    assert "session_config" not in yaml.safe_load((repository / "shared-components/common.yaml").read_text())
    assert all(view["launch_problems"] == [] for view in after.values())
