"""Configurations scored by an outcome (`naavik.comparison.outcome`): a verdict past the noise of the seeds of
all the configurations compared, what else may explain it, the best's rivals, and what each setting does."""

from __future__ import annotations

import math
import random
import statistics

import pytest

from naavik import comparison
from naavik.comparison.outcome import (
    ABOUT, BETTER, CODE, DATA_PER_STEP, FAILED, FINISHED, ONE_RUN, RUNS_LEFT_OUT, SPREAD_BORROWED, Cell, Outcome, Run,
    SeedSpread, cells_read, pair_verdict, scored)
from naavik.comparison.overview import configuration_graph
from naavik.launcher.actions.receipts import load_receipt
from naavik.launcher.services.receipt import recorded_experiments
from naavik.reporting.events import Point
from tests.comparison.launches import launched, recipe, session

LR = {"component": "optimizer", "path": "optimizer.kwargs.lr"}
SEED = {"path": "session_config.rng_seed"}
ACC = Outcome("acc", reading="last")


def graph_of(*launches):
    every = [launch.experiment(name) for launch in launches
             for name in recorded_experiments(load_receipt(launch.launch, launch.receipts)[1])]
    return configuration_graph(comparison.effective_configs(every, receipts_dir=launches[0].receipts), defaults=None)


def swept(tmp_path, rates, seeds, **more):
    """A launch of a sweep of learning `rates` (the first: the session file's own) by `seeds`, its graph, and
    each rate's configuration."""
    launch = launched(tmp_path, recipe("sweep", overrides=[], vary=[{**LR, "values": list(rates)},
                                                                    {**SEED, "values": list(seeds)}]), **more)
    graph = graph_of(launch)
    nodes = [graph.node_of(launch.experiment(f"probes/sweep/{index * len(seeds):03d}")) for index in range(len(rates))]
    return launch, graph, nodes


def runs_of(graph, values, *, states=None):
    """Runs ending at `values`: each configuration's (by node), one per experiment in order."""
    runs = {}
    for node, ends in values.items():
        for experiment, end in zip(graph.nodes[node].experiments, ends):
            points = end if isinstance(end, tuple) else (Point(0, end, 0.0),)
            runs[experiment] = Run(experiment, (states or {}).get(experiment, FINISHED), points)
    return runs


def link_of(graph, a, b):
    return next(index for index, link in enumerate(graph.links) if {link.a, link.b} == {a, b})


@pytest.mark.parametrize("seeds", [2, 3])
def test_equal_configurations_are_rarely_called_better(tmp_path, seeds):
    _, graph, nodes = swept(tmp_path, [0.001, 0.002, 0.003, 0.004, 0.005, 0.006], range(1, seeds + 1))
    drawn = random.Random(7)
    called = total = 0
    for _ in range(150):
        found = scored(graph, runs_of(graph, {node: [drawn.gauss(0.7, 0.05) for _ in range(seeds)] for node in nodes}),
                       ACC)
        called += sum(verdict.verdict == BETTER for verdict in found.links)
        total += len(found.links)

    # About one in twenty by chance (twice a pair's own noise called 18% of them better at two seeds, 12% at three).
    assert total >= 1500 and called / total < 0.08


def test_a_real_difference_is_called_better_and_a_small_one_about_the_same(tmp_path):
    _, graph, (start, fast, slow) = swept(tmp_path, [0.001, 0.003, 0.0003], [1, 2])

    found = scored(graph, runs_of(graph, {start: [0.50, 0.52], fast: [0.70, 0.72], slow: [0.51, 0.53]}), ACC)

    clear, close = found.links[link_of(graph, start, fast)], found.links[link_of(graph, start, slow)]
    assert clear.verdict == BETTER and clear.better == fast and abs(clear.difference) > clear.margin > clear.noise > 0
    assert close.verdict == ABOUT and close.better is None and abs(close.difference) < close.margin
    assert found.spread == SeedSpread(pytest.approx(statistics.stdev([0.50, 0.52])), 3)


def test_a_verdict_is_the_same_asked_alone_as_a_link_and_the_other_way_round(tmp_path):
    _, graph, (start, fast, slow) = swept(tmp_path, [0.001, 0.003, 0.0003], [1, 2])
    runs = runs_of(graph, {start: [0.50, 0.56], fast: [0.70, 0.72], slow: [0.40]})

    found = scored(graph, runs, ACC)

    for index, link in enumerate(graph.links):
        forth, back = pair_verdict(graph, runs, ACC, link.a, link.b), pair_verdict(graph, runs, ACC, link.b, link.a)
        assert forth == found.links[index]
        assert (back.verdict, back.better, back.step, back.cautions) == (forth.verdict, forth.better, forth.step,
                                                                         forth.cautions)
        assert back.difference == pytest.approx(-forth.difference)
        assert (back.noise, back.margin) == (pytest.approx(forth.noise), pytest.approx(forth.margin))


def test_one_run_a_side_is_judged_by_what_the_other_configurations_seeds_show(tmp_path):
    _, graph, (start, fast, slow) = swept(tmp_path, [0.001, 0.003, 0.0003], [1, 2])

    found = scored(graph, runs_of(graph, {start: [0.50, 0.52], fast: [0.90], slow: [0.51]}), ACC)

    far, near = found.links[link_of(graph, fast, slow)], found.links[link_of(graph, start, slow)]
    assert far.verdict == BETTER and far.better == fast and SPREAD_BORROWED in far.cautions
    assert near.verdict == ABOUT and SPREAD_BORROWED in near.cautions
    # The spread is known from one pair of runs alone: the margin is wide.
    assert far.noise == pytest.approx(statistics.stdev([0.50, 0.52]) * math.sqrt(2))
    assert far.margin == pytest.approx(12.706 * far.noise, rel=1e-3)

    # No configuration run twice: nothing is known of the noise, only whose mean is ahead.
    single = scored(graph, runs_of(graph, {start: [0.50], fast: [0.70], slow: [0.51]}), ACC)
    verdict = single.links[link_of(graph, start, fast)]
    assert verdict.verdict == ONE_RUN and verdict.better == fast and verdict.noise is None and verdict.margin is None
    assert single.spread is None and SPREAD_BORROWED not in verdict.cautions


def test_a_side_whose_own_runs_lie_wider_apart_counts_by_its_own_spread(tmp_path):
    _, graph, nodes = swept(tmp_path, [0.001, 0.002, 0.003, 0.004, 0.005, 0.006], [1, 2])
    start, wide, *tight = nodes
    values = {start: [0.50, 0.51], wide: [0.40, 0.90], **{node: [0.50, 0.51] for node in tight}}

    found = scored(graph, runs_of(graph, values), ACC)

    verdict = found.links[link_of(graph, start, wide)]
    pooled, own = found.spread.std ** 2, statistics.variance([0.40, 0.90])
    assert own > pooled
    assert verdict.noise == pytest.approx(math.sqrt(pooled / 2 + own / 2))
    assert verdict.verdict == ABOUT and SPREAD_BORROWED not in verdict.cautions


def test_runs_of_unequal_length_are_compared_with_the_spread_at_the_step_both_reached(tmp_path):
    _, graph, (start, fast, slow) = swept(tmp_path, [0.001, 0.003, 0.0003], [1, 2])

    def curve(*values):
        return tuple(Point(step, value, 0.0) for step, value in enumerate(values))

    # The seeds lie far apart early and close at the end; the short runs end early.
    found = scored(graph, runs_of(graph, {start: [curve(0.1, 0.60), curve(0.5, 0.61)],
                                          slow: [curve(0.2, 0.60), curve(0.6, 0.61)],
                                          fast: [curve(0.45), curve(0.47)]}), ACC)

    early, late = found.links[link_of(graph, start, fast)], found.links[link_of(graph, start, slow)]
    assert early.step == 0 and late.step is None
    assert early.noise > 10 * late.noise and early.verdict == ABOUT


def test_a_verdict_says_when_the_code_differs(tmp_path):
    first = launched(tmp_path, recipe("sweep", overrides=[], vary=[{**LR, "values": [0.001, 0.003]},
                                                                   {**SEED, "values": [1, 2]}]))
    later = launched(tmp_path, recipe("sweep", overrides=[], vary=[{**LR, "values": [0.0003]}, {**SEED, "values": [1, 2]}]),
                     root=first.root, receipts=first.receipts, files={"notes.txt": "later"})
    graph = graph_of(first, later)
    start, fast, slow = (graph.node_of(launch.experiment(name)) for launch, name in (
        (first, "probes/sweep/000"), (first, "probes/sweep/002"), (later, "probes/sweep/000")))
    assert len(graph.commits_of(start)) == 1 and graph.commits_of(start) == graph.commits_of(fast) != graph.commits_of(slow)
    runs = runs_of(graph, {start: [0.50, 0.52], fast: [0.70, 0.72], slow: [0.60, 0.62]})

    found = scored(graph, runs, ACC)

    assert CODE in found.links[link_of(graph, start, slow)].cautions
    assert CODE not in found.links[link_of(graph, start, fast)].cautions
    assert CODE in pair_verdict(graph, runs, ACC, fast, slow).cautions


def test_a_verdict_says_when_a_step_is_not_the_same_amount_of_data(tmp_path):
    config = session()
    config["sessions"][0]["flowers102"] = {"batch_size": 32}
    launch = launched(tmp_path, recipe("sweep", overrides=[], vary=[
        {**LR, "values": [0.001, 0.003]}, {"component": "flowers102", "path": "batch_size", "values": [32, 64]}]),
        config=config, files={"configs/data.yaml": "flowers102: {root: /data, split: train}\n"})
    graph = graph_of(launch)
    start, wider, fast, both = (graph.node_of(launch.experiment(f"probes/sweep/{index:03d}")) for index in range(4))

    found = scored(graph, runs_of(graph, {start: [0.5], wider: [0.6], fast: [0.7], both: [0.8]}), ACC)

    assert DATA_PER_STEP in found.links[link_of(graph, start, wider)].cautions
    assert DATA_PER_STEP not in found.links[link_of(graph, start, fast)].cautions
    assert DATA_PER_STEP in pair_verdict(graph, runs_of(graph, {start: [0.5], both: [0.8]}), ACC, start, both).cautions


def test_a_verdict_says_when_a_side_has_runs_left_out_of_its_score(tmp_path):
    _, graph, (start, fast, slow) = swept(tmp_path, [0.001, 0.003, 0.0003], [1, 2])
    failed = graph.nodes[fast].experiments[1]

    found = scored(graph, runs_of(graph, {start: [0.50, 0.52], fast: [0.70, 0.10], slow: [0.51, 0.53]},
                                  states={failed: FAILED}), ACC)

    assert RUNS_LEFT_OUT in found.links[link_of(graph, start, fast)].cautions
    assert RUNS_LEFT_OUT not in found.links[link_of(graph, start, slow)].cautions


def test_the_best_names_those_it_is_not_clearly_better_than(tmp_path):
    _, graph, (start, fast, slow) = swept(tmp_path, [0.001, 0.003, 0.0003], [1, 2])

    found = scored(graph, runs_of(graph, {start: [0.50, 0.52], fast: [0.70, 0.72], slow: [0.69, 0.71]}), ACC)

    assert found.best == fast and found.rivals == (slow,)
    apart = scored(graph, runs_of(graph, {start: [0.50, 0.52], fast: [0.70, 0.72], slow: [0.30, 0.32]}), ACC)
    assert apart.best == fast and apart.rivals == ()
    # With one run each, none is clearly worse.
    single = scored(graph, runs_of(graph, {start: [0.50], fast: [0.70], slow: [0.30]}), ACC)
    assert single.best == fast and single.rivals == (start, slow)


def test_a_step_of_the_path_is_better_only_past_the_noise(tmp_path):
    launch = launched(tmp_path, recipe("sweep", overrides=[], vary=[{**LR, "values": [0.001, 0.003]},
                                                                    {**SEED, "values": [1, 2]}]),
                      recipe("frozen", vary=[{**LR, "values": [0.003]}, {**SEED, "values": [1, 2]}]))
    graph = graph_of(launch)
    start, fast, both = (graph.node_of(launch.experiment(name)) for name in (
        "probes/sweep/000", "probes/sweep/002", "probes/frozen/000"))

    clear = scored(graph, runs_of(graph, {start: [0.50, 0.52], fast: [0.60, 0.62], both: [0.80, 0.82]}), ACC)
    assert clear.path == (start, fast, both) and clear.path_improves

    within = scored(graph, runs_of(graph, {start: [0.50, 0.52], fast: [0.51, 0.53], both: [0.80, 0.82]}), ACC)
    assert within.path == (start, fast, both) and not within.path_improves
    assert within.links[within.path_links[0]].verdict == ABOUT


def test_a_setting_says_which_of_its_values_is_ahead_over_the_pairs_that_differ_in_it_alone(tmp_path):
    launch = launched(tmp_path, recipe("sweep", overrides=[], vary=[{**LR, "values": [0.001, 0.003]},
                                                                    {**SEED, "values": [1, 2]}]),
                      recipe("frozen", vary=[{**LR, "values": [0.001, 0.003]}, {**SEED, "values": [1, 2]}]))
    graph = graph_of(launch)
    start, fast, frozen, both = (graph.node_of(launch.experiment(name)) for name in (
        "probes/sweep/000", "probes/sweep/002", "probes/frozen/000", "probes/frozen/002"))

    found = scored(graph, runs_of(graph, {start: [0.50, 0.52], fast: [0.70, 0.72],
                                          frozen: [0.40, 0.42], both: [0.41, 0.43]}), ACC)

    by_address = {graph.facts[effect.fact].address: effect for effect in found.effects}
    rate = by_address["optimizer: optimizer.kwargs.lr"]
    assert {frozenset((graph.links[pair].a, graph.links[pair].b)) for pair in rate.pairs} == {
        frozenset((start, fast)), frozenset((frozen, both))}
    slow_rate, fast_rate = rate.values
    assert (slow_rate.value, fast_rate.value) == (0.001, 0.003) and rate.winner == 1
    assert (set(slow_rate.configurations), set(fast_rate.configurations)) == ({start, frozen}, {fast, both})
    # Ahead in both pairs, past the noise in one; the median of +0.20 and +0.01.
    assert (fast_rate.of, fast_rate.wins, fast_rate.clear) == (2, 2, 1) and fast_rate.gain == pytest.approx(0.105)
    assert (slow_rate.of, slow_rate.wins, slow_rate.clear) == (2, 0, 0) and slow_rate.gain == pytest.approx(-0.105)

    frozen_layers = by_address["fine_tuned_model: frozen"]
    assert len(frozen_layers.pairs) == 2
    unfrozen = frozen_layers.values[frozen_layers.winner]
    assert unfrozen.value == [] and (unfrozen.wins, unfrozen.clear) == (2, 2)

    # A lower outcome better turns it round.
    lower = scored(graph, runs_of(graph, {start: [0.50, 0.52], fast: [0.70, 0.72], frozen: [0.40, 0.42],
                                          both: [0.41, 0.43]}), Outcome("loss", reading="last", higher_is_better=False))
    turned = {graph.facts[effect.fact].address: effect for effect in lower.effects}["optimizer: optimizer.kwargs.lr"]
    assert turned.winner == 0 and turned.values[0].gain == pytest.approx(0.105)


def test_a_pair_with_no_score_on_a_side_counts_for_no_value(tmp_path):
    _, graph, (start, fast, slow) = swept(tmp_path, [0.001, 0.003, 0.0003], [1, 2])

    found = scored(graph, runs_of(graph, {start: [0.50, 0.52]}), ACC)

    (rate,) = found.effects
    assert len(rate.pairs) == 3 and rate.winner is None
    assert [(value.of, value.wins, value.gain) for value in rate.values] == [(0, 0, None)] * 3
    assert [value.value for value in rate.values] == [0.0003, 0.001, 0.003]


def test_the_bridge_gives_the_cautions_the_rivals_and_what_each_setting_does(tmp_path, monkeypatch):
    pytest.importorskip("fastapi")
    import json

    from fastapi.testclient import TestClient

    from naavik.bridge.api import BridgeSettings, create_app
    from naavik.bridge.api.auth import new_token
    from naavik.launcher.services.receipt import default_receipts_dir
    from naavik.launcher.services.source_mission import FETCHED
    from tests.reporting.helpers import write_session

    monkeypatch.setenv("XDG_STATE_HOME", str(tmp_path / "state"))
    launch = launched(tmp_path, recipe("sweep", overrides=[], vary=[{**LR, "values": [0.001, 0.003]},
                                                                    {**SEED, "values": [1, 2]}]),
                      receipts=default_receipts_dir())
    for index, value in enumerate([0.50, 0.52, 0.95]):
        task = launch.root / FETCHED / launch.launch / "tasks" / f"probes/sweep/{index:03d}"
        write_session(task / "sessions", {"val/acc": [(0, value)]})
        (task / "variant.json").write_text(json.dumps([]))
    token = new_token()
    api = TestClient(create_app(BridgeSettings(repository=launch.root), token=token, port=8790),
                     base_url="http://127.0.0.1:8790", headers={"Authorization": f"Bearer {token}"})

    answered = api.get("/api/v1/missions/overview", params={"file": "batch.yaml", "reading": "last"})
    assert answered.status_code == 200, answered.text
    overview = answered.json()

    (link,) = overview["links"]
    assert link["verdict"] == "better" and link["cautions"] == ["spread_borrowed"]
    assert abs(link["difference"]) > link["margin"] > 0
    assert overview["seed_spread"] == {"std": pytest.approx(statistics.stdev([0.50, 0.52])), "freedom": 1}
    assert overview["rivals"] == [] and all(len(each["commits"]) == 1 for each in overview["configurations"])
    (effect,) = overview["effects"]
    assert overview["facts"][effect["fact"]]["address"] == "optimizer: optimizer.kwargs.lr" and effect["pairs"] == [0]
    assert [value["value"] for value in effect["values"]] == [0.001, 0.003]
    assert effect["values"][effect["winner"]] == {"value": 0.003, "configurations": [link["b"]], "of": 1, "wins": 1,
                                                  "clear": 1, "gain": pytest.approx(0.44)}


# -- parts of configurations (a side's runs of one) ------------------------------------------


def cells_by_launch(graph, node, *launches):
    """Configuration `node` as one cell per launch: that launch's experiments of it."""
    return [Cell(node, tuple(experiment for experiment in graph.nodes[node].experiments
                             if experiment.startswith(f"experiment:{launch.launch}/"))) for launch in launches]


def twice(tmp_path, rates=(0.001, 0.0001), seeds=(1, 2, 3)):
    """A sweep launched twice (the second from a later commit): the two launches and their one graph."""
    sweep = recipe("sweep", overrides=[], vary=[{**LR, "values": list(rates)}, {**SEED, "values": list(seeds)}])
    first = launched(tmp_path, sweep)
    second = launched(tmp_path, sweep, root=first.root)
    return first, second, graph_of(first, second)


def test_a_configuration_run_by_two_launches_is_two_cells_judged_against_each_other(tmp_path):
    first, second, graph = twice(tmp_path)
    (node,) = {graph.node_of(first.experiment("probes/sweep/000")), graph.node_of(second.experiment("probes/sweep/000"))}
    other = graph.node_of(first.experiment("probes/sweep/003"))
    cells = [*cells_by_launch(graph, node, first, second), *cells_by_launch(graph, other, first, second)]
    runs = {}
    for cell, ends in zip(cells, ([0.70, 0.71, 0.69], [0.80, 0.81, 0.79], [0.50, 0.51, 0.49], [0.50, 0.52, 0.48])):
        runs.update({experiment: Run(experiment, FINISHED, (Point(0, end, 0.0),))
                     for experiment, end in zip(cell.experiments, ends)})

    read = cells_read(graph, runs, ACC, cells)

    assert [round(read.score(index).mean, 2) for index in range(4)] == [0.70, 0.80, 0.50, 0.50]
    verdict = read.verdict(0, 1)
    # The second launch's runs of it are clearly better than the first's: they are not each other's seeds.
    assert (verdict.verdict, verdict.better, round(verdict.difference, 2)) == (BETTER, 1, 0.10)
    assert CODE in verdict.cautions                      # the launches ran different commits
    assert read.verdict(2, 3).verdict == ABOUT
    # The noise is what runs of one cell lie apart: four cells of three runs each.
    assert read.spread(None).freedom == 8
    # As whole configurations the two launches' runs are pooled, and the spread with them.
    assert scored(graph, runs, ACC).spread.std > read.spread(None).std


def test_cells_not_given_are_the_configurations_whole(tmp_path):
    _, graph, (low, high) = swept(tmp_path, [0.001, 0.0001], [1, 2, 3])
    runs = runs_of(graph, {low: [0.70, 0.71, 0.69], high: [0.80, 0.81, 0.79]})

    whole = [Cell(index, node.experiments) for index, node in enumerate(graph.nodes)]

    assert cells_read(graph, runs, ACC, whole).verdict(low, high) == pair_verdict(graph, runs, ACC, low, high)


def test_a_verdict_read_no_further_than_a_step_says_who_was_ahead_then(tmp_path):
    _, graph, (low, high) = swept(tmp_path, [0.001, 0.0001], [1, 2, 3])
    early_then_late = lambda early, late: (Point(100, early, 0.0), Point(200, late, 1.0))  # noqa: E731
    runs = runs_of(graph, {low: [early_then_late(0.60 + seed / 100, 0.70 + seed / 100) for seed in range(3)],
                           high: [early_then_late(0.40 + seed / 100, 0.90 + seed / 100) for seed in range(3)]})
    read = cells_read(graph, runs, ACC, [Cell(low, graph.nodes[low].experiments), Cell(high, graph.nodes[high].experiments)])

    at_the_end, then = read.verdict(0, 1), read.verdict(0, 1, upto=100)

    assert (at_the_end.better, at_the_end.step) == (1, None)
    assert (then.verdict, then.better, then.step) == (BETTER, 0, 100)
    # A step past every run's end reads them at their ends.
    assert read.verdict(0, 1, upto=1000) == at_the_end


def test_a_value_a_session_file_leaves_to_its_launch_is_none_of_a_settings_values(tmp_path):
    asks = session()
    asks["sessions"][0]["resources"]["optimizer"]["optimizer"]["kwargs"]["lr"] = "ask_at_launch"
    _, graph, (slow, fast) = swept(tmp_path, [0.001, 0.003], [1, 2], config=asks)

    found = scored(graph, runs_of(graph, {slow: [0.50, 0.52], fast: [0.70, 0.72]}), ACC)

    # The file as written is where they start from, no configuration that was tried.
    (start,) = graph.starts
    assert graph.nodes[start.node].experiments == ()
    (rate,) = found.effects
    assert [(value.value, value.configurations) for value in rate.values] == [(0.001, (slow,)), (0.003, (fast,))]
