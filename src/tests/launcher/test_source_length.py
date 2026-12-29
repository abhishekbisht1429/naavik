"""An analysis task's source says how long the training it analyses was
(`total_iterations`, as the checkpoint's manifest records it), so its
analyses can be placed at a share of training: whether its checkpoint is
known when the mission is compiled, read from the source mission, or chosen
when the task starts. A manifest that does not say leaves it out."""

from __future__ import annotations

import json

from naavik.launcher.compile.compiler import SourceCheckpoint
from naavik.launcher.remote.task import choose_source
from tests.launcher.test_analysis_after_training import _task
from tests.launcher.test_from_mission import SOURCE, Port, compile_with, mission, read, write_receipt
from tests.launcher.test_from_mission import analysis_mission, environment, here, trained_and_analysis_repo  # noqa: F401


def _checkpoint(mission_dir, experiment, iteration, manifest):
    directory = mission_dir / "tasks" / experiment / "sessions" / "session_1" / "checkpoints" / f"iteration_{iteration}"
    directory.mkdir(parents=True)
    (directory / "manifest.json").write_text(json.dumps(manifest))
    return str(directory)


def test_a_compiled_task_says_its_trainings_length_when_its_checkpoint_says_it(tmp_path):
    found = {"short/base/000": (SourceCheckpoint(f"/m/{SOURCE}/a/2000", 2000, 8000),),
             "short/base/001": (SourceCheckpoint(f"/m/{SOURCE}/b/1000", 1000),)}
    tasks = compile_with(tmp_path, mission(), Port(found)).plan.tasks
    by_experiment = {task.source["experiment"]: task.source for task in tasks}
    assert by_experiment["short/base/000"]["total_iterations"] == 8000
    assert "total_iterations" not in by_experiment["short/base/001"]            # not said: not guessed


def test_the_source_mission_gives_each_checkpoints_length_from_its_manifest(tmp_path):
    copy_dir = tmp_path / "hpc-results" / SOURCE
    (copy_dir / "groups" / "short").mkdir(parents=True)
    (copy_dir / "groups" / "short" / "tasks.tsv").write_text("index\ttask\n0\tshort/base/000\n")
    said = _checkpoint(copy_dir, "short/base/000", 7, {"iteration": 7, "total_iterations": 70})
    (copy_dir / "plan.json").write_text(json.dumps({"tasks": [{"name": "short/base/000", "variant": []}]}))
    found = read(tmp_path, "here", receipts_dir=write_receipt(tmp_path / "receipts"), fetched=str(tmp_path / "hpc-results"))
    assert found.problems == []
    assert found.experiments == {"short/base/000": (SourceCheckpoint(said, 7, 70),)}


def test_a_checkpoint_chosen_at_start_says_its_trainings_length_and_keeps_it(tmp_path):
    train = tmp_path / "train"
    _checkpoint(train, "cpu/seeds/000", 2, {"iteration": 2, "total_iterations": 4})
    newest = _checkpoint(train, "cpu/seeds/000", 4, {"iteration": 4, "total_iterations": 4})
    config_path, source = _task(tmp_path)
    chosen = choose_source(source, config_path)
    assert (chosen["checkpoint"], chosen["iteration"], chosen["total_iterations"]) == (newest, 4, 4)
    assert choose_source(source, config_path)["total_iterations"] == 4              # a later attempt keeps it


def test_a_checkpoint_chosen_at_start_whose_manifest_does_not_say_has_no_length(tmp_path):
    _checkpoint(tmp_path / "train", "cpu/seeds/000", 2, {"iteration": 2, "total_iterations": "many"})
    config_path, source = _task(tmp_path, iteration=2)
    chosen = choose_source(source, config_path)
    assert chosen["iteration"] == 2 and "total_iterations" not in chosen
