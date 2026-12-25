"""Sides compared (`comparison.sides`): what is picked is set apart into sides that share no run, and each side
reads against the baseline by what meets what: a configuration against one, a run among the rest of what it is
part of, sets pair by pair or by the best of each; files compare by what they say whether anything ran them."""

from __future__ import annotations

import pytest
import yaml

from naavik.comparison import ComparisonError
from naavik.comparison.outcome import BETTER, PICKED_BEST, UNKNOWN, Outcome
from naavik.comparison.picks import HOLDS, OVERLAP, SIDE_BY_SIDE, STAGE, UNDER
from naavik.comparison.sides import (
    ANALYSES, ANALYSIS, BEST_OF_EACH, BETWEEN, INSIDE, MATCHED, NO_RUNS, NOT_ALTERNATIVES, PAIR, POINT, SET, THE_SAME,
    TRAINING, UNREAD, WITHIN, Side, compare_sides)
from tests.comparison.launches import launched, launched_analysing, recipe, session
from tests.comparison.test_experiments import LR, SEED, fetch

ACC = Outcome("val/acc", reading="last")
#: The learning rates swept (the first is the session file's own), two seeds of each: experiments 000 and 001
#: ran the first rate, 002 and 003 the second, 004 and 005 the third.
RATES = [0.001, 0.0001, 0.01]


def sweep(rates=RATES, **more) -> dict:
    return recipe("sweep", **{"overrides": [], "vary": [{**LR, "values": list(rates)}, {**SEED, "values": [1, 2]}],
                              **more})


def name(index: int) -> str:
    return f"probes/sweep/{index:03d}"


def wrote(fetched, launch, values, *, at: int = 20) -> None:
    """Each experiment of `launch` (in order) ended at `values`' accuracy."""
    fetch(fetched, launch, {name(index): {"val/acc": [(0, 0.5), (at, value)]} for index, value in enumerate(values)})


def rate(launch, index: int) -> tuple[str, ...]:
    """The experiments of `launch` that ran the rate `index` of those swept."""
    return (launch.experiment(name(2 * index)), launch.experiment(name(2 * index + 1)))


def compare(launch, fetched, *sides: Side, **asked):
    return compare_sides(sides, root=launch.root, fetched=str(fetched), receipts_dir=launch.receipts, defaults=None,
                         outcome=ACC, **asked)


def setting(found, path: str) -> int:
    """The setting at `path` among those that differ (the index every `facts` of the answer speaks in)."""
    (index,) = [index for index, fact in enumerate(found.facts) if ".".join(fact.path) == path]
    return index


def values_of(found, path: str) -> list[list]:
    """Each side's values of the setting at `path`."""
    (difference,) = [each for each in found.differences if each.fact == setting(found, path)]
    return [[value.value for value in side] for side in difference.values]


@pytest.fixture
def swept(tmp_path):
    """One launch of three learning rates, two seeds each: the higher the rate swept later, the better."""
    launch = launched(tmp_path, sweep())
    fetched = tmp_path / "fetched"
    wrote(fetched, launch, [0.60, 0.62, 0.70, 0.72, 0.80, 0.82])
    return launch, fetched


# -- a configuration against a configuration --------------------------------------------------


def test_two_configurations_are_judged_by_the_verdict_rule_and_say_the_one_thing_between_them(swept):
    launch, fetched = swept

    found = compare(launch, fetched, Side("low", rate(launch, 0)), Side("high", rate(launch, 2)))

    low, high = found.sides
    assert (low.shape, high.shape, low.runs) == (POINT, POINT, TRAINING)
    assert found.against[0] is None
    against = found.against[1]
    assert (against.reading, against.verdict.verdict) == (PAIR, BETTER)
    assert against.verdict.better == high.cells[0] and against.verdict.difference == pytest.approx(0.20)
    # Side by side under the launch both are of; the learning rate alone is between them.
    assert (against.related.kind, against.related.shared[0]) == (SIDE_BY_SIDE, f"launch:{launch.launch}")
    assert (against.apart, against.mixed) == ((setting(found, "optimizer.kwargs.lr"),), ())
    assert values_of(found, "optimizer.kwargs.lr") == [[0.001], [0.01]]
    assert [found.scores[cell].mean for cell in (low.cells[0], high.cells[0])] == pytest.approx([0.61, 0.81])


def test_the_side_the_others_are_read_against_is_chosen(swept):
    launch, fetched = swept
    sides = [Side(str(index), rate(launch, index)) for index in range(3)]

    found = compare(launch, fetched, *sides, baseline=1)

    assert found.baseline == 1 and found.against[1] is None
    assert [against.verdict.better for against in (found.against[0], found.against[2])] == [
        found.sides[1].cells[0], found.sides[2].cells[0]]
    assert [against.verdict.difference for against in (found.against[0], found.against[2])] == pytest.approx([-0.10, 0.10])


def test_no_verdict_reads_further_than_the_step_asked(tmp_path):
    launch = launched(tmp_path, sweep(RATES[:2]))
    fetched = tmp_path / "fetched"
    # The first rate leads at step 10 and is behind at 20.
    for index, (early, late) in enumerate([(0.70, 0.60), (0.72, 0.62), (0.55, 0.80), (0.57, 0.82)]):
        fetch(fetched, launch, {name(index): {"val/acc": [(0, 0.5), (10, early), (20, late)]}})
    sides = Side("first", rate(launch, 0)), Side("second", rate(launch, 1))

    whole = compare(launch, fetched, *sides)
    early = compare(launch, fetched, *sides, upto=10)

    assert whole.against[1].verdict.better == whole.sides[1].cells[0]
    assert (early.upto, early.against[1].verdict.step, early.against[1].verdict.better) == (10, 10, early.sides[0].cells[0])


# -- a run among what it is part of -----------------------------------------------------------


def test_a_run_named_beside_the_launch_it_is_of_reads_against_the_rest_of_it(swept):
    launch, fetched = swept

    found = compare(launch, fetched, Side("launch", (f"launch:{launch.launch}",)), Side("middle", rate(launch, 1)))

    whole, part = found.sides
    # The runs both name count on the side that names them most closely.
    assert (part.experiments, part.elsewhere) == (rate(launch, 1), ())
    assert (whole.experiments, whole.elsewhere) == (rate(launch, 0) + rate(launch, 2), rate(launch, 1))
    against = found.against[1]
    assert (against.related.kind, against.reading) == (UNDER, WITHIN)
    sits = against.within
    assert (sits.part, sits.rest) == (part.cells[0], whole.cells)
    # Ahead of one of the two others, clearly; clearly behind the other: second of the three.
    assert (sits.of, sits.ahead, sits.clear, sits.behind, sits.place) == (2, 1, 1, 1, 2)
    assert {near.cell: near.facts for near in sits.nearest} == dict.fromkeys(
        whole.cells, (setting(found, "optimizer.kwargs.lr"),))
    assert sits.changed is None


def test_the_whole_named_second_reads_the_same_run_where_it_sits(swept):
    launch, fetched = swept

    found = compare(launch, fetched, Side("best", rate(launch, 2)), Side("launch", (f"launch:{launch.launch}",)))

    against = found.against[1]
    assert (against.related.kind, against.reading) == (HOLDS, WITHIN)
    assert (against.within.part, against.within.place, against.within.clear) == (found.sides[0].cells[0], 1, 2)


def test_a_run_against_the_session_file_it_ran_says_what_it_changed_from_the_file(swept):
    launch, fetched = swept

    found = compare(launch, fetched, Side("file", ("file:configs/train.yaml",)), Side("run", rate(launch, 1)))

    file, run = found.sides
    assert file.files != (None,) and len(file.experiments) == 4
    against = found.against[1]
    assert (against.related.kind, against.reading) == (UNDER, WITHIN)
    # The file says the first rate; the run was swept to the second.
    assert against.within.changed == (setting(found, "optimizer.kwargs.lr"),)
    assert values_of(found, "optimizer.kwargs.lr") == [[0.001, 0.01], [0.0001]]


# -- sets ------------------------------------------------------------------------------------


@pytest.fixture
def again(swept, tmp_path):
    """The same mission file launched a second time, the first rate doing better than it did, the others worse."""
    launch, fetched = swept
    second = launched(tmp_path, sweep(), root=launch.root, files={"notes.txt": "again"})
    wrote(fetched, second, [0.90, 0.92, 0.50, 0.52, 0.80, 0.82])
    return launch, second, fetched


def test_the_same_configurations_run_by_two_launches_are_read_pair_by_pair(again):
    first, second, fetched = again

    found = compare(first, fetched, Side("first", (f"launch:{first.launch}",)), Side("second", (f"launch:{second.launch}",)))

    assert [(side.shape, len(side.cells)) for side in found.sides] == [(SET, 3), (SET, 3)]
    against = found.against[1]
    assert (against.related.kind, against.related.shared[0], against.reading) == (SIDE_BY_SIDE, "file:batch.yaml", MATCHED)
    pairs = against.matched
    # Nothing differs within a pair: each is one configuration, run by both.
    assert (pairs.facts, len(pairs.pairs), pairs.unmatched) == ((), 3, ((), ()))
    assert all(found.cells[a].node == found.cells[b].node for a, b in pairs.pairs)
    assert (pairs.of, pairs.ahead, pairs.clear, pairs.behind) == (3, 1, 1, 1)
    assert pairs.gain == pytest.approx(0.0)
    assert [verdict.difference for verdict in pairs.verdicts] == pytest.approx([0.30, -0.20, 0.0])
    # The rate varies inside each side: no one thing sets the sides apart.
    assert (against.apart, against.mixed) == ((), (setting(found, "optimizer.kwargs.lr"),))
    assert [each.kind for each in found.differences] == [INSIDE]
    assert [(side.low, side.high) for side in found.sides] == [pytest.approx((0.61, 0.81)), pytest.approx((0.51, 0.91))]


def test_sets_that_differ_in_one_thing_alone_are_paired_on_it(swept, tmp_path):
    launch, fetched = swept
    longer = launched(tmp_path, sweep(overrides=[{"path": "session_config.max_iterations", "value": 30}]),
                      root=launch.root, files={"notes.txt": "longer"})
    wrote(fetched, longer, [0.65, 0.67, 0.75, 0.77, 0.85, 0.87])

    found = compare(launch, fetched, Side("short", (f"launch:{launch.launch}",)), Side("long", (f"launch:{longer.launch}",)))

    against = found.against[1]
    length = setting(found, "session_config.max_iterations")
    assert (against.reading, against.matched.facts, len(against.matched.pairs)) == (MATCHED, (length,), 3)
    assert (against.matched.ahead, against.matched.clear, against.matched.behind) == (3, 3, 0)
    assert against.matched.gain == pytest.approx(0.05)
    # Every run of a side has one length; the two differ in it.
    assert (against.apart, against.mixed) == ((length,), (setting(found, "optimizer.kwargs.lr"),))
    assert {each.fact: each.kind for each in found.differences} == {
        length: BETWEEN, setting(found, "optimizer.kwargs.lr"): INSIDE}


def test_sets_that_do_not_pair_are_read_by_the_best_of_each_which_says_it_was_picked(swept, tmp_path):
    launch, fetched = swept
    other = launched(tmp_path, recipe("sweep", overrides=[{"path": "session_config.max_iterations", "value": 30}],
                                      vary=[{**LR, "values": [0.5]}, {**SEED, "values": [1, 2]}]),
                     root=launch.root, files={"notes.txt": "other"})
    fetch(fetched, other, {name(0): {"val/acc": [(0, 0.5), (20, 0.90)]}, name(1): {"val/acc": [(0, 0.5), (20, 0.92)]}})

    found = compare(launch, fetched, Side("sweep", (f"launch:{launch.launch}",)), Side("one", (f"launch:{other.launch}",)))

    sweep_side, one = found.sides
    against = found.against[1]
    assert (against.reading, against.matched) == (BEST_OF_EACH, None)
    assert sweep_side.best == sweep_side.cells[2] and one.best == one.cells[0]
    assert (against.verdict.verdict, against.verdict.better) == (BETTER, one.cells[0])
    assert against.verdict.difference == pytest.approx(0.10)
    assert PICKED_BEST in against.verdict.cautions


def test_runs_that_overlapping_sides_both_name_count_on_neither(swept):
    launch, fetched = swept

    found = compare(launch, fetched, Side("lower", rate(launch, 0) + rate(launch, 1)),
                    Side("upper", rate(launch, 1) + rate(launch, 2)))

    lower, upper = found.sides
    assert found.shared == rate(launch, 1)
    assert (lower.experiments, lower.elsewhere) == (rate(launch, 0), rate(launch, 1))
    assert (upper.experiments, upper.elsewhere) == (rate(launch, 2), rate(launch, 1))
    against = found.against[1]
    assert (against.related.kind, against.related.common, against.reading) == (OVERLAP, rate(launch, 1), PAIR)
    assert against.verdict.better == upper.cells[0]


# -- files -----------------------------------------------------------------------------------


def changed(*, lr=None, max_iterations=None) -> str:
    config = session()
    (entry,) = config["sessions"]
    if lr is not None:
        entry["resources"]["optimizer"]["optimizer"]["kwargs"]["lr"] = lr
    if max_iterations is not None:
        entry["session_config"]["max_iterations"] = max_iterations
    return yaml.safe_dump(config)


def test_session_files_nobody_ran_compare_by_what_they_say(tmp_path):
    launch = launched(tmp_path, sweep(), files={"configs/quick.yaml": changed(max_iterations=7),
                                                "configs/hot.yaml": changed(lr=0.5, max_iterations=7)})

    found = compare(launch, tmp_path / "fetched", Side("quick", ("file:configs/quick.yaml",)),
                    Side("hot", ("file:configs/hot.yaml",)))

    quick, hot = found.sides
    assert [(side.shape, side.experiments) for side in found.sides] == [(NO_RUNS, ()), (NO_RUNS, ())]
    assert None not in quick.files + hot.files and quick.files != hot.files
    against = found.against[1]
    # Both include the same data file: side by side under it.
    assert (against.related.kind, against.related.shared) == (SIDE_BY_SIDE, ("file:configs/data.yaml",))
    assert (against.reading, against.verdict) == (UNREAD, None)
    assert "nothing was run from hot" in against.reason
    assert against.apart == (setting(found, "optimizer.kwargs.lr"),)
    assert values_of(found, "optimizer.kwargs.lr") == [[0.001], [0.5]]
    assert {each.kind for each in found.differences} == {BETWEEN}


def test_a_session_file_is_compared_as_it_says_now(tmp_path):
    launch = launched(tmp_path, sweep(), files={"configs/quick.yaml": changed(max_iterations=7)})
    sides = Side("ran", ("file:configs/train.yaml",)), Side("quick", ("file:configs/quick.yaml",))
    before = compare(launch, tmp_path / "fetched", *sides)

    (launch.root / "configs" / "quick.yaml").write_text(changed(max_iterations=3))
    after = compare(launch, tmp_path / "fetched", *sides)

    assert values_of(before, "session_config.max_iterations") == [[10], [7]]
    assert values_of(after, "session_config.max_iterations") == [[10], [3]]


def test_a_file_that_ran_against_one_that_did_not_says_which_has_nothing_to_read(swept, tmp_path):
    launch, fetched = swept
    (launch.root / "configs" / "quick.yaml").write_text(changed(max_iterations=7))

    found = compare(launch, fetched, Side("ran", ("file:configs/train.yaml",)), Side("quick", ("file:configs/quick.yaml",)))

    ran, quick = found.sides
    assert (ran.shape, len(ran.experiments), quick.shape) == (SET, 6, NO_RUNS)
    against = found.against[1]
    assert (against.reading, against.reason) == (UNREAD, "nothing was run from quick")
    # What the file that ran says, and what was swept from it, against what the other says.
    assert values_of(found, "session_config.max_iterations") == [[10], [7]]
    assert against.apart == (setting(found, "session_config.max_iterations"),)


# -- what is not a pair of alternatives -------------------------------------------------------


def test_an_analysis_is_no_alternative_to_the_training_it_analyses(swept, tmp_path):
    launch, fetched = swept
    probes = launched_analysing(tmp_path, launch, {name(0): 20, name(2): 20})

    found = compare(launch, fetched, Side("trained", (f"launch:{launch.launch}",)), Side("probes", (f"launch:{probes.launch}",)))

    assert [side.runs for side in found.sides] == [TRAINING, ANALYSIS]
    against = found.against[1]
    assert (against.related.kind, against.reading, against.verdict) == (STAGE, NOT_ALTERNATIVES, None)
    assert [(stage.relation, stage.forward) for stage in against.related.stages] == [("analyses", True)]
    assert "score the training's runs by what the analysis recorded" in against.reason
    # Analyses among themselves are not read as sides either: their mission's overview compares them.
    (one, other) = found.sides[1].experiments
    among = compare(launch, fetched, Side("a", (one,)), Side("b", (other,)))
    assert (among.against[1].reading, among.against[1].verdict) == (ANALYSES, None)


def test_the_same_runs_named_twice_are_said_to_be_the_same(swept):
    launch, fetched = swept

    found = compare(launch, fetched, Side("launch", (f"launch:{launch.launch}",)), Side("file", ("file:batch.yaml",)))

    assert (found.against[1].reading, found.against[1].verdict) == ("same_runs", None)
    assert set(found.shared) == set(found.sides[0].elsewhere) and len(found.shared) == 6


def test_runs_that_are_not_here_have_no_verdict_and_their_launch_is_named(swept, tmp_path):
    launch, fetched = swept
    away = launched(tmp_path, sweep(RATES[:1]), root=launch.root, files={"notes.txt": "away"})

    found = compare(launch, fetched, Side("here", rate(launch, 0)), Side("away", (f"launch:{away.launch}",)))

    assert [side.not_here for side in found.sides] == [(), (away.launch,)]
    assert (found.against[1].reading, found.against[1].verdict.verdict) == (PAIR, UNKNOWN)
    assert found.sides[1].best is None


@pytest.mark.parametrize("sides, asked, said", [
    ((), {}, "name a side"),
    ((Side("a", ("file:configs/train.yaml",)),), {"baseline": 1}, "baseline"),
    ((Side("a", ("file:configs/none.yaml",)),), {}, "names no config file"),
    ((Side("a", ("nothing at all",)),), {}, "names no experiment, launch or tag, nor a config file"),
])
def test_what_cannot_be_compared_is_refused_with_the_reason(swept, sides, asked, said):
    launch, fetched = swept

    with pytest.raises(ComparisonError, match=said):
        compare(launch, fetched, *sides, **asked)


def test_one_side_alone_is_placed_and_scored_with_nothing_to_read_against(swept):
    launch, fetched = swept

    found = compare(launch, fetched, Side("all", ("file:batch.yaml",)))

    (side,) = found.sides
    assert (side.shape, len(side.cells), found.against) == (SET, 3, (None,))
    assert side.best == side.cells[2] and [each.kind for each in found.differences] == [INSIDE]
    assert THE_SAME not in {each.kind for each in found.differences}
