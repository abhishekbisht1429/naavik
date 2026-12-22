"""`includes` items taking only some components of a file, as the rest of
`config_files` sees them: the config file graph, a campaign move, session
edits (where a change is written, whom it reaches) and sharing levels."""

from __future__ import annotations

import subprocess
from pathlib import Path

import pytest
import yaml

from naavik.config_files import edits
from naavik.config_files.graph import read_config_file_graph
from naavik.config_files.loading import load_session
from naavik.config_files.moves import move_into_campaign
from naavik.config_files.new_files import new_campaign
from naavik.config_files.session_edit import (
    SHARED,
    SHARED_IN_REPOSITORY,
    IncludeShared,
    KeepInThisSession,
    SessionChange,
    ShareComponent,
    StopTakingComponent,
    plan_session_edit,
    save_session_edit,
    start_session_edit,
)
from naavik.launcher.config.config_file_kinds import REPOSITORY_KINDS

SETTINGS = ("session_config: {rng_seed: 0, sessions_dir: runs, max_iterations: 2, device: cpu, "
            "components_package: naavik.components.builtin}\n")
#: A shared file with two components.
HOOKS = "checkpointer: {checkpoint_every: 10}\ntimer: {call_every: 10}\n"


def _repository(tmp_path: Path, files: dict[str, str]) -> Path:
    subprocess.run(["git", "init", "-q", str(tmp_path)], check=True)
    for name, text in files.items():
        (tmp_path / name).parent.mkdir(parents=True, exist_ok=True)
        (tmp_path / name).write_text(text)
    return tmp_path


def _taking(path: str, *components: str) -> str:
    return f"includes:\n  - file: {path}\n    components: [{', '.join(components)}]\n"


def _written(path: Path) -> dict:
    return yaml.safe_load(path.read_text()) or {}


def test_an_item_taking_some_components_is_a_reference_saying_which(tmp_path):
    root = _repository(tmp_path, {
        "configs/takes_checkpointer.yaml": _taking("../shared-components/hooks.yaml", "checkpointer") + SETTINGS,
        "configs/takes_timer.yaml": _taking("../shared-components/hooks.yaml", "timer") + SETTINGS,
        "configs/takes_all.yaml": "includes: [../shared-components/hooks.yaml]\n" + SETTINGS,
        "shared-components/hooks.yaml": HOOKS,
    })
    graph = read_config_file_graph(root, REPOSITORY_KINDS)

    [reference] = graph.uses("configs/takes_checkpointer.yaml")
    assert (reference.target, reference.components) == ("shared-components/hooks.yaml", ("checkpointer",))
    assert reference.at == ("includes", 0, "file")
    assert graph.file("shared-components/hooks.yaml").kind == "fragment"
    assert graph.uses("configs/takes_all.yaml")[0].components is None

    def affected(**component):
        return [item.path for item in graph.affected_by("shared-components/hooks.yaml", **component)]

    assert affected() == ["configs/takes_all.yaml", "configs/takes_checkpointer.yaml", "configs/takes_timer.yaml"]
    assert affected(component="checkpointer") == ["configs/takes_all.yaml", "configs/takes_checkpointer.yaml"]


def test_a_campaign_move_rewrites_the_items_file_and_keeps_what_it_takes(tmp_path):
    root = _repository(tmp_path, {
        "configs/small.yaml": _taking("common/hooks.yaml", "checkpointer") + SETTINGS,
        "configs/common/hooks.yaml": HOOKS,
    })
    before = load_session(root / "configs/small.yaml").session
    new_campaign(root, "vit", "ViTs")

    move_into_campaign(root, ["configs/small.yaml", "configs/common/hooks.yaml"], "vit")

    moved = root / "campaigns/vit/sessions/small.yaml"
    assert _written(moved)["includes"] == [
        {"file": "../shared-components/common/hooks.yaml", "components": ["checkpointer"]}]
    assert load_session(moved).session == before


def test_a_shared_change_is_written_to_the_file_the_value_is_taken_from(tmp_path):
    root = _repository(tmp_path, {
        # hooks.yaml also lists a checkpointer, which this session does not take from it.
        "small.yaml": ("includes:\n  - file: hooks.yaml\n    components: [timer]\n  - checkpoints.yaml\n"
                       + SETTINGS),
        "checkpoints.yaml": "checkpointer: {checkpoint_every: 50}\n",
        "hooks.yaml": HOOKS,
    })
    edit = start_session_edit(root / "small.yaml", changes=[
        SessionChange({"component": "checkpointer", "path": "checkpoint_every", "value": 20}, SHARED)])

    plan = plan_session_edit(edit, root=root)

    assert plan.saveable, plan.problems
    assert [placed.file for placed in plan.placed] == [str(root / "checkpoints.yaml")]
    save_session_edit(edit, root=root)
    assert _written(root / "checkpoints.yaml") == {"checkpointer": {"checkpoint_every": 20}}
    assert _written(root / "hooks.yaml") == yaml.safe_load(HOOKS)


def test_a_shared_change_reaches_only_the_sessions_taking_that_component(tmp_path):
    root = _repository(tmp_path, {
        "takes_checkpointer.yaml": _taking("hooks.yaml", "checkpointer") + SETTINGS,
        "takes_timer.yaml": _taking("hooks.yaml", "timer") + SETTINGS,
        "takes_all.yaml": "includes: [hooks.yaml]\n" + SETTINGS,
        "hooks.yaml": HOOKS,
    })
    edit = start_session_edit(root / "takes_checkpointer.yaml", changes=[
        SessionChange({"component": "checkpointer", "path": "checkpoint_every", "value": 20}, SHARED)])

    [placed] = plan_session_edit(edit, root=root).placed

    assert placed.file == str(root / "hooks.yaml")
    assert placed.shared_with == (str(root / "takes_all.yaml"),)


def test_a_component_a_file_lists_but_the_session_does_not_take_can_be_shared(tmp_path):
    root = _repository(tmp_path, {
        "small.yaml": _taking("hooks.yaml", "timer") + SETTINGS + "checkpointer: {checkpoint_every: 30}\n",
        "hooks.yaml": HOOKS,
    })
    before = load_session(root / "small.yaml").session

    save_session_edit(start_session_edit(root / "small.yaml", changes=[
        ShareComponent("checkpointer", SHARED_IN_REPOSITORY, fragment="checkpoints.yaml")]), root=root)

    assert _written(root / "small.yaml")["includes"][-1] == "shared-components/checkpoints.yaml"
    assert load_session(root / "small.yaml").session == before


def test_keeping_the_only_component_an_item_takes_drops_the_item(tmp_path):
    root = _repository(tmp_path, {
        "small.yaml": ("includes:\n  - file: hooks.yaml\n    components: [checkpointer]\n"
                       "  - file: hooks.yaml\n    components: [timer]\n" + SETTINGS),
        "hooks.yaml": HOOKS,
    })
    before = load_session(root / "small.yaml").session

    save_session_edit(start_session_edit(root / "small.yaml", changes=[KeepInThisSession("checkpointer")]),
                      root=root)

    written = _written(root / "small.yaml")
    assert written["includes"] == [{"file": "hooks.yaml", "components": ["timer"]}]
    assert written["checkpointer"] == {"checkpoint_every": 10}
    assert load_session(root / "small.yaml").session == before


def test_a_session_saved_in_another_folder_names_the_items_file_from_there(tmp_path):
    root = _repository(tmp_path, {
        "configs/small.yaml": _taking("common/hooks.yaml", "checkpointer") + SETTINGS,
        "configs/common/hooks.yaml": HOOKS,
    })
    edit = edits.start_edit(root / "configs/small.yaml", overrides=[
        {"component": "checkpointer", "path": "checkpoint_every", "value": 5}])

    (root / "elsewhere/deeper").mkdir(parents=True)
    edits.save_session_file(edit, root / "elsewhere/deeper/copy.yaml")

    copy = root / "elsewhere/deeper/copy.yaml"
    assert _written(copy)["includes"] == [
        {"file": "../../configs/common/hooks.yaml", "components": ["checkpointer"]}]
    assert load_session(copy).session["checkpointer"] == {"checkpoint_every": 5}


# -- including some components of a shared file, and no longer taking one --------------------

def _shared_repository(tmp_path: Path, session: str, shared: str = HOOKS) -> Path:
    return _repository(tmp_path, {"configs/small.yaml": session, "shared-components/hooks.yaml": shared})


def test_some_components_of_a_shared_file_are_included_and_only_they_must_not_clash(tmp_path):
    root = _shared_repository(tmp_path, SETTINGS + "timer: {call_every: 3}\n")
    edit = start_session_edit(root / "configs/small.yaml", changes=[
        IncludeShared("shared-components/hooks.yaml", components=("checkpointer",))])

    save_session_edit(edit, root=root)

    assert _written(root / "configs/small.yaml")["includes"] == [
        {"file": "../shared-components/hooks.yaml", "components": ["checkpointer"]}]
    session = load_session(root / "configs/small.yaml").session
    assert session["checkpointer"] == {"checkpoint_every": 10} and session["timer"] == {"call_every": 3}


def test_more_components_of_a_file_taken_in_part_can_be_included(tmp_path):
    root = _shared_repository(tmp_path, _taking("../shared-components/hooks.yaml", "timer") + SETTINGS)

    save_session_edit(start_session_edit(root / "configs/small.yaml", changes=[
        IncludeShared("shared-components/hooks.yaml", components=("checkpointer",))]), root=root)

    assert load_session(root / "configs/small.yaml").session["checkpointer"] == {"checkpoint_every": 10}


@pytest.mark.parametrize(("session", "change", "message"), [
    (SETTINGS, IncludeShared("shared-components/hooks.yaml", components=("scheduler",)),
     "lists no component scheduler"),
    (SETTINGS + "timer: {call_every: 3}\n", IncludeShared("shared-components/hooks.yaml"),
     "sets timer, which the session sets already"),
    ("includes: [../shared-components/hooks.yaml]\n" + SETTINGS,
     IncludeShared("shared-components/hooks.yaml", components=("timer",)),
     "includes shared-components/hooks.yaml already"),
    (SETTINGS + "timer: {call_every: 3}\n", StopTakingComponent("timer"), "set by this session's own file only"),
])
def test_an_include_or_stop_that_cannot_be_made_is_refused(tmp_path, session, change, message):
    root = _shared_repository(tmp_path, session)
    edit = start_session_edit(root / "configs/small.yaml", changes=[change])

    problems = plan_session_edit(edit, root=root).problems

    assert any(message in problem.message for problem in problems), problems


def test_a_component_no_longer_taken_from_a_whole_file_is_kept_and_can_then_be_shared(tmp_path):
    root = _shared_repository(tmp_path, "includes: [../shared-components/hooks.yaml]\n" + SETTINGS
                              + "checkpointer: {checkpoint_every: 7}\n")
    session = root / "configs/small.yaml"
    before = load_session(session).session

    save_session_edit(start_session_edit(session, changes=[StopTakingComponent("checkpointer")]), root=root)

    written = _written(session)
    assert written["includes"] == [{"file": "../shared-components/hooks.yaml", "components": ["timer"]}]
    assert written["checkpointer"] == {"checkpoint_every": 7}
    assert load_session(session).session == before

    save_session_edit(start_session_edit(session, changes=[
        ShareComponent("checkpointer", SHARED_IN_REPOSITORY, fragment="checkpoints.yaml")]), root=root)

    assert _written(root / "shared-components/checkpoints.yaml") == {"checkpointer": {"checkpoint_every": 7}}
    assert load_session(session).session == before


def test_no_longer_taking_the_only_component_an_item_takes_drops_it(tmp_path):
    root = _shared_repository(tmp_path, _taking("../shared-components/hooks.yaml", "checkpointer") + SETTINGS)
    session = root / "configs/small.yaml"
    before = load_session(session).session

    save_session_edit(start_session_edit(session, changes=[StopTakingComponent("checkpointer")]), root=root)

    assert "includes" not in _written(session)
    assert load_session(session).session == before


def test_a_whole_file_giving_more_than_components_is_not_narrowed(tmp_path):
    root = _shared_repository(tmp_path, "includes: [../shared-components/hooks.yaml]\n" + SETTINGS,
                              shared=HOOKS + "role_bindings: {}\n")
    edit = start_session_edit(root / "configs/small.yaml", changes=[StopTakingComponent("checkpointer")])

    problems = plan_session_edit(edit, root=root).problems

    assert any("gives role_bindings besides components" in problem.message for problem in problems), problems


@pytest.mark.parametrize("change", [
    IncludeShared("shared-components/hooks.yaml"),
    IncludeShared("shared-components/hooks.yaml", components=("checkpointer", "timer")),
    StopTakingComponent("checkpointer"),
])
def test_the_changes_are_written_and_read_as_mappings(change):
    written = change.to_mapping()

    assert type(change).from_mapping(written) == change
    assert yaml.safe_load(yaml.safe_dump(written)) == written


@pytest.mark.parametrize("components", [[], "checkpointer", ["checkpointer", "checkpointer"], [""]])
def test_an_include_naming_components_badly_is_not_read(components):
    with pytest.raises(ValueError, match="components are one or more distinct component names"):
        IncludeShared.from_mapping({"kind": "include_shared", "file": "a.yaml", "components": components})
