"""Analyses of a training's checkpoints (`presentation.analysis_values`, and charts of them through
training, `analysis_chart`): each analysis's quantity reduced over the
samples it went through, placed at the checkpoint it analysed; the newest repeat standing for an
analysis run again; seeds (the analysis's own, the training's) merged with each analysis counting
once; weights, families and a tensor's sample axis read as the session declares them."""

from __future__ import annotations

import dataclasses
import json
import math
import re
import statistics

import numpy as np
import pytest
import yaml

from naavik import events, presentation
from naavik.components.builtin.observability import SessionMetrics
from naavik.data_files import SessionDataSaved, SummaryFormat
from naavik.presentation import PLACE_ALONG_TRAINING as PLACE
from naavik.presentation import ChartMeasure, CombineNotChosen, PresentationError, Selection
from naavik.quantities import CombineChoice, SessionQuantitiesDeclared
from naavik.session.session_events import SESSION_EVENTS_FILE
from naavik.summaries import summary_operators

TRAINED = "train-20261118T090000Z-9e04101571a2"
LR = {"component": "optimizer", "path": ["optimizer", "kwargs", "lr"]}
SEED = {"path": ["session_config", "rng_seed"]}
INTO = {"component": "trained_model", "path": ["model_checkpoint_path"]}
LR_SETTING = "optimizer:optimizer.kwargs.lr"
#: The analysis session file `analysis` records its sessions as having run.
FILE = "configs/probe.yaml"


def through(selection, quantity, *keep, **asked):
    """The chart of `quantity` (a `ChartMeasure`'s keywords among `asked`) along training and `keep`."""
    measure = {name: asked.pop(name) for name in ("field", "entry", "change", "distance") if name in asked}
    return presentation.analysis_chart(selection, [ChartMeasure(quantity, **measure)], [PLACE, *keep], **asked)


def lines_of(chart, measure: int = 0) -> list:
    """Each series of `chart` as (its name, [(place, analyses, mean) of each of its points])."""
    def place(point):
        return point.at[chart.keep.index(PLACE)] if PLACE in chart.keep else point.place
    return [(each.name, [(place(point), point.measures[measure].analyses, point.measures[measure].mean) for point in each.points])
            for each in chart.series]


def combined(declared, names, combine):
    """`declared` with every quantity of `names` that says no strategy of its own combined by `combine`."""
    declared = {name: dict(of) for name, of in (declared or {}).items()}
    families = {name for name, of in declared.items() if "family" in of}
    for name in dict.fromkeys([*declared, *names]):
        if name not in declared and name.split("/")[0] in families:
            continue                                # a member of a family: its family says it
        said = declared.setdefault(name, {})
        if not {"combine", "weight"} & said.keys() and said.get("role") != "progress":
            said["combine"] = combine
    return declared


def analysis(root, index, *, lr, seed, checkpoint, values=(), declared=None, tensors=None, depth=1, own_seed=0,
             session="session_20261201_120000", file="configs/probe.yaml", trained_depth=None, summaries=None,
             combine="mean"):
    """An analysis session of the checkpoint at `checkpoint` of the training run (lr, seed):
    `values` is what it records at each of its iterations ({name: number}), `tensors` the arrays it
    saves ({name: [array per iteration]}), `declared` what it declares of its quantities. Every
    quantity it records is declared combined over its batches by `combine`, unless it says how
    itself (None: only what `declared` says)."""
    if combine is not None and not isinstance(declared, str):
        declared = combined(declared, [name for recorded in values for name in recorded] + [*(tensors or {}), *(summaries or {})],
                            combine)
    task_dir = root / "tasks" / "eval" / "probe" / f"{index:03d}"
    session_dir = task_dir / "sessions" / session
    session_dir.mkdir(parents=True)
    trained = f"cpu/sweep/{[0.1, 0.5].index(lr) * 2 + [1, 2].index(seed) + 10 * (trained_depth or 0):03d}"
    path = f"/m/{TRAINED}/tasks/{trained}/sessions/s/checkpoints/{checkpoint}"
    config = {"session_type": "analysis",
              "session_config": {"rng_seed": own_seed, "sessions_dir": str(task_dir / "sessions"), "max_iterations": 10,
                                 "components_package": "my_project.components"},
              "trained_model": {"model_checkpoint_path": path}, "probe": {"depth": depth}}
    (session_dir / "config.yaml").write_text(yaml.safe_dump(config), encoding="utf-8")
    (task_dir / "variant.json").write_text("[]")
    source = {"mission": TRAINED, "experiment": trained, "checkpoint": path, "iteration": checkpoint, "into": INTO,
              "variant": [{"address": LR, "value": lr}, {"address": SEED, "value": seed}]}
    if trained_depth is not None:               # the training varied a setting the analysis has under the same name
        source["variant"].append({"address": {"path": ["probe", "depth"]}, "value": trained_depth})
    (task_dir / "record.json").write_text(json.dumps({"exit_status": 0, "source": source, "config_file": file}))
    with events.EventWriter(events.FileStore(session_dir / SESSION_EVENTS_FILE)) as writer:
        if declared:
            writer.emit(SessionQuantitiesDeclared(quantities=declared))
        for iteration, recorded in enumerate(values, start=1):
            writer.emit(SessionMetrics(iteration=iteration, values=dict(recorded)))
        for name, arrays in (tensors or {}).items():
            for iteration, array in enumerate(arrays, start=1):
                saved = f"data/{name}/{iteration}.npy"
                (session_dir / saved).parent.mkdir(parents=True, exist_ok=True)
                np.save(session_dir / saved, array)
                writer.emit(SessionDataSaved(name=name, iteration=iteration, path=saved, kind="tensor",
                                             shape=tuple(array.shape), dtype=array.dtype.name, format="npy"))
        for name, arrays in (summaries or {}).items():          # [sample, ...] reduced over its samples, as recorded
            for iteration, array in enumerate(arrays, start=1):
                reduce = summary_operators("torch")
                flat = array.reshape(len(array), -1)
                merged = reduce.merged(reduce.of_values(np.full(flat.size, iteration), flat.reshape(-1)),
                                       np.tile(np.arange(flat.shape[1]), len(array)), flat.shape[1])
                saved = f"data/{name}/{iteration}.npz"
                (session_dir / saved).parent.mkdir(parents=True, exist_ok=True)
                with open(session_dir / saved, "wb") as file:
                    described = SummaryFormat().write({part: of.reshape(array.shape[1:]) for part, of in reduce.parts(merged).items()}, file)
                writer.emit(SessionDataSaved(name=name, iteration=iteration, path=saved, kind="summary",
                                             shape=described.shape, format="summary"))


def batches(*of_sizes_and_means):
    """What an analysis records batch by batch: each batch's mean as `acc`, its size as `n`."""
    return [{"acc": mean, "n": size} for size, mean in of_sizes_and_means]


WEIGHED = {"acc": {"weight": "n"}}
SWEEP = [(0.1, 1), (0.1, 2), (0.5, 1), (0.5, 2)]


@pytest.fixture
def analysed(tmp_path):
    """Every run of a sweep (2 learning rates x 2 seeds) analysed at checkpoints 10 and 20: `acc` a
    batch's mean weighed by its size `n` (batches of 4, 4 and 2), `plain` one number per iteration."""
    index = 0
    for checkpoint in (10, 20):
        for lr, seed in SWEEP:
            level = lr + seed / 10 + checkpoint / 100                # 0.3 .. 0.9
            analysis(tmp_path, index, lr=lr, seed=seed, checkpoint=checkpoint, declared=WEIGHED, values=[
                {"acc": level, "n": 4, "plain": level}, {"acc": level + 0.2, "n": 4, "plain": level + 0.2},
                {"acc": level + 0.7, "n": 2, "plain": level + 0.7}])
            index += 1
    return tmp_path


def cell(shown, *, lr, seed, checkpoint, entry=None):
    experiment = f"cpu/sweep/{[0.1, 0.5].index(lr) * 2 + [1, 2].index(seed):03d}"
    (found,) = [each for each in shown.cells if (each.experiment, each.checkpoint, each.entry) == (experiment, checkpoint, entry)]
    return found


def test_an_analysis_says_its_quantity_over_its_samples_weighed_as_it_declares(analysed):
    shown = presentation.analysis_values(Selection(directories=(str(analysed),)), "acc")
    assert (shown.quantity, shown.field, shown.role, shown.repeats, shown.axis, shown.notes) == ("acc", "mean", "sample", "newest", None, ())
    assert len(shown.cells) == 8
    one = cell(shown, lr=0.1, seed=1, checkpoint=10)                # level 0.3: batches 0.3 (4), 0.5 (4), 1.0 (2)
    assert (one.launch, one.session_id, one.repeats, one.samples, one.nonfinite, one.missing_weight) == (TRAINED, "eval/probe/000", 1, 3, 0, 0)
    assert one.value == one.mean == pytest.approx((4 * 0.3 + 4 * 0.5 + 2 * 1.0) / 10)       # the ten samples' mean: 0.52
    assert (one.low, one.high) == (pytest.approx(0.3), pytest.approx(1.0))
    between = 4 * (0.3 - 0.52) ** 2 + 4 * (0.5 - 0.52) ** 2 + 2 * (1.0 - 0.52) ** 2
    assert one.deviation == pytest.approx(math.sqrt(between / (10 * 2 / 3)))                # weighted, between the batches
    # Unweighed, the same batches' means count alike, the small last batch as much as a full one.
    plain = cell(presentation.analysis_values(Selection(directories=(str(analysed),)), "plain"), lr=0.1, seed=1, checkpoint=10)
    assert plain.value == pytest.approx(0.6) and plain.deviation == pytest.approx(statistics.stdev([0.3, 0.5, 1.0]))
    lowest = presentation.analysis_values(Selection(directories=(str(analysed),)), "acc", field="min")
    assert cell(lowest, lr=0.5, seed=2, checkpoint=20).value == pytest.approx(0.9) and lowest.field == "min"
    assert presentation.AnalysisValues.from_json(json.loads(json.dumps(shown.as_json()))) == shown


def test_a_value_asked_for_by_name_is_any_of_the_reducing_strategies_and_progress_says_its_last(tmp_path):
    for index, (lr, seed) in enumerate(SWEEP[:2]):
        analysis(tmp_path, index, lr=lr, seed=seed, checkpoint=10, declared={"fit": {"role": "progress"}},
                 values=[{"fit": 0.9, "acc": 0.1}, {"fit": 0.4, "acc": 0.3}])
    selection = Selection(directories=(str(tmp_path),))
    asked = {field: [each.value for each in presentation.analysis_values(selection, "acc", field=field).cells]
             for field in ("mean", "sum", "min", "max", "last")}
    assert asked == {"mean": [pytest.approx(0.2)] * 2, "sum": [pytest.approx(0.4)] * 2, "min": [0.1, 0.1],
                     "max": [0.3, 0.3], "last": [0.3, 0.3]}
    with pytest.raises(PresentationError, match="fit of an analysis is one of mean, sum, min, max, last; got 'median'"):
        presentation.analysis_values(selection, "fit", field="median")
    fitted = presentation.analysis_values(selection, "fit")
    assert (fitted.role, fitted.field, [each.value for each in fitted.cells]) == ("progress", "last", [0.4, 0.4])
    assert through(selection, "fit").measures[0].field == "last"


def test_a_quantity_nothing_says_how_to_combine_has_no_value_per_analysis_until_a_strategy_is_chosen(tmp_path):
    for index, (lr, seed) in enumerate(SWEEP[:2]):
        analysis(tmp_path, index, lr=lr, seed=seed, checkpoint=10, combine=None, declared={"acc": {"weight": "n"}},
                 values=[{"acc": 0.2, "n": 3, "loss": 1.0}, {"acc": 0.6, "n": 1, "loss": 3.0}])
    selection = Selection(directories=(str(tmp_path),))
    by_name = {each.name: each for each in presentation.analysis_quantities(selection).quantities}
    assert (by_name["loss"].combine, by_name["loss"].combine_source) == (None, None)         # nothing is assumed
    assert (by_name["acc"].combine, by_name["acc"].combine_source) == ("mean", "config")     # a weight is a mean's
    assert by_name["loss"].combines == ("mean", "sum", "min", "max", "last", "concat")
    with pytest.raises(CombineNotChosen, match="loss has no combine.*choose one of mean, sum, min, max, last") as refused:
        presentation.analysis_values(selection, "loss")
    assert (refused.value.quantity, refused.value.strategies) == ("loss", ("mean", "sum", "min", "max", "last"))
    with pytest.raises(CombineNotChosen):
        through(selection, "loss")
    assert [each.value for each in presentation.analysis_values(selection, "loss", field="max").cells] == [3.0, 3.0]

    # Chosen where results are shown: it stands in place of what was recorded, for the values and the charts alike.
    chosen = {(FILE, "loss"): CombineChoice("sum"), (FILE, "acc"): CombineChoice("mean")}
    by_name = {each.name: each for each in presentation.analysis_quantities(selection, combines=chosen).quantities}
    assert (by_name["loss"].combine, by_name["loss"].combine_source) == ("sum", "override")
    assert (by_name["acc"].combine, by_name["acc"].combine_source, by_name["acc"].weight) == ("mean", "override", None)
    summed = presentation.analysis_values(selection, "loss", combines=chosen)
    assert (summed.field, [each.value for each in summed.cells]) == ("sum", [4.0, 4.0])
    assert through(selection, "loss", combines=chosen).measures[0].field == "sum"
    weighed = presentation.analysis_values(selection, "acc")                              # 3 x 0.2 and 1 x 0.6
    plain = presentation.analysis_values(selection, "acc", combines=chosen)               # each batch alike
    assert (weighed.cells[0].value, plain.cells[0].value) == (pytest.approx(0.3), pytest.approx(0.4))
    weighed_by = presentation.analysis_values(selection, "loss", combines={(FILE, "loss"): CombineChoice("mean", weight="n")})
    assert weighed_by.cells[0].value == pytest.approx((3 * 1.0 + 1 * 3.0) / 4)
    # Chosen as not combined: what was recorded no longer says a strategy.
    with pytest.raises(CombineNotChosen, match="acc has no combine"):
        presentation.analysis_values(selection, "acc", combines={(FILE, "acc"): CombineChoice("none")})
    with pytest.raises(PresentationError, match="loss is combined by concat: every value of it is kept"):
        presentation.analysis_values(selection, "loss", combines={(FILE, "loss"): CombineChoice("concat")})


def test_analyses_that_do_not_agree_on_a_strategy_are_refused_until_one_is_chosen_for_them_all(tmp_path):
    analysis(tmp_path, 0, lr=0.1, seed=1, checkpoint=10, combine="mean", values=[{"loss": 1.0}, {"loss": 3.0}])
    analysis(tmp_path, 1, lr=0.1, seed=2, checkpoint=10, combine="max", values=[{"loss": 1.0}, {"loss": 3.0}])
    selection = Selection(directories=(str(tmp_path),))
    (loss,) = presentation.analysis_quantities(selection).quantities
    assert (loss.combine, loss.combine_source) == (None, "mixed")
    with pytest.raises(PresentationError, match="the analyses do not agree on how loss is combined over their batches: "
                                                "mean in eval/probe/000; max in eval/probe/001"):
        presentation.analysis_values(selection, "loss")
    chosen = {(FILE, "loss"): CombineChoice("min")}
    assert [each.value for each in presentation.analysis_values(selection, "loss", combines=chosen).cells] == [1.0, 1.0]
    (loss,) = presentation.analysis_quantities(selection, combines=chosen).quantities
    assert (loss.combine, loss.combine_source) == ("min", "override")


def test_through_training_each_analysis_counts_once_on_the_line_of_its_seed_group(analysed):
    selection = Selection(directories=(str(analysed),))
    shown = through(selection, "acc")
    assert (shown.measures[0].quantity, shown.measures[0].field, shown.along) == ("acc", "mean", "iteration")
    low, high = shown.series
    assert (low.name, low.settings) == (f"{LR_SETTING}=0.1", {LR_SETTING: 0.1})
    first, second = (point.measures[0] for point in low.points)
    means = [0.52 + 0.0, 0.52 + 0.1]                                 # seeds 1 and 2 at checkpoint 10: levels 0.3 and 0.4
    assert lines_of(shown)[0][1] == [(10.0, 2, pytest.approx(statistics.mean(means))), (20.0, 2, pytest.approx(statistics.mean(means) + 0.1))]
    assert first.deviation == pytest.approx(statistics.stdev(means)) and (first.low, first.high) == (pytest.approx(0.52), pytest.approx(0.62))
    assert [point.measures[0].mean for point in high.points] == [pytest.approx(0.97), pytest.approx(1.07)]
    # Without a repeat, the unweighed quantity is what `across` against the source iteration has always given.
    same = presentation.across(selection, "plain", "source iteration", field="mean")
    assert [[(point.at[0], point.measures[0].analyses, point.measures[0].mean, point.measures[0].deviation, point.measures[0].low,
              point.measures[0].high) for point in each.points] for each in through(selection, "plain").series] == [
        [(point.x, point.sessions, pytest.approx(point.mean), pytest.approx(point.deviation), pytest.approx(point.low), pytest.approx(point.high))
         for point in line.points] for line in same.lines]
    # There a training setting is named as the analysis's record has it; here by its own name.
    assert [line.name for line in same.lines] == [f"source {LR_SETTING}=0.1", f"source {LR_SETTING}=0.5"]


def test_an_analysis_run_again_is_shown_by_its_newest_repeat_whole_or_pooled_by_name(analysed):
    # Checkpoint 10 of (0.1, seed 1) analysed again, later: other values, and without `plain`.
    analysis(analysed, 8, lr=0.1, seed=1, checkpoint=10, declared=WEIGHED, session="session_20261202_120000",
             values=[{"acc": 2.0, "n": 4}, {"acc": 4.0, "n": 4}])
    selection = Selection(directories=(str(analysed),))
    note = "cpu/sweep/000 at 10: analysed 2 times; the newest is shown (eval/probe/008)"
    shown = presentation.analysis_values(selection, "acc")
    again = cell(shown, lr=0.1, seed=1, checkpoint=10)
    assert (again.session_id, again.repeats, again.value, again.samples) == ("eval/probe/008", 2, 3.0, 2)
    assert shown.notes == (note,) and len(shown.cells) == 8
    assert cell(shown, lr=0.1, seed=2, checkpoint=10).repeats == 1
    # What the newest repeat did not record is absent there: not taken from the older one.
    plain = presentation.analysis_values(selection, "plain")
    assert len(plain.cells) == 7 and plain.notes == (note, "plain is not written by: eval/probe/008")
    # By name, every repeat's samples are one analysis's.
    pooled = presentation.analysis_values(selection, "acc", repeats="pooled")
    both = cell(pooled, lr=0.1, seed=1, checkpoint=10)
    assert (both.repeats, both.samples, both.value) == (2, 5, pytest.approx((4 * 0.3 + 4 * 0.5 + 2 * 1.0 + 4 * 2.0 + 4 * 4.0) / 18))
    assert pooled.notes == ("cpu/sweep/000 at 10: analysed 2 times; their samples are pooled",)
    with pytest.raises(PresentationError, match="repeats are taken as one of newest, pooled; got 'oldest'"):
        presentation.analysis_values(selection, "acc", repeats="oldest")
    # A line counts the analysis once, as its newest repeat: and so does `across` against the source iteration now.
    chart = through(selection, "acc")
    assert chart.series[0].points[0].measures[0].analyses == 2 and note in chart.notes
    across = presentation.across(selection, "acc", "source iteration", field="mean")
    assert across.lines[0].points[0].sessions == 2 and note in across.notes


def test_analyses_that_differ_in_their_own_seed_are_separate_analyses_on_one_line(tmp_path):
    index = 0
    for own_seed in (0, 1):
        for lr, seed in SWEEP:
            analysis(tmp_path, index, lr=lr, seed=seed, checkpoint=10, own_seed=own_seed, values=[{"acc": own_seed + seed + lr}])
            index += 1
    selection = Selection(directories=(str(tmp_path),))
    shown = presentation.analysis_values(selection, "acc")
    assert len(shown.cells) == 8 and {each.repeats for each in shown.cells} == {1} and shown.notes == ()
    low, high = lines_of(through(selection, "acc"))
    # Four analyses per learning rate: the training's two seeds, each analysed with the analysis's two.
    assert (low[0], low[1][0][1:]) == (f"{LR_SETTING}=0.1", (4, pytest.approx(2.1)))
    assert high[1][0][1] == 4


def test_different_analyses_are_never_one_line(tmp_path):
    index = 0
    for depth in (1, 2):
        for lr, seed in SWEEP[:2]:
            analysis(tmp_path, index, lr=lr, seed=seed, checkpoint=10, depth=depth, values=[{"acc": depth * 10 + seed}])
            index += 1
    selection = Selection(directories=(str(tmp_path),))
    shallow, deep = through(selection, "acc").series
    assert (shallow.name, shallow.points[0].measures[0].analyses, shallow.points[0].measures[0].mean) == ("probe.depth=1", 2, 11.5)
    assert (deep.name, deep.settings, deep.points[0].measures[0].mean) == ("probe.depth=2", {"probe.depth": 2}, 21.5)
    assert {each.analysis for each in presentation.analysis_values(selection, "acc").cells} == {"probe.depth=1", "probe.depth=2"}


@pytest.fixture
def per_layer(tmp_path):
    """Two seeds of one learning rate analysed at checkpoints 10, 20 and 30: a norm per layer (a
    family), and an attention tensor [sample, head] whose batches differ in size."""
    index = 0
    for checkpoint in (10, 20, 30):
        for seed in (1, 2):
            base = checkpoint / 10 + seed                            # 2 .. 5
            analysis(tmp_path, index, lr=0.1, seed=seed, checkpoint=checkpoint,
                     declared={"norm": {"family": "layer"},
                               "attention": {"axes": ["sample", "head"], "sample_axis": "sample", "labels": {"head": ["cls", "sep"]}}},
                     values=[{"norm/fc1": base, "norm/fc2": 2 * base}, {"norm/fc1": base + 2, "norm/fc2": 2 * base}],
                     tensors={"attention": [np.array([[base, 0.0], [base, 2.0], [base, 4.0]]), np.array([[base + 5, 10.0]])]})
            index += 1
    return tmp_path


def test_a_family_is_one_quantity_with_its_keys_as_an_axis(per_layer):
    selection = Selection(directories=(str(per_layer),))
    shown = presentation.analysis_values(selection, "norm")
    assert (shown.axis, len(shown.cells)) == ("layer", 12)
    assert cell(shown, lr=0.1, seed=1, checkpoint=10, entry="fc1").value == 3.0          # (2 + 4) / 2
    assert cell(shown, lr=0.1, seed=1, checkpoint=10, entry="fc2").value == 4.0
    over = through(selection, "norm", "layer")
    layer = {each.name: each for each in over.coordinates}["layer"]
    assert (layer.of, layer.values, over.measures[0].field) == ("entries", ("fc1", "fc2"), "mean")
    (line,) = over.series
    assert {point.at: point.measures[0].analyses for point in line.points} == dict.fromkeys(
        [(place, entry) for place in (10.0, 20.0, 30.0) for entry in ("fc1", "fc2")], 2)
    # Each cell: the mean over the two seeds' analyses of each one's mean. fc1: 3 and 4, 4 and 5, 5 and 6.
    assert [[point.measures[0].mean for point in line.points if point.at[1] == entry] for entry in ("fc1", "fc2")] == [[3.5, 4.5, 5.5], [5.0, 7.0, 9.0]]
    assert over.ranges == ((3.5, 9.0),)
    assert presentation.AnalysisChart.from_json(json.loads(json.dumps(over.as_json()))) == over
    first, second = through(selection, "norm").series                                      # a line per layer
    assert (first.name, first.settings, [point.measures[0].mean for point in first.points]) == ("layer=fc1", {"layer": "fc1"}, [3.5, 4.5, 5.5])
    assert second.name == "layer=fc2"


def test_a_tensors_sample_axis_and_its_iterations_are_its_samples_together(per_layer):
    selection = Selection(directories=(str(per_layer),))
    shown = presentation.analysis_values(selection, "attention")
    assert shown.axis == "head"
    first = cell(shown, lr=0.1, seed=1, checkpoint=10, entry="cls")                       # base 2: three samples of 2, one of 7
    assert (first.samples, first.value, first.low, first.high) == (4, 3.25, 2.0, 7.0)
    assert first.deviation == pytest.approx(statistics.stdev([2.0, 2.0, 2.0, 7.0]))
    assert cell(shown, lr=0.1, seed=1, checkpoint=10, entry="sep").value == 4.0           # 0, 2, 4, 10: every sample once
    over = through(selection, "attention", "head", field="max")
    assert {each.name: each.values for each in over.coordinates}["head"] == ("cls", "sep")
    assert [[point.measures[0].mean for point in over.series[0].points if point.at[1] == head] for head in ("cls", "sep")] == [
        [7.5, 8.5, 9.5], [10.0, 10.0, 10.0]]


def test_a_summary_recorded_where_it_was_computed_says_what_its_samples_do(tmp_path):
    declared = {"axes": ["sample", "head"], "sample_axis": "sample", "labels": {"head": ["cls", "sep", "pad"]}}
    for index, (seed, checkpoint) in enumerate([(1, 10), (2, 10), (1, 20), (2, 20)]):
        rng = np.random.default_rng(100 * seed + checkpoint)
        recorded = [rng.integers(-64, 64, size=(size, 3)) / 8 for size in (5, 5, 2)]       # a smaller last batch
        recorded[1][0, 2] = np.nan
        analysis(tmp_path, index, lr=0.1, seed=seed, checkpoint=checkpoint, declared={"raw": declared, "reduced": declared},
                 values=[{"acc": 1.0}], tensors={"raw": recorded}, summaries={"reduced": recorded})
    selection = Selection(directories=(str(tmp_path),))
    for field in ("mean", "min", "max"):
        raw = presentation.analysis_values(selection, "raw", field=field)
        reduced = presentation.analysis_values(selection, "reduced", field=field)
        assert (reduced.axis, len(reduced.cells)) == ("head", 12) and raw.notes == reduced.notes == ()
        for a, b in zip(raw.cells, reduced.cells):
            assert (a.entry, a.checkpoint, a.samples, a.nonfinite, a.low, a.high) == (b.entry, b.checkpoint, b.samples, b.nonfinite, b.low, b.high)
            assert (a.value, a.mean, a.deviation) == (pytest.approx(b.value), pytest.approx(b.mean), pytest.approx(b.deviation))
    assert {cell.samples for cell in reduced.cells if cell.entry == "pad"} == {11}          # the NaN left out and counted
    flat = lambda shown: [point.measures[0].mean for point in shown.series[0].points]       # noqa: E731
    assert flat(through(selection, "reduced", "head")) == pytest.approx(flat(through(selection, "raw", "head")))
    lines = through(selection, "reduced").series
    assert [line.name for line in lines] == ["head=cls", "head=sep", "head=pad"] and lines[0].points[0].measures[0].analyses == 2


def test_analyses_that_record_no_scalar_at_all_are_presented_by_their_tensors(tmp_path):
    declared = {"scores": {"axes": ["sample", "head"], "sample_axis": "sample"}}
    for index, (seed, checkpoint) in enumerate([(1, 10), (2, 10), (1, 20), (2, 20)]):
        analysis(tmp_path, index, lr=0.1, seed=seed, checkpoint=checkpoint, declared=declared,
                 tensors={"scores": [np.full((3, 2), float(seed + checkpoint)), np.full((1, 2), float(seed + checkpoint) + 4)]})
    selection = Selection(directories=(str(tmp_path),))
    shown = presentation.analysis_values(selection, "scores")
    assert (shown.axis, len(shown.cells), shown.notes) == ("head", 8, ())
    assert cell(shown, lr=0.1, seed=1, checkpoint=10, entry="0").value == 12.0            # three samples of 11, one of 15
    assert [point.measures[0].analyses for point in through(selection, "scores").series[0].points] == [2, 2]
    assert [quantity.kind for quantity in presentation.quantities(selection)] == ["tensor"]


def test_how_far_a_quantity_moved_between_checkpoints(per_layer):
    selection = Selection(directories=(str(per_layer),))
    # norm of seed 1: (fc1, fc2) = (3, 4), (4, 6), (5, 8): each step sqrt(1 + 4); seed 2 the same.
    since = through(selection, "norm", change="previous")
    assert (since.measures[0].name, since.measures[0].field) == ("norm: change from the previous checkpoint", "mean")
    # One line (one learning rate): named by what it measures.
    assert lines_of(since) == [("norm: change from the previous checkpoint", [(20.0, 2, pytest.approx(math.sqrt(5))), (30.0, 2, pytest.approx(math.sqrt(5)))])]
    final = through(selection, "norm", change="final")
    assert final.measures[0].name == "norm: change from the final checkpoint"
    assert [point.measures[0].mean for point in final.series[0].points] == [pytest.approx(math.sqrt(20)), pytest.approx(math.sqrt(5)), 0.0]
    with pytest.raises(PresentationError, match="a change is measured from one of previous, final; got 'first'"):
        through(selection, "norm", change="first")


def test_a_value_without_its_weight_is_left_out_of_the_mean_and_said(tmp_path):
    analysis(tmp_path, 0, lr=0.1, seed=1, checkpoint=10, declared=WEIGHED,
             values=[{"acc": 1.0, "n": 4}, {"acc": 3.0, "n": 4}, {"acc": 100.0}, {"acc": 50.0, "n": 0}])
    analysis(tmp_path, 1, lr=0.1, seed=2, checkpoint=10, declared=WEIGHED, values=[{"acc": 1.0}])    # its weight never recorded
    shown = presentation.analysis_values(Selection(directories=(str(tmp_path),)), "acc")
    weighed, unweighed = shown.cells
    assert (weighed.samples, weighed.missing_weight, weighed.value, weighed.high) == (2, 2, 2.0, 100.0)
    assert (unweighed.samples, unweighed.missing_weight, unweighed.value, unweighed.low) == (0, 1, None, 1.0)
    assert shown.notes == ("3 values of acc have no weight where one is declared: left out of the means",)
    chart = through(Selection(directories=(str(tmp_path),)), "acc")
    assert chart.series[0].points[0].measures[0].analyses == 1 and "1 values of acc are not defined (mean): left out" in chart.notes


def test_what_cannot_be_placed_at_a_checkpoint_is_refused_with_why(analysed, tmp_path_factory):
    selection = Selection(directories=(str(analysed),))
    with pytest.raises(PresentationError, match="no analysis writes 'loss'; they write: acc, n, plain"):
        presentation.analysis_values(selection, "loss")
    with pytest.raises(PresentationError, match="name the quantity"):
        through(selection, "")
    with pytest.raises(PresentationError, match="the analyses have no coordinate 'layer'"):
        through(selection, "acc", "layer")                                                 # acc is one value per analysis
    with pytest.raises(ValueError, match="not an analysis values presentation"):
        presentation.AnalysisValues.from_json({"quantity": "acc"})
    with pytest.raises(ValueError, match="not an analysis chart"):
        presentation.AnalysisChart.from_json({"measures": []})
    # Sessions that analysed no checkpoint are placed at none.
    training = tmp_path_factory.mktemp("training")
    directory = training / "a" / "session_20261031_120000"
    directory.mkdir(parents=True)
    (directory / "config.yaml").write_text(yaml.safe_dump({"session_config": {"rng_seed": 1, "sessions_dir": str(training / "a"),
                                                                              "max_iterations": 2, "components_package": "p"}}))
    with events.EventWriter(events.FileStore(directory / SESSION_EVENTS_FILE)) as writer:
        writer.emit(SessionMetrics(iteration=1, values={"acc": 0.5}))
    with pytest.raises(PresentationError, match="no selected session analysed a checkpoint"):
        presentation.analysis_values(Selection(directories=(str(training),)), "acc")


def test_a_training_setting_the_analysis_has_under_the_same_name_is_said_to_be_the_trainings(tmp_path):
    index = 0
    for depth in (1, 2):
        for trained_depth in (3, 4):
            analysis(tmp_path, index, lr=0.1, seed=1, checkpoint=10, depth=depth, trained_depth=trained_depth, values=[{"acc": 1.0}])
            index += 1
    lines = through(Selection(directories=(str(tmp_path),)), "acc").series
    assert [line.settings for line in lines] == [
        {"probe.depth": 1, "training probe.depth": 3}, {"probe.depth": 1, "training probe.depth": 4},
        {"probe.depth": 2, "training probe.depth": 3}, {"probe.depth": 2, "training probe.depth": 4}]
    assert lines[0].name == "probe.depth=1, training probe.depth=3"


def test_a_declaration_that_cannot_be_read_declares_nothing_and_is_said(tmp_path):
    analysis(tmp_path, 0, lr=0.1, seed=1, checkpoint=10, declared={"acc": {"role": "time"}}, values=[{"acc": 1.0}, {"acc": 3.0}])
    shown = presentation.analysis_values(Selection(directories=(str(tmp_path),)), "acc", field="mean")
    assert (shown.role, shown.cells[0].value) == ("sample", 2.0)                         # read as declaring nothing
    (note,) = shown.notes
    assert note.startswith("eval/probe/000: events.jsonl: a session.quantities_declared event") and "role is one of" in note
    assert "its quantities are read as declaring nothing" in note


def test_analyses_that_do_not_agree_on_what_a_quantity_is_are_refused(tmp_path):
    analysis(tmp_path, 0, lr=0.1, seed=1, checkpoint=10, values=[{"acc": 1.0}])
    analysis(tmp_path, 1, lr=0.1, seed=2, checkpoint=10, declared={"acc": {"role": "progress"}}, values=[{"acc": 1.0}])
    with pytest.raises(PresentationError, match="the analyses do not agree on the role of acc: 'sample' in eval/probe/000; "
                                                "'progress' in eval/probe/001"):
        presentation.analysis_values(Selection(directories=(str(tmp_path),)), "acc")


def test_a_tensor_that_is_not_what_its_session_declares_is_refused_naming_it(tmp_path):
    analysis(tmp_path, 0, lr=0.1, seed=1, checkpoint=10, declared={"attention": {"axes": ["sample", "head"], "sample_axis": "sample"}},
             values=[{"acc": 0.5}], tensors={"attention": [np.zeros((2, 3)), np.zeros((4, 5))], "flat": [np.zeros(3)]})
    selection = Selection(directories=(str(tmp_path),))
    with pytest.raises(PresentationError, match=r"attention at iteration 2 has the shape \(5,\) and \(3,\) before: only a "
                                                "declared sample axis may differ in length"):
        presentation.analysis_values(selection, "attention")
    undeclared = presentation.analysis_values(selection, "flat")                         # no names: its axes by number
    assert (undeclared.axis, [each.entry for each in undeclared.cells]) == ("axis 0", ["0", "1", "2"])


def _picked_sweep(root, kept=lambda depth, lr, seed, checkpoint: True):
    """Every run of a sweep analysed at checkpoints 10, 20 and 30 with depth 1 and 2 (those `kept` of them):
    `acc`, `plain` and a norm per layer; each analysis written under the same place wherever it is."""
    index = 0
    for depth in (1, 2):
        for lr, seed in SWEEP:
            for checkpoint in (10, 20, 30):
                level = depth + lr + seed / 10 + checkpoint / 100
                if kept(depth, lr, seed, checkpoint):
                    analysis(root, index, lr=lr, seed=seed, checkpoint=checkpoint, depth=depth,
                             declared={"norm": {"family": "layer"}},
                             values=[{"acc": level, "plain": 2 * level, "norm/fc1": level, "norm/fc2": 3 * level}])
                index += 1


PRESENTED = {
    "values": lambda selection, **asked: presentation.analysis_values(selection, "acc", **asked),
    "through training": lambda selection, **asked: through(selection, "acc", **asked),
    "entries through training": lambda selection, **asked: through(selection, "norm", "layer", **asked),
    "change": lambda selection, **asked: through(selection, "norm", change="previous", **asked),
    "over settings": lambda selection, **asked: presentation.analysis_chart(
        selection, [ChartMeasure("acc")], [LR_SETTING, "probe.depth"], held={PLACE: 20}, **asked),
    "against": lambda selection, **asked: presentation.analysis_chart(
        selection, [ChartMeasure("acc"), ChartMeasure("norm", entry="fc2"), ChartMeasure("plain")], **asked),
    "over one setting": lambda selection, **asked: presentation.analysis_chart(
        selection, [ChartMeasure("acc")], [LR_SETTING], held={PLACE: 20}, **asked),
    "histogram": lambda selection, **asked: presentation.analysis_chart(selection, [ChartMeasure("norm", entry="fc1")], bins=5, **asked),
}


@pytest.mark.parametrize("presented", PRESENTED.values(), ids=PRESENTED.keys())
def test_named_checkpoints_are_presented_as_a_selection_of_their_analyses_alone(tmp_path, presented):
    every, alone = tmp_path / "every", tmp_path / "alone"
    # Depth 1 at checkpoints 20 and 30 of each run; depth 2 of lr=0.5 at 10 and 20.
    kept = lambda depth, lr, seed, checkpoint: checkpoint in ((20, 30) if depth == 1 else (10, 20) if lr == 0.5 else ())
    _picked_sweep(every)
    _picked_sweep(alone, kept)
    selection = Selection(directories=(str(every),))
    # Named as a client is shown them (and gives them back, through JSON).
    runs = json.loads(json.dumps([dataclasses.asdict(run) for run in presentation.analysis_quantities(selection).runs]))
    named = [presentation.AnalysedCheckpoint(run["launch"], run["experiment"], checkpoint, made["settings"])
             for run in runs for made in run["analysed_with"] for checkpoint in made["checkpoints"]
             if kept(made["settings"]["probe.depth"], run["settings"][LR_SETTING], run["settings"]["session_config.rng_seed"], checkpoint)]
    assert len(named) == 4 * 2 + 2 * 2
    assert presented(selection, checkpoints=named) == presented(Selection(directories=(str(alone),)))
    assert presented(selection, checkpoints=named) != presented(selection)          # narrowed, not all
    assert presented(selection, checkpoints=None) == presented(selection)          # None: every one


def test_checkpoints_named_that_no_analysis_selected_analysed_are_refused(analysed):
    selection = Selection(directories=(str(analysed),))
    (run, *_) = presentation.analysis_quantities(selection).runs
    (made,) = run.analysed_with
    with pytest.raises(PresentationError, match="no analysed checkpoint was named"):
        presentation.analysis_values(selection, "acc", checkpoints=())
    for unknown in (presentation.AnalysedCheckpoint(run.launch, run.experiment, 15, made.settings),
                    presentation.AnalysedCheckpoint(run.launch, run.experiment, 10, {**made.settings, "probe.depth": 9}),
                    presentation.AnalysedCheckpoint(run.launch, "cpu/sweep/999", 10, made.settings),
                    presentation.AnalysedCheckpoint("train-other", run.experiment, 10, made.settings)):
        with pytest.raises(PresentationError, match="none of the 1 analysed checkpoints named is among the analyses selected"):
            through(selection, "acc", checkpoints=[unknown])
    shown = presentation.analysis_values(selection, "acc", checkpoints=[presentation.AnalysedCheckpoint(
        run.launch, run.experiment, 10, dict(reversed(list(made.settings.items()))))])        # in any order
    assert {(cell.experiment, cell.checkpoint) for cell in shown.cells} == {(run.experiment, 10)}


@pytest.mark.parametrize("given, said", [
    ({"launch": ""}, "an analysed checkpoint's launch is named; got ''"),
    ({"experiment": None}, "an analysed checkpoint's experiment is named; got None"),
    ({"iteration": -1}, "an analysed checkpoint's iteration is an integer of at least 0; got -1"),
    ({"iteration": True}, "an analysed checkpoint's iteration is an integer of at least 0; got True"),
    ({"iteration": 1.5}, "an analysed checkpoint's iteration is an integer of at least 0; got 1.5"),
    ({"settings": [("a", 1)]}, "an analysed checkpoint's settings are values by name"),
    ({"settings": {1: 2}}, "an analysed checkpoint's settings are values by name"),
])
def test_an_analysed_checkpoint_that_names_nothing_is_refused(given, said):
    with pytest.raises(PresentationError, match=re.escape(said)):
        presentation.AnalysedCheckpoint(**{"launch": "train-1", "experiment": "cpu/000", "iteration": 10, **given})


def test_one_value_over_one_setting_averaged_over_another_is_each_of_its_values_mean_over_the_others(tmp_path):
    _picked_sweep(tmp_path)
    selection = Selection(directories=(str(tmp_path),))
    one = presentation.analysis_chart(selection, [ChartMeasure("acc")], [LR_SETTING], held={PLACE: 20}, averaged=["probe.depth"])
    two = presentation.analysis_chart(selection, [ChartMeasure("acc")], [LR_SETTING, "probe.depth"], held={PLACE: 20})
    (line,) = one.series
    assert [point.at for point in line.points] == [(0.1,), (0.5,)]
    # Each the mean over depth and seed: of a row of the grid over both.
    over_both = {point.at: point.measures[0].mean for point in two.series[0].points}
    assert [point.measures[0].mean for point in line.points] == [
        pytest.approx(statistics.fmean([over_both[(lr, 1)], over_both[(lr, 2)]])) for lr in (0.1, 0.5)]
    assert [point.measures[0].analyses for point in line.points] == [4, 4]
    assert {each.name: each.treatment for each in one.coordinates}["probe.depth"] == "averaged"


def test_one_value_of_the_analyses_is_counted_in_bins_each_analysis_once(tmp_path):
    _picked_sweep(tmp_path)
    selection = Selection(directories=(str(tmp_path),))
    values = [cell.value for cell in presentation.analysis_values(selection, "acc").cells]
    every = [LR_SETTING, "probe.depth"]
    counted = presentation.analysis_chart(selection, [ChartMeasure("acc")], averaged=every, bins=4)
    (series,) = counted.series
    histogram = series.histogram
    assert (len(histogram.counts), sum(histogram.counts), histogram.nonfinite) == (4, 24, 0)
    assert (histogram.edges[0], histogram.edges[-1]) == (pytest.approx(min(values)), pytest.approx(max(values)))
    assert {each.name: each.treatment for each in counted.coordinates} == {PLACE: "pooled", LR_SETTING: "pooled", "probe.depth": "pooled"}
    layer = presentation.analysis_chart(selection, [ChartMeasure("norm", entry="fc2")], averaged=every, bins=3)
    assert (sum(layer.series[0].histogram.counts), layer.series[0].histogram.edges[-1]) == (24, pytest.approx(3 * max(values)))
    assert presentation.AnalysisChart.from_json(json.loads(json.dumps(counted.as_json()))) == counted
    # A histogram per series: each depth its own.
    assert [sum(each.histogram.counts) for each in presentation.analysis_chart(selection, [ChartMeasure("acc")], averaged=[LR_SETTING], bins=4).series] == [12, 12]
    for bins in (0, 201, True, 2.5):
        with pytest.raises(PresentationError, match="a histogram has from 1 to 200 bins"):
            presentation.analysis_chart(selection, [ChartMeasure("acc")], bins=bins)
