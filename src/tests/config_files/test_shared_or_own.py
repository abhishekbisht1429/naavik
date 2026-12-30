"""A component a shared file gives is changed in that file or copied into the
session, never in the session's own file on top of it."""

from __future__ import annotations

import subprocess
from pathlib import Path

import pytest
import yaml

from naavik.config_files import load_session
from naavik.config_files.edits import ConfigEdit, resolve, save_session_file
from naavik.config_files.session_edit import (
    SHARED,
    DropSessionChanges,
    IncludeShared,
    SessionChange,
    StopTakingComponent,
    plan_session_edit,
    save_session_edit,
    start_session_edit,
)
from naavik.launcher.errors import PlanError

SETTINGS = ("session_config: {rng_seed: 0, sessions_dir: runs, max_iterations: 2, device: cpu, "
            "components_package: naavik.components.builtin}\n")
FORWARD = "forward: {inputs: {images: batch, masks: targets}, clip: 1.0}\n"
STEPS = "shared-components/steps.yaml"


@pytest.fixture
def root(tmp_path) -> Path:
    """Two sessions taking `forward` from a shared file that holds more."""
    subprocess.run(["git", "init", "-q", str(tmp_path)], check=True)
    for name, text in {
        STEPS: f"# kept\n{FORWARD}backward: {{scale: 2}}\n",
        "configs/a.yaml": f"includes: [../{STEPS}]\n{SETTINGS}",
        "configs/b.yaml": f"includes: [../{STEPS}]\n{SETTINGS}",
        "configs/own.yaml": SETTINGS,
    }.items():
        (tmp_path / name).parent.mkdir(parents=True, exist_ok=True)
        (tmp_path / name).write_text(text)
    return tmp_path


def _plan(root, *changes, session="a"):
    return plan_session_edit(start_session_edit(root / f"configs/{session}.yaml", changes=changes), root=root,
                             check=False)


def _save(root, *changes, session="a"):
    save_session_edit(start_session_edit(root / f"configs/{session}.yaml", changes=changes), root=root,
                      allow_invalid_sessions=True)


def _session(root, name="a") -> dict:
    return load_session(root / f"configs/{name}.yaml").session


RENAME = ({"path": "forward.inputs.masks", "remove": True}, {"path": "forward.inputs.labels", "value": "targets"})


@pytest.mark.parametrize("override", [
    {"path": "forward.clip", "value": 2.0},                         # a value it sets
    {"path": "forward.inputs.masks", "remove": True},
    {"path": "forward.inputs.labels", "value": "targets"},          # one it does not
    {"path": "forward.dependency_bindings.model", "value": "ema"},  # its wiring
    {"path": "forward", "value": {"clip": 3.0}},
])
def test_a_shared_component_is_not_changed_in_the_sessions_own_file(root, override):
    (problem,) = _plan(root, SessionChange(override)).problems

    assert "forward comes from" in problem.message and STEPS in problem.message


def test_its_shared_file_takes_every_change_new_values_too(root):
    plan = _plan(root, *(SessionChange(override, SHARED) for override in RENAME))
    _save(root, *(SessionChange(override, SHARED) for override in RENAME))

    assert plan.problems == () and list(plan.would_write) == [str(root / STEPS)]
    assert {file for item in plan.placed for file in item.shared_with} == {str(root / "configs/b.yaml")}
    for name in "ab":
        assert _session(root, name)["forward"]["inputs"] == {"images": "batch", "labels": "targets"}
    assert "# kept" in (root / STEPS).read_text()


def test_it_is_copied_and_changed_in_one_save(root):
    changes = (*map(SessionChange, RENAME), SessionChange({"path": "forward.clip", "value": 2.0}),
               StopTakingComponent("forward"))
    plan = _plan(root, *changes)
    before = (root / STEPS).read_text()

    _save(root, *changes)

    assert [item.index for item in plan.placed] == [0, 1, 2, 3]
    assert _session(root)["forward"] == {"inputs": {"images": "batch", "labels": "targets"}, "clip": 2.0}
    assert _session(root)["backward"] == {"scale": 2}
    assert (root / STEPS).read_text() == before and _session(root, "b")["forward"]["clip"] == 1.0


def test_a_component_written_over_its_shared_file_whole_is_copied_out_of_it_to_be_changed(root):
    """As an earlier naavik kept one in the session, its shared file still
    included for the rest: what is taken from it would come back."""
    session = root / "configs/a.yaml"
    session.write_text(session.read_text() + FORWARD)

    assert "forward comes from" in _plan(root, *map(SessionChange, RENAME)).problems[0].message
    _save(root, *map(SessionChange, RENAME), StopTakingComponent("forward"))

    assert _session(root)["forward"]["inputs"] == {"images": "batch", "labels": "targets"}


def test_a_session_that_changes_a_shared_component_loads_and_its_changes_are_dropped(root):
    session = root / "configs/a.yaml"
    session.write_text(session.read_text() + "forward: {clip: 9.0}\nlogger: {}  # own\n")
    assert _session(root)["forward"]["clip"] == 9.0

    _save(root, DropSessionChanges("forward"))

    assert _session(root)["forward"] == yaml.safe_load(FORWARD)["forward"]
    assert "forward" not in yaml.safe_load(session.read_text()) and "logger: {}  # own" in session.read_text()


def test_changes_dropped_and_the_shared_file_changed_in_one_save(root):
    session = root / "configs/a.yaml"
    session.write_text(session.read_text() + "forward: {clip: 9.0}\n")
    change = SessionChange({"path": "forward.clip", "value": 4.0}, SHARED)

    (problem,) = _plan(root, change).problems
    _save(root, DropSessionChanges("forward"), change)

    assert "drop_session_changes" in problem.message
    assert [_session(root, name)["forward"]["clip"] for name in "ab"] == [4.0, 4.0]


@pytest.mark.parametrize("entry, reason", [("forward", "sets nothing of forward"), ("logger", "no shared file gives it")])
def test_there_are_no_changes_to_drop(root, entry, reason):
    session = root / "configs/a.yaml"
    session.write_text(session.read_text() + "logger: {}\n")

    (problem,) = _plan(root, DropSessionChanges(entry)).problems

    assert reason in problem.message


def test_a_component_of_a_file_included_by_the_same_edit_is_shared_already(root):
    include, change = IncludeShared(STEPS), {"path": "forward.clip", "value": 2.0}

    (problem,) = _plan(root, include, SessionChange(change), session="own").problems
    _save(root, SessionChange(change), include, StopTakingComponent("forward"), session="own")

    assert "forward comes from" in problem.message
    assert _session(root, "own")["forward"]["clip"] == 2.0 and _session(root)["forward"]["clip"] == 1.0


def test_a_session_says_which_shared_files_give_each_component_whatever_it_sets_itself(root):
    session = root / "configs/a.yaml"
    session.write_text(session.read_text() + f"{FORWARD}logger: {{}}\n")
    edit = start_session_edit(session)

    shared = resolve(ConfigEdit(edit.session_file, edit.sources)).shared

    assert shared == {"forward": (str(root / STEPS),), "backward": (str(root / STEPS),)}


def test_it_is_still_taken_out_of_the_session_whole(root):
    _save(root, SessionChange({"path": "forward", "remove": True}))

    assert "forward" not in _session(root) and _session(root)["backward"] == {"scale": 2}


def test_what_the_session_sets_itself_is_changed_as_ever(root):
    _save(root, SessionChange({"path": "session_config.max_iterations", "value": 7}),
          SessionChange({"path": "logger", "value": {}}),
          SessionChange({"path": "role_bindings.model", "value": "ema"}))

    session = _session(root)
    assert session["session_config"]["max_iterations"] == 7 and session["logger"] == {}
    assert session["role_bindings"] == {"model": "ema"}


def test_an_edit_saved_into_one_file_refuses_it_too(root):
    session = root / "configs/a.yaml"
    base = start_session_edit(session)
    edit = ConfigEdit(base.session_file, base.sources, ({"path": "forward.clip", "value": 2.0},))

    with pytest.raises(PlanError, match="forward comes from .*steps.yaml"):
        save_session_file(edit, root / "configs/new.yaml")
    assert not (root / "configs/new.yaml").exists()


def test_a_dropping_round_trips_through_its_mapping():
    change = DropSessionChanges("forward")

    assert DropSessionChanges.from_mapping(change.to_mapping()) == change
