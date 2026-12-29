"""Analyses of a training sweep's checkpoints, run for real -- a training launch, then an analysis
mission over all of its checkpoints, launched twice -- and presented by checkpoint: what the
recorder declares (a weight, a family, a tensor's sample axis) is read from the sessions' own
events, a summary reduced in the session says what its samples do, and the second launch's
analyses stand for the first's."""

from __future__ import annotations

import json
import time
from pathlib import Path

import pytest
import yaml

from naavik import presentation
from naavik.cli import main as naavik_cli
from tests.hpc.batch_repo import make_repo
from tests.presentation.test_analyses import lines_of, through
from tests.hpc.test_end_to_end import COMPONENTS, environment, session  # noqa: F401 (fixture)
from tests.launcher.test_from_mission import analysis_mission, commit
from tests.test_utils import ANALYSIS_BATCHES_SOURCE, analysis_batches
from tests.launcher.test_host_end_to_end import here, launch, record  # noqa: F401 (fixture)

LR = "optimizer.optimizer.kwargs.lr"

PROBE = '''

import torch as _torch
from naavik.components import Step as _Step, requires_resource as _requires, step as _step, writes as _writes


@_step("probe", session_type="analysis")
@_requires("trained_model")
@_writes("weight", "accuracy", "size", "norms", "scores")
class Probe(_Step):
    """Three batches of 4, 4 and 2 samples: a batch's "accuracy" is the trained weight times the
    batch's number, a "norm" per layer, and a score per sample and head."""

    def run(self, session):
        weight = float(self.get_dependency("trained_model").model.weight.detach().reshape(-1)[0])
        size = (4, 4, 2)[session.iteration - 1]
        scores = _torch.full((size, 2), weight * session.iteration) * _torch.tensor([1.0, 3.0])
        return weight, weight * session.iteration, size, {"fc1": weight, "fc2": 2 * weight}, scores
'''

SCORES = {"key": "scores", "axes": ["sample", "head"], "sample_axis": "sample", "labels": {"head": ["cls", "sep"]},
          "combine": "mean"}


def wait(predicate, what, seconds=300):
    deadline = time.monotonic() + seconds
    while not predicate():
        assert time.monotonic() < deadline, f"timed out waiting for {what}"
        time.sleep(0.2)


def analysed_by(root, targets, capsys) -> Path:
    """The analysis mission launched and finished: its directory."""
    assert naavik_cli(["launch", str(root / "missions/eval.yaml"), "--targets", str(targets), "--yes"]) == 0
    directory = Path(capsys.readouterr().out.split("submitted: ")[1].splitlines()[0])
    names = [task["name"] for task in json.loads((directory / "plan.json").read_text())["tasks"]]
    wait(lambda: all(record(directory, name) for name in names), "the analysis records")
    assert all(record(directory, name)["exit_status"] == 0 for name in names), [record(directory, name).get("error") for name in names]
    return directory


def test_real_analyses_are_presented_as_their_sessions_declare_and_the_second_launch_stands_for_the_first(tmp_path, here, capsys):  # noqa: F811
    training = session(max_iterations=4)
    training["checkpointer"] = {"checkpoint_every": 2}
    analysis = {"session_type": "analysis",
                "session_config": {"rng_seed": 0, "sessions_dir": "./runs", "device": "cpu",
                                   "components_package": "my_project.components", "show_execution_graph": False},
                "trained_model": {"model_checkpoint_path": "unset"},
                # An analysis takes no run length: its iterations are its data's batches.
                **analysis_batches(3, register=False),
                "probe": {},
                "data_recorder": {
                    "scalars": {"call_every": 1, "values": {
                        "weight": {"key": "weight", "combine": "mean"}, "acc": {"key": "accuracy", "weight": "size"},
                        "plain": {"key": "accuracy", "combine": "mean"}, "size": "size",
                        "norm": {"key": "norms", "family": "layer", "combine": "mean"}}},
                    "tensors": {"call_every": 1, "values": {"raw": SCORES}},
                    "summaries": {"call_every": 1, "values": {"reduced": SCORES}}}}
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
    first = analysed_by(root, here, capsys)

    # One launch: 2 learning rates x 2 seeds x checkpoints at 2 and 4, each analysed once.
    once = presentation.Selection(launches=(first.name,))
    weights = {(cell.experiment, cell.checkpoint): cell.value for cell in presentation.analysis_values(once, "weight").cells}
    shown = presentation.analysis_values(once, "acc")
    assert (shown.role, shown.field, shown.axis, len(shown.cells), shown.notes) == ("sample", "mean", None, 8, ())
    for cell in shown.cells:
        weight = weights[(cell.experiment, cell.checkpoint)]
        # Batches of 4, 4 and 2 with accuracies w, 2w, 3w: the ten samples' mean is 1.8 w, not the batches' 2 w.
        assert (cell.samples, cell.repeats, cell.missing_weight) == (3, 1, 0) and cell.value == pytest.approx(1.8 * weight)
        assert (cell.low, cell.high) == (pytest.approx(weight), pytest.approx(3 * weight))
    unweighed = presentation.analysis_values(once, "plain")
    assert all(cell.value == pytest.approx(2 * weights[(cell.experiment, cell.checkpoint)]) for cell in unweighed.cells)

    # The summary reduced in the session says what the raw tensor's samples do, head by head.
    raw, reduced = presentation.analysis_values(once, "raw"), presentation.analysis_values(once, "reduced")
    assert (raw.axis, reduced.axis, len(reduced.cells)) == ("head", "head", 16)
    for a, b in zip(raw.cells, reduced.cells):
        assert (a.entry, a.experiment, a.checkpoint, a.samples) == (b.entry, b.experiment, b.checkpoint, 10)
        assert (a.value, a.deviation, a.low, a.high) == (pytest.approx(b.value), pytest.approx(b.deviation), b.low, b.high)
    assert {quantity.name: quantity.kind for quantity in presentation.quantities(once)}["reduced"] == "summary"

    # A family as the model trained: a norm per layer, fc2 twice fc1, the training seeds merged.
    over = through(once, "norm", "layer")
    assert ({each.name: each.values for each in over.coordinates}["layer"], [each.name for each in over.series]) == (
        ("fc1", "fc2"), [f"{LR}=0.05", f"{LR}=0.2"])
    for line in over.series:
        assert [(point.at, point.measures[0].analyses) for point in line.points] == [
            ((2.0, "fc1"), 2), ((2.0, "fc2"), 2), ((4.0, "fc1"), 2), ((4.0, "fc2"), 2)]
        fc1, fc2 = ([point.measures[0].mean for point in line.points if point.at[1] == layer] for layer in ("fc1", "fc2"))
        assert fc2 == pytest.approx([2 * value for value in fc1])
    lines = lines_of(through(once, "acc"))
    assert [(name, [(place, analyses) for place, analyses, _ in points]) for name, points in lines] == [
        (f"{LR}=0.05", [(2.0, 2), (4.0, 2)]), (f"{LR}=0.2", [(2.0, 2), (4.0, 2)])]
    moved = lines_of(through(once, "norm", change="previous"))
    assert [[place for place, _, _ in points] for _, points in moved] == [[4.0], [4.0]]
    assert all(mean > 0 for _, points in moved for _, _, mean in points)                   # the weights moved as they trained

    # Launched again: every analysis has a repeat, and the newer launch's stands for it.
    second = analysed_by(root, here, capsys)
    both = presentation.Selection(launches=(first.name, second.name))
    again = presentation.analysis_values(both, "acc")
    assert len(again.cells) == 8 and {cell.repeats for cell in again.cells} == {2}
    assert len(again.notes) == 8 and all("analysed 2 times; the newest is shown" in note for note in again.notes)
    # With two launches selected a session is named by its launch too: every cell shows the second's.
    assert all(cell.session_id.startswith(f"{second.name}/") for cell in again.cells) and first.name != second.name
    assert [cell.value for cell in again.cells] == pytest.approx([cell.value for cell in shown.cells])   # the same analysis, the same numbers
    pooled = presentation.analysis_values(both, "acc", repeats="pooled")
    assert {cell.samples for cell in pooled.cells} == {6}
    # Through training an analysis still counts once, also as `across` against the source iteration gives it.
    assert [[analyses for _, analyses, _ in points] for _, points in lines_of(through(both, "acc"))] == [[2, 2], [2, 2]]
    across = presentation.across(both, "plain", "source iteration", field="mean")
    assert [[point.sessions for point in line.points] for line in across.lines] == [[2, 2], [2, 2]]
