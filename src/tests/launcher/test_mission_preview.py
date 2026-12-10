"""A mission file's text previewed before it is saved or committed: the
experiments it would launch on a host, every problem located, and what
only blocks launching it (not committed as it is, uncommitted changes)."""

from __future__ import annotations

import copy

import pytest
import torch
import yaml

from tests.launcher.test_host_end_to_end import here, repo  # noqa: F401 (fixture)
from tests.hpc.test_end_to_end import environment, session  # noqa: F401 (fixture)
from naavik.launcher.actions.hosts import HostSelection
from naavik.launcher.actions.missions import preview_mission
from naavik.launcher.actions.reporting import RecordingReporter
from naavik.launcher.errors import Item, ProblemKind
from naavik.launcher.__main__ import WorkstationFacts

pytestmark = pytest.mark.skipif(
    not torch.distributed.is_available() or not torch.distributed.is_gloo_available(),
    reason="the code check runs the session's components",
)


def preview(root, targets, mission):
    return preview_mission(mission, "batch.yaml", repository_root=root,
                           selection=HostSelection(hosts_file=targets, host="cluster"),
                           facts_for=WorkstationFacts, report=RecordingReporter())


def committed(root) -> dict:
    return yaml.safe_load((root / "batch.yaml").read_text())


def in_current_names(mission: dict) -> dict:
    """The fixture's mission file (earlier key names) as the builder writes it."""
    mission = copy.deepcopy(mission)
    jobs = mission.pop("groups")
    for job in jobs.values():
        job["recipes"] = job.pop("experiments")
        for recipe in job["recipes"]:
            recipe["vary"] = recipe.pop("matrix")
    mission["jobs"] = jobs
    return mission


def test_the_committed_mission_previews_its_experiments_with_no_problem(tmp_path, here):
    root = repo(tmp_path, session(tmp_path / "progress"), [1, 2])
    result = preview(root, here, committed(root))
    assert [task.name for task in result.experiments] == ["cpu/seeds/000", "cpu/seeds/001"]
    assert result.problems == ()


def test_an_unsaved_change_is_previewed_and_only_its_launch_is_blocked(tmp_path, here):
    root = repo(tmp_path, session(tmp_path / "progress"), [1, 2])
    mission = committed(root)
    mission["groups"]["cpu"]["experiments"][0]["matrix"][0]["values"] = [1, 2, 3]
    (root / "notes.txt").write_text("not committed")
    result = preview(root, here, mission)
    assert len(result.experiments) == 3
    assert {problem.kind for problem in result.problems} == {ProblemKind.LAUNCH_ONLY}
    texts = " ".join(problem.message for problem in result.problems)
    assert "differs from its committed version" in texts and "uncommitted changes" in texts


def test_a_mission_file_not_committed_yet_is_previewed(tmp_path, here):
    root = repo(tmp_path, session(tmp_path / "progress"), [1])
    mission = copy.deepcopy(committed(root))
    result = preview_mission(mission, "missions/new.yaml", repository_root=root,
                             selection=HostSelection(hosts_file=here, host="cluster"),
                             facts_for=WorkstationFacts, report=RecordingReporter())
    assert len(result.experiments) == 1
    (problem,) = result.problems
    assert problem.kind is ProblemKind.LAUNCH_ONLY and "not committed" in problem.message


def test_a_snapshot_launch_previews_unsaved_and_uncommitted_work_with_no_problem(tmp_path, here):
    root = repo(tmp_path, session(tmp_path / "progress"), [1, 2])
    mission = committed(root)
    mission["groups"]["cpu"]["experiments"][0]["matrix"][0]["values"] = [1, 2, 3]
    (root / "notes.txt").write_text("not committed")
    result = preview_mission(mission, "missions/new.yaml", repository_root=root,
                             selection=HostSelection(hosts_file=here, host="cluster", code_from="working_tree"),
                             facts_for=WorkstationFacts, report=RecordingReporter())
    assert len(result.experiments) == 3
    assert result.problems == ()
    assert result.code_from == "working_tree"
    assert "snapshot of the working tree" in result.snapshot and "1 untracked" in result.snapshot
    assert preview(root, here, committed(root)).code_from == "commit"


def test_a_vary_row_naming_a_component_the_session_lacks_is_located_at_its_row(tmp_path, here):
    root = repo(tmp_path, session(tmp_path / "progress"), [1])
    mission = in_current_names(committed(root))
    mission["jobs"]["cpu"]["recipes"][0]["vary"].append({"component": "no_such_component", "path": "every", "values": [1]})
    result = preview(root, here, mission)
    assert result.experiments == ()
    located = [problem for problem in result.problems if problem.location is not None]
    (problem,) = located
    assert problem.kind is ProblemKind.INVALID_VALUE
    assert problem.location.path == ("jobs", "cpu", "recipes", Item(0, "seeds"), "vary", Item(1))


def test_an_analysis_draft_has_a_recipe_per_set_of_picked_iterations(tmp_path):
    from tests.launcher.test_from_mission import SOURCE
    from tests.launcher.test_launch_session import project
    from naavik.launcher.actions.missions import analysis_draft
    from naavik.launcher.errors import HpcError

    root = project(tmp_path)
    draft = analysis_draft(root / "configs/model/base.yaml", SOURCE,
                           {"cpu/seeds/000": [4, 2], "cpu/seeds/001": [2, 4], "cpu/seeds/002": [4]})
    (job,) = draft["jobs"].values()
    assert job["recipes"] == [
        {"name": "at-2-4", "from_mission": {"id": SOURCE, "experiments": ["cpu/seeds/000", "cpu/seeds/001"],
                                            "checkpoint": [2, 4]}},
        {"name": "at-4", "from_mission": {"id": SOURCE, "experiments": ["cpu/seeds/002"], "checkpoint": [4]}}]
    assert draft["base"] == {"config_file": "configs/model/base.yaml"}
    for mission_id, picks, message in ((SOURCE, {}, "no checkpoint was picked"),
                                       ("arch", {"a": [1]}, "must be a launch's ID"),
                                       (SOURCE, {"a": [1.5]}, "whole numbers")):
        with pytest.raises(HpcError, match=message):
            analysis_draft(root / "configs/model/base.yaml", mission_id, picks)


def test_how_a_job_is_launched_not_fitting_its_session_is_a_launch_setting(tmp_path, here):
    root = repo(tmp_path, session(tmp_path / "progress"), [1])
    mission = in_current_names(committed(root))
    (job,) = mission["jobs"].values()
    # A session on a GPU, in a job that asks for none.
    job["recipes"][0]["vary"].append({"path": "session_config.device", "values": ["cuda"]})
    result = preview(root, here, mission)
    unfit = [problem for problem in result.problems if "requests no GPUs" in problem.message]
    assert unfit and all(problem.kind is ProblemKind.LAUNCH_SETTING for problem in unfit)


def test_an_analysis_draft_asks_for_the_gpus_its_session_needs(tmp_path):
    from tests.launcher.test_from_mission import SOURCE
    from tests.launcher.test_launch_session import project
    from naavik.launcher.actions.missions import analysis_after_draft, analysis_by_rule_draft, analysis_draft

    root = project(tmp_path)
    file = root / "configs/model/base.yaml"
    drafts = lambda: [analysis_draft(file, SOURCE, {"cpu/seeds/000": [2]}),
                      analysis_by_rule_draft(file, SOURCE, {"multiple_of": 2}),
                      analysis_after_draft(file, SOURCE)]
    # On the CPU: the project's defaults, no GPU.
    assert all("gpus" not in next(iter(draft["jobs"].values()))["per_experiment"] for draft in drafts())
    text = yaml.safe_load(file.read_text())
    text["sessions"][0].setdefault("session_config", {})["device"] = "cuda"
    file.write_text(yaml.safe_dump(text))
    assert [next(iter(draft["jobs"].values()))["per_experiment"]["gpus"] for draft in drafts()] == [1, 1, 1]


def test_an_analysis_draft_names_a_recipe_of_many_iterations_by_their_count_and_range(tmp_path):
    from tests.launcher.test_from_mission import SOURCE
    from tests.launcher.test_launch_session import project
    from naavik.launcher.actions.missions import analysis_draft

    root = project(tmp_path)
    many = list(range(2000, 40000, 2000))                # 19 iterations
    other = [2000, 3000, *range(6000, 38000, 2000), 38000]   # 19 too, from and to the same
    draft = analysis_draft(root / "configs/model/base.yaml", SOURCE,
                           {"cpu/seeds/000": many, "cpu/seeds/001": other, "cpu/seeds/002": [2000, 4000, 6000]})
    (job,) = draft["jobs"].values()
    assert [recipe["name"] for recipe in job["recipes"]] == [
        "at-19-from-2000-to-38000", "at-19-from-2000-to-38000-2", "at-2000-4000-6000"]
    assert job["recipes"][1]["from_mission"]["checkpoint"] == sorted(set(other))


def test_an_analysis_draft_by_rule_keeps_the_rule_in_one_recipe(tmp_path):
    from tests.launcher.test_from_mission import SOURCE
    from tests.launcher.test_launch_session import project
    from naavik.launcher.actions.missions import analysis_by_rule_draft
    from naavik.launcher.errors import HpcError

    root = project(tmp_path)
    session = root / "configs/model/base.yaml"
    draft = analysis_by_rule_draft(session, SOURCE, {"multiple_of": 1000, "latest": 3}, ["cpu/seeds/000"])
    (job,) = draft["jobs"].values()
    assert job["recipes"] == [{"name": "checkpoints-by-rule", "from_mission": {
        "id": SOURCE, "experiments": ["cpu/seeds/000"], "checkpoint": {"multiple_of": 1000, "latest": 3}}}]
    (job,) = analysis_by_rule_draft(session, SOURCE, {"at_least": 0})["jobs"].values()
    assert job["recipes"][0]["from_mission"] == {"id": SOURCE, "checkpoint": {"at_least": 0}}   # every experiment
    for mission_id, rule, experiments, message in (
            ("arch", {"latest": 1}, (), "must be a launch's ID"),
            (SOURCE, {}, (), "gives one of multiple_of"),
            (SOURCE, {"multiple_of": 0}, (), "multiple_of must be an integer >= 1"),
            (SOURCE, {"latest": 1}, ("a", "a"), "the experiments must be distinct names")):
        with pytest.raises(HpcError, match=message):
            analysis_by_rule_draft(session, mission_id, rule, experiments)
