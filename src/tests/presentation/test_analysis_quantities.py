"""What the analyses of a training's checkpoints measured and over what
(`analysis_quantities`), one analysis file at a time, one entry at a time,
and where each value comes from."""

from __future__ import annotations

import numpy as np
import pytest

from naavik import presentation
from naavik.presentation import AnalysisQuantities, PresentationError, Selection
from tests.presentation.test_analyses import SWEEP, WEIGHED, analysis, batches

DECLARED = {**WEIGHED, "norm": {"family": "layer"},
            "acts": {"axes": ["sample", "unit"], "sample_axis": "sample", "labels": {"unit": ["a", "b", "c"]}}}


@pytest.fixture
def measured(tmp_path):
    """The sweep analysed at checkpoints 10 and 20 with `probe.yaml`: `acc` weighed by `n`, `norm` a
    family of two layers, `acts` a tensor of 3 units over its samples; and at 10 once with `other.yaml`."""
    index = 0
    for checkpoint in (10, 20):
        for lr, seed in SWEEP:
            analysis(tmp_path, index, lr=lr, seed=seed, checkpoint=checkpoint, declared=DECLARED,
                     values=[{**row, "norm/fc1": lr, "norm/fc2": seed} for row in batches((4, 0.5), (2, 0.8))],
                     tensors={"acts": [np.full((5, 3), checkpoint / 10)]})
            index += 1
    analysis(tmp_path, index, lr=0.1, seed=1, checkpoint=10, file="configs/other.yaml", values=[{"loss": 1.0}])
    return Selection(directories=(str(tmp_path),))


def test_each_quantity_is_said_once_with_its_entries_role_and_weight(measured):
    found = presentation.analysis_quantities(measured, analysis="configs/probe.yaml")
    by_name = {each.name: each for each in found.quantities}
    assert sorted(by_name) == ["acc", "acts", "n", "norm"]                      # not other.yaml's loss
    assert (by_name["norm"].kind, by_name["norm"].axis, by_name["norm"].entries) == ("family", "layer", ("fc1", "fc2"))
    assert (by_name["acts"].kind, by_name["acts"].axis, by_name["acts"].entries) == ("tensor", "unit", ("a", "b", "c"))
    assert (by_name["acc"].kind, by_name["acc"].axis, by_name["acc"].entries) == ("scalar", None, ())
    assert by_name["acc"].weight == "n" and by_name["n"].weighs == ("acc",) and by_name["acc"].weighs == ()
    assert by_name["acc"].role == "sample" and by_name["acc"].fields == ("mean", "min", "max")
    assert by_name["acc"].analyses == 8


def test_the_runs_analysed_and_the_settings_they_differ_in_are_said(measured):
    found = presentation.analysis_quantities(measured, analysis="configs/probe.yaml")
    assert len(found.runs) == 4 and all(run.checkpoints == (10, 20) for run in found.runs)
    assert sorted((run.settings["optimizer:optimizer.kwargs.lr"], run.settings["session_config.rng_seed"])
                  for run in found.runs) == sorted(SWEEP)
    settings = {(each.of, each.name): each for each in found.settings}
    assert settings[("training", "optimizer:optimizer.kwargs.lr")].values == (0.1, 0.5)
    assert settings[("training", "optimizer:optimizer.kwargs.lr")].seed is False
    assert settings[("training", "session_config.rng_seed")].seed is True
    assert AnalysisQuantities.from_json(found.as_json()) == found
    assert found.launches == ()                                 # found under a directory, not a launch


def test_one_analysis_file_is_presented_on_its_own(measured):
    both = presentation.across_checkpoints(measured, "acc")
    one = presentation.across_checkpoints(measured, "acc", analysis="configs/probe.yaml")
    assert sum(point.sessions for line in one.lines for point in line.points) == 8
    assert sum(point.sessions for line in both.lines for point in line.points) == 8   # other.yaml has no acc
    assert presentation.analysis_values(measured, "loss", analysis="configs/other.yaml").cells
    with pytest.raises(PresentationError, match="no analysis writes 'loss'"):
        presentation.analysis_values(measured, "loss", analysis="configs/probe.yaml")
    with pytest.raises(PresentationError, match="they ran: configs/other.yaml, configs/probe.yaml"):
        presentation.value_over_training(measured, "norm", analysis="configs/missing.yaml")
    assert presentation.change_between_checkpoints(measured, "acc", analysis="configs/probe.yaml").lines


def test_one_entry_of_a_quantity_with_an_axis_is_asked_for_alone(measured):
    every = presentation.analysis_values(measured, "norm", analysis="configs/probe.yaml")
    one = presentation.analysis_values(measured, "norm", analysis="configs/probe.yaml", entry="fc2")
    assert {cell.entry for cell in one.cells} == {"fc2"} and len(one.cells) == 8
    assert one.cells == tuple(cell for cell in every.cells if cell.entry == "fc2")
    assert {cell.entry for cell in presentation.analysis_values(measured, "acts", entry="b").cells} == {"b"}
    with pytest.raises(PresentationError, match="has no entry 'fc3' along layer; it has: fc1, fc2"):
        presentation.analysis_values(measured, "norm", entry="fc3")
    with pytest.raises(PresentationError, match="no entries to choose from"):
        presentation.analysis_values(measured, "acc", entry="fc1")


def test_a_value_says_its_file_its_own_experiment_and_its_older_repeats(tmp_path):
    analysis(tmp_path, 0, lr=0.1, seed=1, checkpoint=10, values=[{"acc": 0.5}], session="session_20261201_120000")
    analysis(tmp_path, 1, lr=0.1, seed=1, checkpoint=10, values=[{"acc": 0.7}], session="session_20261202_120000")
    (shown,) = presentation.analysis_values(Selection(directories=(str(tmp_path),)), "acc").cells
    assert shown.value == 0.7 and shown.repeats == 2 and shown.others == ("eval/probe/000",)
    assert (shown.file, shown.analysis_experiment, shown.session_id) == ("configs/probe.yaml", "eval/probe/001",
                                                                          "eval/probe/001")
    assert shown.analysis_launch is None                    # found under a directory, not a launch
    (pooled,) = presentation.analysis_values(Selection(directories=(str(tmp_path),)), "acc", repeats="pooled").cells
    assert pooled.others == ("eval/probe/000",) and pooled.samples == 2


def test_each_run_says_which_of_the_analysis_s_own_settings_it_was_analysed_with_and_where(tmp_path):
    index = 0
    for checkpoint in (10, 20):
        for lr, seed in SWEEP:
            analysis(tmp_path, index, lr=lr, seed=seed, checkpoint=checkpoint, depth=1, values=[{"acc": 0.5}])
            index += 1
    analysis(tmp_path, index, lr=0.1, seed=1, checkpoint=20, depth=2, values=[{"acc": 0.7}])
    found = presentation.analysis_quantities(Selection(directories=(str(tmp_path),)), analysis="configs/probe.yaml")
    (depth,) = [each.name for each in found.settings if each.of == "analysis" and not each.seed]
    by_run = {(run.settings["optimizer:optimizer.kwargs.lr"], run.settings["session_config.rng_seed"]): run
              for run in found.runs}
    twice = by_run[(0.1, 1)]
    assert [(made.settings[depth], made.checkpoints) for made in twice.analysed_with] == [(1, (10, 20)), (2, (20,))]
    once = by_run[(0.5, 2)]
    assert [(made.settings[depth], made.checkpoints) for made in once.analysed_with] == [(1, (10, 20))]
    assert all(set(made.settings) >= {depth} for run in found.runs for made in run.analysed_with)
    assert AnalysisQuantities.from_json(found.as_json()) == found


def test_a_tensors_axes_and_a_familys_key_axis_are_said_each_apart(tmp_path):
    declared = {"norm": {"family": "layer"},
                "attention": {"axes": ["sample", "head", "layer"], "sample_axis": "sample",
                              "labels": {"head": ["cls", "sep"]}}}
    analysis(tmp_path, 0, lr=0.1, seed=1, checkpoint=10, declared=declared, values=[{"norm/fc1": 1.0, "norm/fc2": 2.0}],
             tensors={"attention": [np.zeros((4, 2, 3))]})
    found = presentation.analysis_quantities(Selection(directories=(str(tmp_path),)))
    by_name = {each.name: each for each in found.quantities}
    attention = by_name["attention"]
    assert (attention.axis, attention.entries[:2]) == ("head × layer", ("cls, 0", "cls, 1"))      # flattened, as before
    assert attention.axes == (presentation.EntryAxis("head", ("cls", "sep")), presentation.EntryAxis("layer", ("0", "1", "2")))
    assert by_name["norm"].axes == (presentation.EntryAxis("layer", ("fc1", "fc2")),)
    assert AnalysisQuantities.from_json(found.as_json()) == found
