"""An analysis mission run `after` the training mission it analyses
(`from_mission`): its checkpoints do not exist when it is compiled, so each
task chooses its own when it starts, once the training has succeeded, and
records which it took."""

from __future__ import annotations

import json
from pathlib import Path

import pytest
import yaml

from naavik.launcher import CHOOSE_CHECKPOINT_AT_START, CHOSEN_AT_START
from naavik.launcher.compile.compiler import SourceMission
from naavik.launcher.compile.render import plan_files
from naavik.launcher.errors import PlanError
from naavik.launcher.remote import preflight
from naavik.launcher.remote.task import CAPABILITIES, CHOSEN_SOURCE_FILE, choose_source
from tests.launcher.test_from_mission import (  # noqa: F401 (fixtures)
    FOUND, SOURCE, analysis_mission, checkpoint_of, commit, compile_with, environment, here, launch, mission,
    record, trained_and_analysis_repo, wait_for,
)

MISSION_DIR = f"/scratch/{SOURCE}"


class Port:
    """The source mission as the host has it: its experiments (some with no
    checkpoint yet) and its folder there."""

    def __init__(self, mission_dir=MISSION_DIR, where="on host 'cluster' (read-only)"):
        self.mission_dir, self.where = mission_dir, where

    def __call__(self, mission_id):
        return SourceMission({name: () for name in FOUND}, [], self.where, {}, self.mission_dir)


def after_training(**origin):
    manifest = dict(mission(), after=[SOURCE])
    manifest["jobs"]["eval"]["recipes"][0]["from_mission"].update(origin)
    return manifest


def test_run_after_its_training_each_source_experiment_is_planned_with_its_checkpoint_chosen_at_start(tmp_path):
    compiled = compile_with(tmp_path, after_training(), Port())
    tasks = compiled.plan.tasks
    assert [task.source["experiment"] for task in tasks] == list(FOUND)      # none left out: none has one yet
    assert tasks[0].source == {
        "mission": SOURCE, "experiment": "short/base/000", "checkpoint": None, "iteration": None,
        "into": {"component": "trained_model", "path": ["model_checkpoint_path"]}, "variant": [],
        CHOSEN_AT_START: {"mission_dir": MISSION_DIR}}
    assert checkpoint_of(tasks[0]) == (f"(chosen when the task starts: the newest complete checkpoint of "
                                       f"{SOURCE} short/base/000)")
    assert any(f"chosen when its task starts (after {SOURCE} has succeeded)" in note for note in compiled.plan.notes)
    plan = json.loads(plan_files(compiled.plan, compiled.manifest.raw)["plan.json"])
    assert plan["preflight"]["capabilities"] == [CHOOSE_CHECKPOINT_AT_START]


def test_listed_iterations_make_one_experiment_each(tmp_path):
    tasks = compile_with(tmp_path, after_training(experiments=["short/*"], checkpoint=[2, 4]), Port()).plan.tasks
    assert [(task.source["experiment"], task.source["iteration"]) for task in tasks] == [
        ("short/base/000", 2), ("short/base/000", 4), ("short/base/001", 2), ("short/base/001", 4),
        ("short/base/002", 2), ("short/base/002", 4)]


def test_every_checkpoint_of_a_mission_not_yet_run_is_refused(tmp_path):
    with pytest.raises(PlanError) as raised:
        compile_with(tmp_path, after_training(checkpoint="all"), Port())
    (problem,) = [item for item in raised.value.located if "runs after" in item.message]
    assert "choose `latest` or a list of iterations" in problem.message
    assert (problem.kind.value, str(problem.location)) == (
        "conflict", "jobs.eval.recipes[test-set].from_mission.checkpoint")


def test_a_source_read_elsewhere_than_its_host_is_refused(tmp_path):
    with pytest.raises(PlanError, match="not read on the host this mission runs on"):
        compile_with(tmp_path, after_training(), Port(mission_dir=None, where="from its fetched copy"))


def test_a_plan_without_such_a_checkpoint_asks_for_no_capability(tmp_path):
    from tests.launcher.test_from_mission import Port as Listed

    compiled = compile_with(tmp_path, mission(), Listed())
    assert "capabilities" not in json.loads(plan_files(compiled.plan, compiled.manifest.raw)["plan.json"])["preflight"]


def test_a_host_whose_task_entry_point_cannot_choose_at_start_is_refused_at_preflight():
    expected = {"protocol_version": 2, "capabilities": [CHOOSE_CHECKPOINT_AT_START]}
    older = {"protocol_versions": [2], "capabilities": ["resume", "restart", "extend"]}
    assert any("cannot choose checkpoint at start" in problem for problem in preflight.compare(older, expected, "/s"))
    assert CHOOSE_CHECKPOINT_AT_START in CAPABILITIES
    assert not any("choose" in problem for problem in
                   preflight.compare({**older, "capabilities": list(CAPABILITIES)}, expected, "/s"))


def _checkpoint(mission_dir: Path, experiment, session, iteration, *, complete=True, name=None):
    directory = mission_dir / "tasks" / experiment / "sessions" / session / "checkpoints" / (name or f"iteration_{iteration}")
    directory.mkdir(parents=True)
    if complete:
        (directory / "manifest.json").write_text(json.dumps({"iteration": iteration}))
    return str(directory)


def _task(tmp_path, iteration=None):
    """A planned task's config and source, its checkpoint chosen at start."""
    config_path = tmp_path / "eval" / "tasks" / "eval" / "test" / "000" / "config.yaml"
    config_path.parent.mkdir(parents=True)
    config_path.write_text(yaml.safe_dump({"sessions": [{"trained_model": {"model_checkpoint_path": "(chosen)"}}]}))
    source = {"mission": SOURCE, "experiment": "cpu/seeds/000", "checkpoint": None, "iteration": iteration,
              "into": {"component": "trained_model", "path": ["model_checkpoint_path"]}, "variant": [],
              CHOSEN_AT_START: {"mission_dir": str(tmp_path / "train")}}
    return str(config_path), source


def test_a_task_takes_the_newest_complete_checkpoint_and_keeps_it_for_its_later_attempts(tmp_path):
    train = tmp_path / "train"
    _checkpoint(train, "cpu/seeds/000", "session_1", 2)
    newest = _checkpoint(train, "cpu/seeds/000", "session_1", 4)
    _checkpoint(train, "cpu/seeds/000", "session_1", 6, complete=False)          # still being written
    _checkpoint(train, "cpu/seeds/000", "session_1", 8, name="iteration_8.tmp")
    config_path, source = _task(tmp_path)

    chosen = choose_source(source, config_path)
    assert (chosen["checkpoint"], chosen["iteration"]) == (newest, 4)
    assert CHOSEN_AT_START not in chosen
    assert yaml.safe_load(Path(config_path).read_text())["sessions"][0]["trained_model"]["model_checkpoint_path"] == newest

    _checkpoint(train, "cpu/seeds/000", "session_2", 10)                         # written later: a resume keeps 4
    assert choose_source(source, config_path)["iteration"] == 4
    assert json.loads((Path(config_path).parent / CHOSEN_SOURCE_FILE).read_text())["iteration"] == 4


def test_a_listed_iteration_the_experiment_lacks_fails_the_task_saying_what_it_has(tmp_path):
    _checkpoint(tmp_path / "train", "cpu/seeds/000", "session_1", 2)
    config_path, source = _task(tmp_path, iteration=4)
    with pytest.raises(RuntimeError, match=r"no complete checkpoint at iteration 4 \(it has: 2\)"):
        choose_source(source, config_path)


def test_a_planned_checkpoint_is_kept_as_it_is(tmp_path):
    source = {"mission": SOURCE, "experiment": "x", "checkpoint": "/c/4", "iteration": 4}
    assert choose_source(source, str(tmp_path / "config.yaml")) == source
    assert choose_source(None, str(tmp_path / "config.yaml")) is None


def test_an_analysis_launched_after_its_training_runs_on_the_checkpoints_it_wrote(tmp_path, here, capsys):
    from naavik.cli import main as naavik_cli

    root = trained_and_analysis_repo(tmp_path)
    train_dir, train_receipt = launch(root, here, capsys)
    manifest = dict(analysis_mission(train_receipt["batch_id"]), after=[train_receipt["batch_id"]])
    commit(root, "missions/eval.yaml", manifest)
    assert naavik_cli(["launch", str(root / "missions/eval.yaml"), "--targets", str(here), "--yes"]) == 0
    eval_dir = Path(capsys.readouterr().out.split("submitted: ")[1].splitlines()[0])

    plan = json.loads((eval_dir / "plan.json").read_text())
    assert [task["source"]["checkpoint"] for task in plan["tasks"]] == [None, None]
    for task in plan["tasks"]:
        wait_for(lambda: record(eval_dir, task["name"]), f"{task['name']}'s record")
        done = record(eval_dir, task["name"])
        assert done["exit_status"] == 0, done.get("error")
        assert done["source"]["iteration"] == 4                            # the training's last checkpoint
        assert done["source"]["checkpoint"].startswith(str(train_dir))
        config = yaml.safe_load((eval_dir / "tasks" / task["name"] / "config.yaml").read_text())
        assert config["sessions"][0]["trained_model"]["model_checkpoint_path"] == done["source"]["checkpoint"]
