"""A component's entry moved between levels: from a session's own file into
its campaign's or the repository's shared components (`ShareComponent`),
and back (`StopTakingComponent`). Values never change; the plan says what is
written, every file or none is."""

from __future__ import annotations

import os
import subprocess
from pathlib import Path

import pytest
import yaml

from naavik.config_files.loading import load_session
from naavik.config_files.session_edit import (
    SHARED_IN_CAMPAIGN,
    SHARED_IN_REPOSITORY,
    IncludeShared,
    SessionChange,
    ShareComponent,
    StopTakingComponent,
    plan_session_edit,
    save_session_edit,
    start_session_edit,
)
from naavik.launcher.errors import PlanError

SETTINGS = ("session_config: {rng_seed: 0, sessions_dir: runs, max_iterations: 2, device: cpu, "
            "components_package: naavik.components.builtin}\n")
CHECKPOINTS = "checkpointer:\n  checkpoint_every: 10  # often\n"


def _repository(tmp_path: Path, files: dict[str, str]) -> Path:
    subprocess.run(["git", "init", "-q", str(tmp_path)], check=True)
    for name, text in files.items():
        (tmp_path / name).parent.mkdir(parents=True, exist_ok=True)
        (tmp_path / name).write_text(text)
    return tmp_path


def _campaign(tmp_path: Path, files: dict[str, str] | None = None) -> Path:
    return _repository(tmp_path, {"campaigns/vit/campaign.yaml": "description: ViTs\n",
                                  "campaigns/vit/sessions/small.yaml": "# the small one\n" + SETTINGS + CHECKPOINTS,
                                  **(files or {})})


def _session(root: Path) -> Path:
    return root / "campaigns/vit/sessions/small.yaml"


def _loaded(path: Path) -> dict:
    return load_session(path).session


def _written(path: Path) -> dict:
    """The file's own top level, as written (its includes not merged)."""
    return yaml.safe_load(path.read_text()) or {}


@pytest.mark.parametrize("level, fragment, written", [
    (SHARED_IN_CAMPAIGN, None, "campaigns/vit/shared-components/checkpointer.yaml"),
    (SHARED_IN_REPOSITORY, "saving/often", "shared-components/saving/often.yaml"),
])
def test_sharing_moves_the_entry_into_a_new_fragment_the_session_includes(tmp_path, level, fragment, written):
    root = _campaign(tmp_path)
    before = _loaded(_session(root))
    edit = start_session_edit(_session(root), changes=[ShareComponent("checkpointer", level, fragment)])

    plan = plan_session_edit(edit, root=root)

    assert plan.saveable, plan.problems
    assert plan.placed[0].file == str(root / written)
    assert sorted(plan.would_write) == sorted([str(root / written), str(_session(root))])
    assert not (root / written).exists()                       # planning writes nothing

    save_session_edit(edit, root=root)

    assert _loaded(_session(root)) == before
    own = _written(_session(root))
    assert "checkpointer" not in own and "# the small one" in _session(root).read_text()
    assert [(_session(root).parent / name).resolve() for name in own["includes"]] == [(root / written).resolve()]
    assert _written(root / written) == {"checkpointer": {"checkpoint_every": 10}}


def test_a_session_already_including_files_includes_the_new_fragment_last(tmp_path):
    root = _campaign(tmp_path, {
        "campaigns/vit/shared-components/data.yaml": "timer: {call_every: 5}\n",
        "campaigns/vit/sessions/small.yaml": "includes: [../shared-components/data.yaml]\n" + SETTINGS + CHECKPOINTS,
    })
    before = _loaded(_session(root))

    save_session_edit(start_session_edit(_session(root), changes=[
        ShareComponent("checkpointer", SHARED_IN_CAMPAIGN)]), root=root)

    assert _loaded(_session(root)) == before
    assert _written(_session(root))["includes"] == ["../shared-components/data.yaml",
                                                    "../shared-components/checkpointer.yaml"]


def test_copying_to_this_session_writes_the_entry_back_and_drops_a_fragment_holding_only_it(tmp_path):
    root = _campaign(tmp_path)
    save_session_edit(start_session_edit(_session(root), changes=[
        ShareComponent("checkpointer", SHARED_IN_CAMPAIGN)]), root=root)
    before = _loaded(_session(root))

    save_session_edit(start_session_edit(_session(root), changes=[StopTakingComponent("checkpointer")]), root=root)

    assert _loaded(_session(root)) == before
    own = _written(_session(root))
    assert "includes" not in own and own["checkpointer"] == {"checkpoint_every": 10}
    # The fragment stays: other sessions may include it.
    assert (root / "campaigns/vit/shared-components/checkpointer.yaml").exists()


def test_copying_to_this_session_keeps_a_fragment_that_holds_more(tmp_path):
    root = _campaign(tmp_path, {
        "shared-components/common.yaml": CHECKPOINTS + "timer: {call_every: 5}\n",
        "campaigns/vit/sessions/small.yaml": "includes: [../../../shared-components/common.yaml]\n" + SETTINGS,
    })
    before = _loaded(_session(root))

    save_session_edit(start_session_edit(_session(root), changes=[StopTakingComponent("checkpointer")]), root=root)

    assert _loaded(_session(root)) == before
    own = _written(_session(root))
    assert own["includes"] == [{"file": "../../../shared-components/common.yaml", "components": ["timer"]}]
    assert own["checkpointer"] == {"checkpoint_every": 10}
    # The fragment's later changes of it no longer reach the session.
    (root / "shared-components/common.yaml").write_text("checkpointer:\n  checkpoint_every: 99\n"
                                                        "timer: {call_every: 5}\n")
    assert _loaded(_session(root))["checkpointer"]["checkpoint_every"] == 10


@pytest.mark.parametrize("files, change, refusal", [
    # Set in part by an included file: share it where it is set.
    ({"campaigns/vit/shared-components/c.yaml": "checkpointer: {keep_last: 2}\n",
      "campaigns/vit/sessions/small.yaml": "includes: [../shared-components/c.yaml]\n" + SETTINGS + CHECKPOINTS},
     ShareComponent("checkpointer", SHARED_IN_CAMPAIGN), "in part"),
    ({}, ShareComponent("nothing", SHARED_IN_CAMPAIGN), "lists no component"),
    ({}, ShareComponent("checkpointer", "everywhere"), "level must be one of"),
    ({}, ShareComponent("checkpointer", SHARED_IN_CAMPAIGN, "../out"), "fragment's name"),
    ({"campaigns/vit/shared-components/checkpointer.yaml": "x: 1\n"},
     ShareComponent("checkpointer", SHARED_IN_CAMPAIGN), "never written over"),
    ({}, StopTakingComponent("checkpointer"), "own file only already"),
])
def test_a_move_that_cannot_be_made_is_refused_and_writes_nothing(tmp_path, files, change, refusal):
    root = _campaign(tmp_path, files)
    before = {path: path.read_bytes() for path in root.rglob("*.yaml")}
    edit = start_session_edit(_session(root), changes=[change])

    assert not plan_session_edit(edit, root=root).saveable
    with pytest.raises(PlanError, match=refusal):
        save_session_edit(edit, root=root)

    assert {path: path.read_bytes() for path in root.rglob("*.yaml")} == before


def test_a_session_outside_campaigns_shares_only_in_the_repository(tmp_path):
    root = _repository(tmp_path, {"configs/a.yaml": SETTINGS + CHECKPOINTS})
    edit = start_session_edit(root / "configs/a.yaml", changes=[ShareComponent("checkpointer", SHARED_IN_CAMPAIGN)])

    with pytest.raises(PlanError, match="in no campaign"):
        save_session_edit(edit, root=root)

    save_session_edit(edit.with_changes([ShareComponent("checkpointer", SHARED_IN_REPOSITORY)]), root=root)
    assert _written(root / "configs/a.yaml")["includes"] == ["../shared-components/checkpointer.yaml"]


def test_a_moved_entry_is_not_changed_in_the_same_edit(tmp_path):
    root = _campaign(tmp_path)
    edit = start_session_edit(_session(root), changes=[
        ShareComponent("checkpointer", SHARED_IN_CAMPAIGN),
        SessionChange({"path": "checkpointer.checkpoint_every", "value": 3})])

    problems = plan_session_edit(edit, root=root).problems

    assert any("one after the other" in problem.message for problem in problems)


def test_an_unrelated_change_is_saved_with_a_move(tmp_path):
    root = _campaign(tmp_path)
    edit = start_session_edit(_session(root), changes=[
        ShareComponent("checkpointer", SHARED_IN_CAMPAIGN),
        SessionChange({"path": "session_config.rng_seed", "value": 7})])

    save_session_edit(edit, root=root)

    assert _loaded(_session(root))["session_config"]["rng_seed"] == 7
    assert _loaded(_session(root))["checkpointer"] == {"checkpoint_every": 10}


def test_a_refused_save_leaves_no_folder_behind(tmp_path):
    root = _campaign(tmp_path)
    edit = start_session_edit(_session(root), changes=[
        ShareComponent("checkpointer", SHARED_IN_REPOSITORY, "deep/er/checkpoints")])

    def may_write(file):
        if file.endswith("checkpoints.yaml"):
            raise PermissionError(file)

    with pytest.raises(PermissionError):
        save_session_edit(edit, root=root, may_write=may_write)

    assert not (root / "shared-components").exists()


@pytest.mark.parametrize("change", [
    ShareComponent("checkpointer", SHARED_IN_CAMPAIGN),
    ShareComponent("checkpointer", SHARED_IN_REPOSITORY, "saving/often.yaml"),
    StopTakingComponent("checkpointer"),
])
def test_a_move_round_trips_through_its_mapping(change):
    assert type(change).from_mapping(change.to_mapping()) == change


@pytest.mark.parametrize("cls, data", [
    (ShareComponent, {"kind": "stop_taking_component", "entry": "x"}),
    (ShareComponent, {"kind": "share_component", "entry": "x"}),
    (ShareComponent, {"kind": "share_component", "entry": "x", "level": "campaign", "other": 1}),
    (StopTakingComponent, {"kind": "stop_taking_component", "entry": 3}),
    (StopTakingComponent, ["stop_taking_component"]),
])
def test_a_malformed_mapping_is_refused(cls, data):
    with pytest.raises(ValueError):
        cls.from_mapping(data)


RECORDER = "data_recorder:\n  scalars:\n    call_every: 3\n"


@pytest.mark.parametrize("file", ["campaigns/vit/shared-components/recorder.yaml", "shared-components/recorder.yaml"])
def test_a_shared_file_of_the_campaign_or_the_repository_is_included(tmp_path, file):
    root = _campaign(tmp_path, {file: RECORDER})
    edit = start_session_edit(_session(root), changes=[IncludeShared(file)])

    plan = plan_session_edit(edit, root=root)
    save_session_edit(edit, root=root)

    assert plan.saveable, plan.problems
    assert _written(_session(root))["includes"] == [os.path.relpath(root / file, _session(root).parent)]
    assert _loaded(_session(root))["data_recorder"] == {"scalars": {"call_every": 3}}
    assert _loaded(_session(root))["checkpointer"] == {"checkpoint_every": 10}


@pytest.mark.parametrize("file, files, why", [
    ("campaigns/vit/elsewhere/recorder.yaml", {"campaigns/vit/elsewhere/recorder.yaml": RECORDER}, "may include"),
    ("campaigns/other/shared-components/recorder.yaml",
     {"campaigns/other/campaign.yaml": "", "campaigns/other/shared-components/recorder.yaml": RECORDER}, "may include"),
    ("shared-components/missing.yaml", {}, "does not exist"),
    ("shared-components/saving.yaml", {"shared-components/saving.yaml": CHECKPOINTS}, "sets checkpointer"),
    ("../outside.yaml", {}, "path from the repository's root"),
])
def test_a_shared_file_the_session_may_not_include_is_refused(tmp_path, file, files, why):
    root = _campaign(tmp_path, files)
    edit = start_session_edit(_session(root), changes=[IncludeShared(file)])

    with pytest.raises(PlanError, match=why):
        save_session_edit(edit, root=root)


def test_a_shared_file_included_already_is_refused(tmp_path):
    root = _campaign(tmp_path, {"shared-components/recorder.yaml": RECORDER})
    save_session_edit(start_session_edit(_session(root), changes=[IncludeShared("shared-components/recorder.yaml")]),
                      root=root)
    again = start_session_edit(_session(root), changes=[IncludeShared("shared-components/recorder.yaml")])

    with pytest.raises(PlanError, match="includes shared-components/recorder.yaml already"):
        save_session_edit(again, root=root)


def test_an_include_reads_back_from_its_mapping():
    change = IncludeShared("shared-components/recorder.yaml")
    assert IncludeShared.from_mapping(change.to_mapping()) == change
    assert change.to_mapping() == {"kind": "include_shared", "file": "shared-components/recorder.yaml"}


def test_an_edit_about_to_include_a_shared_file_resolves_with_it(tmp_path):
    from naavik.config_files.edits import resolve, start_edit

    root = _campaign(tmp_path, {"shared-components/recorder.yaml": RECORDER})
    started = start_edit(_session(root))
    edit = type(started)(started.base_file, started.sources, (), (str(root / "shared-components/recorder.yaml"),))

    resolved = resolve(edit)

    assert resolved.problems == ()
    assert resolved.session["data_recorder"] == {"scalars": {"call_every": 3}}
    assert resolved.origins[("data_recorder", "scalars", "call_every")].file == str(root / "shared-components/recorder.yaml")
