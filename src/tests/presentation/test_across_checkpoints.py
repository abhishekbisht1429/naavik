"""Analyses of a training sweep's checkpoints, run for real (a training launch, then an analysis
launch over all of its checkpoints), presented against the iteration of the checkpoint each
analysed: an analysis inherits its settings from the training run whose checkpoint it loaded."""

from __future__ import annotations

import json
import time
from pathlib import Path

import pytest
import yaml

from naavik import presentation
from naavik.cli import main as naavik_cli
from tests.hpc.batch_repo import make_repo
from tests.hpc.test_end_to_end import COMPONENTS, environment, session  # noqa: F401 (fixture)
from tests.launcher.test_from_mission import analysis_mission, commit
from tests.test_utils import ANALYSIS_BATCHES_SOURCE, analysis_batches
from tests.launcher.test_host_end_to_end import here, launch, record  # noqa: F401 (fixture)

LR, SEED = "source optimizer.optimizer.kwargs.lr", "source session_config.rng_seed"

PROBE = '''

from naavik.components import Step as _Step, requires_resource as _requires, step as _step, writes as _writes


@_step("probe", session_type="analysis")
@_requires("trained_model")
@_writes("weight", "sample")
class Probe(_Step):
    """The trained model's weight, and that weight times the analysis's iteration (a value that
    differs between the analysis's own iterations)."""

    def run(self, session):
        weight = float(self.get_dependency("trained_model").model.weight.detach().reshape(-1)[0])
        return weight, weight * session.iteration
'''


def wait(predicate, what, seconds=300):
    deadline = time.monotonic() + seconds
    while not predicate():
        assert time.monotonic() < deadline, f"timed out waiting for {what}"
        time.sleep(0.2)


def test_analyses_are_placed_at_the_iteration_of_the_checkpoint_each_analysed(tmp_path, here, capsys):  # noqa: F811
    training = session(max_iterations=4)
    training["checkpointer"] = {"checkpoint_every": 2}
    analysis = {"session_type": "analysis",
                "session_config": {"rng_seed": 0, "sessions_dir": "./runs", "device": "cpu",
                                   "components_package": "my_project.components", "show_execution_graph": False},
                "trained_model": {"model_checkpoint_path": "unset"},
                # An analysis takes no run length: its iterations are its data's batches.
                **analysis_batches(2, register=False),
                "probe": {},
                "data_recorder": {"scalars": {"call_every": 1, "values": {"weight": "weight", "sample": "sample"}}}}
    train_mission = {
        "format_version": 1, "name": "train",
        "code": {"framework_from": "installed", "python_paths": ["."]},
        "base": {"config_file": "configs/train.yaml", "engine_options": ["--process_timeout_on_join", "30"]},
        "jobs": {"cpu": {"per_experiment": {"walltime": "00:30:00", "cpus": 2, "memory": "4G"},
                         "max_parallel_experiments": 4,
                         "recipes": [{"name": "sweep", "vary": [
                             {"path": "optimizer.optimizer.kwargs.lr", "values": [0.05, 0.2]},
                             {"path": "session_config.rng_seed", "values": [1, 2]}]}]}},
    }
    root = make_repo(tmp_path, manifest=train_mission, config={"sessions": [training]}, requirements=None,
                     extra_files={"my_project/components.py": COMPONENTS.read_text() + PROBE + ANALYSIS_BATCHES_SOURCE,
                                  "configs/analysis.yaml": yaml.safe_dump({"sessions": [analysis]})})
    train_dir, train_receipt = launch(root, here, capsys)
    trained = [f"cpu/sweep/00{index}" for index in range(4)]
    wait(lambda: all(record(train_dir, name) for name in trained), "the training records")
    assert all(record(train_dir, name)["exit_status"] == 0 for name in trained)

    mission = analysis_mission(train_receipt["batch_id"], checkpoint="all")
    mission["jobs"]["eval"]["max_parallel_experiments"] = 4
    commit(root, "missions/eval.yaml", mission)
    assert naavik_cli(["launch", str(root / "missions/eval.yaml"), "--targets", str(here), "--yes"]) == 0
    eval_dir = Path(capsys.readouterr().out.split("submitted: ")[1].splitlines()[0])
    analysed = [task["name"] for task in json.loads((eval_dir / "plan.json").read_text())["tasks"]]
    assert len(analysed) == 8                                      # 2 learning rates x 2 seeds x checkpoints at 2 and 4
    wait(lambda: all(record(eval_dir, name) for name in analysed), "the analysis records")
    assert all(record(eval_dir, name)["exit_status"] == 0 for name in analysed), [
        record(eval_dir, name).get("error") for name in analysed]

    selection = presentation.Selection(launches=(eval_dir.name,))
    shown = presentation.across(selection, "weight", "source iteration")
    # No analysis has a learning rate of its own: the lines are the training runs' whose checkpoints they loaded.
    assert [line.name for line in shown.lines] == [f"{LR}=0.05", f"{LR}=0.2"] and shown.notes == ()
    assert [line.settings for line in shown.lines] == [{LR: 0.05}, {LR: 0.2}]
    slow, fast = ([(point.x, point.sessions) for point in line.points] for line in shown.lines)
    assert slow == fast == [(2.0, 2), (4.0, 2)]                    # each checkpoint once; the training seeds merged
    for line in shown.lines:
        early, late = line.points
        assert 0 < early.mean < late.mean and early.low <= early.mean <= early.high   # the weight grows as it trains
        assert early.deviation is not None
    assert shown.lines[0].points[1].mean < shown.lines[1].points[1].mean             # further, the higher the rate

    # Without seed groups a training seed is a setting like another: a line each.
    apart = presentation.across(presentation.Selection(launches=(eval_dir.name,), seed_groups=False),
                                "weight", "source iteration")
    assert [line.name for line in apart.lines] == [f"{LR}={rate}, {SEED}={seed}" for rate in (0.05, 0.2) for seed in (1, 2)]
    assert all(point.sessions == 1 and point.deviation is None for line in apart.lines for point in line.points)

    # An analysis's own iterations are samples: `sample` is the weight times 1, then times 2.
    last = presentation.across(selection, "sample", "source iteration")
    mean = presentation.across(selection, "sample", "source iteration", field="mean")
    for of_weight, of_last, of_mean in zip(shown.lines, last.lines, mean.lines):
        for weight, final, whole in zip(of_weight.points, of_last.points, of_mean.points):
            assert final.mean == pytest.approx(2 * weight.mean) and whole.mean == pytest.approx(1.5 * weight.mean)

    placed = presentation.provenance(selection)
    assert {(each.launch, each.mission_file, each.job, each.recipe) for each in placed.sessions} == {
        (eval_dir.name, "missions/eval.yaml", "eval", "test")}
    assert sorted(each.experiment for each in placed.sessions) == sorted(analysed)
    assert [(quantity.name, quantity.kind, quantity.sessions, quantity.recordings)
            for quantity in presentation.quantities(selection)] == [("sample", "scalar", 8, 16), ("weight", "scalar", 8, 16)]
