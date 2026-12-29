"""Session settings (`session_config`) are each session's own: a shared file
that sets them is found when a session is read, stops its launch, and the
settings move from it into every session that gets them from there."""

from __future__ import annotations

import subprocess
from pathlib import Path

import pytest
import yaml

from naavik.config_files import edits
from naavik.config_files.loading import load_session
from naavik.config_files.session_edit import (
    MoveSessionSettingsIntoSessions,
    SessionChange,
    StopTakingComponent,
    plan_session_edit,
    save_session_edit,
    start_session_edit,
)

SHARED_SETTINGS = ("session_config: {rng_seed: 0, sessions_dir: runs, max_iterations: 2, device: cpu, "
                   "components_package: naavik.components.builtin}\n"
                   "resources: {tensorboard: {serve: false}}\n")
HOOKS = "hooks: {data_recorder: {scalars: {call_every: 3}}}\n"


def _repository(tmp_path: Path, files: dict[str, str]) -> Path:
    subprocess.run(["git", "init", "-q", str(tmp_path)], check=True)
    for name, text in files.items():
        (tmp_path / name).parent.mkdir(parents=True, exist_ok=True)
        (tmp_path / name).write_text(text)
    return tmp_path


def _written(path: Path) -> dict:
    return yaml.safe_load(path.read_text()) or {}


@pytest.mark.parametrize("session_text, gives", [
    ("includes: [../shared-components/common.yaml]\n", True),
    ("includes: [../shared-components/outer.yaml]\n", True),
    ("sessions:\n- includes: [../shared-components/common.yaml]\n", True),
    ("includes:\n  - {file: ../shared-components/common.yaml, components: [tensorboard]}\n"
     "session_config: {max_iterations: 2}\n", False),
    ("includes:\n  - {file: ../shared-components/outer.yaml, components: [tensorboard]}\n"
     "session_config: {max_iterations: 2}\n", False),
])
def test_a_shared_file_giving_a_session_its_settings_is_found(tmp_path, session_text, gives):
    root = _repository(tmp_path, {
        "configs/a.yaml": session_text,
        "shared-components/common.yaml": SHARED_SETTINGS,
        "shared-components/outer.yaml": "includes: [common.yaml]\n",
    })

    loaded = load_session(root / "configs/a.yaml")
    resolved = edits.resolve(edits.start_edit(str(root / "configs/a.yaml")))

    assert [Path(source.path).name for source in loaded.shared_settings] == (["common.yaml"] if gives else [])
    assert resolved.problems == ()
    assert len(resolved.launch_problems) == (1 if gives else 0)
    if gives:
        problem = resolved.launch_problems[0]
        assert "session_config" in problem.message and "common.yaml" in problem.message
        assert Path(problem.location.file).name == "common.yaml"
        assert problem.location.path == ("session_config",)


def test_session_settings_move_from_a_shared_file_into_every_session_getting_them(tmp_path):
    root = _repository(tmp_path, {
        "configs/a.yaml": "includes: [../shared-components/common.yaml]\n# a's own\nsession_config: {max_iterations: 7}\n",
        "configs/b.yaml": "sessions:\n- includes: [../shared-components/common.yaml]\n",
        "configs/c.yaml": ("includes:\n  - {file: ../shared-components/common.yaml, components: [tensorboard]}\n"
                           "session_config: {rng_seed: 1, sessions_dir: runs, max_iterations: 2, device: cpu, "
                           "components_package: naavik.components.builtin}\n"),
        "shared-components/common.yaml": SHARED_SETTINGS,
    })
    sessions = {name: root / "configs" / name for name in ("a.yaml", "b.yaml", "c.yaml")}
    before = {name: load_session(path).session for name, path in sessions.items()}
    c_text = sessions["c.yaml"].read_text()
    edit = start_session_edit(str(sessions["a.yaml"]),
                              changes=[MoveSessionSettingsIntoSessions("shared-components/common.yaml")])

    plan = plan_session_edit(edit, root=root)
    save_session_edit(edit, root=root)

    assert plan.problems == () and plan.saveable
    assert {Path(path).name for path in plan.placed[0].shared_with} == {"b.yaml"}
    assert "session_config" not in _written(root / "shared-components/common.yaml")
    assert _written(root / "shared-components/common.yaml")["resources"] == {"tensorboard": {"serve": False}}
    for name, path in sessions.items():
        loaded = load_session(path)
        assert loaded.session == before[name]
        assert loaded.shared_settings == []
    assert "# a's own" in sessions["a.yaml"].read_text()
    assert _written(sessions["a.yaml"])["session_config"]["max_iterations"] == 7
    assert _written(sessions["b.yaml"])["sessions"][0]["session_config"] == before["b.yaml"]["session_config"]
    assert sessions["c.yaml"].read_text() == c_text


def test_once_moved_a_component_of_the_shared_file_is_removed_from_this_session_alone(tmp_path):
    root = _repository(tmp_path, {
        "configs/a.yaml": "includes: [../shared-components/common.yaml]\n",
        "shared-components/common.yaml": SHARED_SETTINGS + HOOKS,
    })
    session = str(root / "configs/a.yaml")
    removal = SessionChange({"path": "resources.tensorboard", "remove": True}, "this_session")

    refused = plan_session_edit(start_session_edit(session, changes=[removal]), root=root, check=False)
    save_session_edit(start_session_edit(session, changes=[
        MoveSessionSettingsIntoSessions("shared-components/common.yaml")]), root=root)
    save_session_edit(start_session_edit(session, changes=[removal]), root=root)

    assert ["Move them into the sessions that include it" in problem.message for problem in refused.problems] == [True]
    assert _written(root / "configs/a.yaml")["includes"] == [
        {"file": "../shared-components/common.yaml", "components": ["data_recorder"]}]
    assert "tensorboard" not in load_session(session).session.get("resources", {})


@pytest.mark.parametrize("changes, message", [
    ([MoveSessionSettingsIntoSessions("shared-components/hooks.yaml")], "does not get its session_config from it"),
    ([MoveSessionSettingsIntoSessions("../outside.yaml")], "path from the repository's root"),
    ([MoveSessionSettingsIntoSessions("shared-components/common.yaml"),
      SessionChange({"path": "resources.tensorboard", "remove": True}, "this_session")], "saved on its own"),
])
def test_moving_session_settings_is_refused_where_it_cannot_apply(tmp_path, changes, message):
    root = _repository(tmp_path, {
        "configs/a.yaml": "includes: [../shared-components/common.yaml, ../shared-components/hooks.yaml]\n",
        "shared-components/common.yaml": SHARED_SETTINGS,
        "shared-components/hooks.yaml": HOOKS,
    })

    plan = plan_session_edit(start_session_edit(str(root / "configs/a.yaml"), changes=changes), root=root, check=False)

    assert plan.would_write == {}
    assert [message in problem.message for problem in plan.problems] == [True]


OWN_SETTINGS = ("session_config: {rng_seed: 0, sessions_dir: runs, max_iterations: 2, device: cpu, "
                "components_package: naavik.components.builtin}\n")
WIRED = ("role_bindings: {board: tensorboard, clock: timer}   # shared wiring\n"
         "import_components: {net: [{checkpoint: ask_at_launch}]}\n"
         "session_type: training\n"
         "tensorboard: {serve: false, dependency_bindings: {clock: timer}}\n"
         "timer: {call_every: 10}\n")


def test_a_shared_file_holds_only_components_and_a_components_own_wiring_is_part_of_it(tmp_path):
    root = _repository(tmp_path, {
        "configs/whole.yaml": "includes: [../shared-components/outer.yaml]\n" + OWN_SETTINGS,
        "configs/some.yaml": ("includes: [{file: ../shared-components/wired.yaml, components: [tensorboard]}]\n"
                              + OWN_SETTINGS),
        "configs/pure.yaml": "includes: [../shared-components/pure.yaml]\n" + OWN_SETTINGS,
        "shared-components/wired.yaml": WIRED,
        "shared-components/outer.yaml": "includes: [wired.yaml]\n",
        "shared-components/pure.yaml": "tensorboard: {serve: false, dependency_bindings: {clock: timer}}\n" + HOOKS,
    })

    def stopping(name):
        problems = edits.resolve(edits.start_edit(str(root / "configs" / name))).launch_problems
        return [(Path(problem.location.file).name, *problem.location.path) for problem in problems]

    assert stopping("whole.yaml") == [("wired.yaml", "role_bindings"), ("wired.yaml", "import_components"),
                                      ("wired.yaml", "session_type")]
    assert stopping("some.yaml") == [] and stopping("pure.yaml") == []


def test_all_that_is_not_a_component_moves_into_the_sessions_and_a_component_can_then_be_taken_out(tmp_path):
    root = _repository(tmp_path, {
        "configs/a.yaml": ("includes: [../shared-components/wired.yaml]\nrole_bindings: {clock: my_timer}\n"
                           + OWN_SETTINGS),
        "configs/b.yaml": "includes: [../shared-components/wired.yaml]\n" + OWN_SETTINGS,
        "shared-components/wired.yaml": WIRED,
    })
    a, b = root / "configs/a.yaml", root / "configs/b.yaml"
    before = {path: load_session(path).session for path in (a, b)}
    take_out = [StopTakingComponent("tensorboard")]

    refused = plan_session_edit(start_session_edit(str(a), changes=take_out), root=root, check=False).problems
    save_session_edit(start_session_edit(str(a), changes=[
        MoveSessionSettingsIntoSessions("shared-components/wired.yaml")]), root=root, allow_invalid_sessions=True)

    assert ["sets role_bindings, import_components, session_type" in problem.message for problem in refused] == [True]
    assert list(_written(root / "shared-components/wired.yaml")) == ["tensorboard", "timer"]
    assert _written(a)["role_bindings"] == {"clock": "my_timer", "board": "tensorboard"}
    assert _written(b)["role_bindings"] == {"board": "tensorboard", "clock": "timer"}
    for path in (a, b):
        assert load_session(path).session == before[path]
        assert load_session(path).shared_settings == []

    save_session_edit(start_session_edit(str(a), changes=take_out), root=root, allow_invalid_sessions=True)

    assert _written(a)["includes"] == [{"file": "../shared-components/wired.yaml", "components": ["timer"]}]
    assert load_session(a).session == before[a]


def test_a_shared_file_of_bindings_alone_is_left_empty_and_still_loads(tmp_path):
    root = _repository(tmp_path, {
        "configs/a.yaml": "includes: [../shared-components/roles.yaml]\ntimer: {call_every: 10}\n" + OWN_SETTINGS,
        "shared-components/roles.yaml": "role_bindings: {clock: timer}\n",
    })
    session = root / "configs/a.yaml"
    before = load_session(session).session

    save_session_edit(start_session_edit(str(session), changes=[
        MoveSessionSettingsIntoSessions("shared-components/roles.yaml")]), root=root, allow_invalid_sessions=True)

    assert _written(root / "shared-components/roles.yaml") == {}
    assert load_session(session).session == before


def test_the_move_is_written_and_read_as_a_mapping():
    change = MoveSessionSettingsIntoSessions("shared-components/common.yaml")
    written = change.to_mapping()

    assert MoveSessionSettingsIntoSessions.from_mapping(written) == change
    assert yaml.safe_load(yaml.safe_dump(written)) == written
