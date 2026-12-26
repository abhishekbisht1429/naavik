"""A mission's launches at once (`naavik.comparison.overview`): the
configurations their experiments ran, across launches, placed by the
settings each changed from its session file as written and linked to those
it differs from least; scored by an outcome over their runs."""

from __future__ import annotations

import json
import math

import pytest
import yaml

from naavik import comparison
from naavik.comparison.overview import (
    ABOUT, BETTER, FAILED, FILE, FINISHED, ONE_RUN, QUEUED, RUNNING, SETTING, SEVERAL, STOPPED, Outcome, Run,
    configuration_graph, configuration_keys, default_outcome, higher_is_better,
    mission_overview, pair_verdict, run_state, scored)
from naavik.launcher.actions.receipts import load_receipt
from naavik.launcher.services.batches import load_receipts
from naavik.launcher.services.receipt import recorded_experiments
from naavik.reporting.events import Point
from tests.comparison.launches import launched, recipe, session

LR = {"component": "optimizer", "path": "optimizer.kwargs.lr"}


def experiments(launch) -> list[str]:
    _, receipt = load_receipt(launch.launch, launch.receipts)
    return [launch.experiment(name) for name in recorded_experiments(receipt)]


def graph_of(*launches):
    every = [experiment for launch in launches for experiment in experiments(launch)]
    return configuration_graph(comparison.effective_configs(every, receipts_dir=launches[0].receipts),
                               defaults=None)


def node(graph, launch, name):
    return graph.node_of(launch.experiment(name))


def addresses(graph, indices):
    return {graph.facts[index].address for index in indices}


def link(graph, a, b):
    return next(item for item in graph.links if {item.a, item.b} == {a, b})


def test_a_configuration_holds_the_replicates_of_every_launch(tmp_path):
    first = launched(tmp_path, recipe("sweep", overrides=[], vary=[
        {**LR, "values": [0.003, 0.0003]}, {"path": "session_config.rng_seed", "values": [1, 2]}]))
    second = launched(tmp_path, recipe("sweep", overrides=[], vary=[
        {**LR, "values": [0.003]}, {"path": "session_config.rng_seed", "values": [3]}]),
        root=first.root, receipts=first.receipts, files={"notes.txt": "again"})

    graph = graph_of(first, second)

    fast = node(graph, first, "probes/sweep/000")
    assert set(graph.nodes[fast].experiments) == {first.experiment("probes/sweep/000"),
                                                  first.experiment("probes/sweep/001"),
                                                  second.experiment("probes/sweep/000")}
    assert sorted(graph.seeds[graph.experiments.index(experiment)] for experiment in graph.nodes[fast].experiments
                  ) == [1, 2, 3]


def test_every_component_of_the_configurations_is_named_with_which_have_it(tmp_path):
    launch = launched(tmp_path, recipe("sweep", overrides=[], vary=[{**LR, "values": [0.003, 0.0003]}]))

    graph = graph_of(launch)

    held = {item.name: item for item in graph.components}
    # A component none of whose settings differ is named too: the list is every component, not those that vary.
    assert {"optimizer", "fine_tuned_model", "flowers102"} <= set(held)
    assert all(item.present == (True,) * len(graph.nodes) and item.implementation for item in held.values())


def test_a_configuration_keeps_its_key_when_later_launches_add_configurations(tmp_path):
    first = launched(tmp_path, recipe("sweep", overrides=[], vary=[{**LR, "values": [0.003, 0.0003]}]))
    second = launched(tmp_path, recipe("sweep", overrides=[], vary=[{**LR, "values": [0.03, 0.003]}]),
                      root=first.root, receipts=first.receipts, files={"notes.txt": "again"})

    alone, both = graph_of(first), graph_of(first, second)

    key = dict(zip(range(len(alone.nodes)), configuration_keys(alone)))
    keys = configuration_keys(both)
    for name in ("probes/sweep/000", "probes/sweep/001"):
        assert keys[node(both, first, name)] == key[node(alone, first, name)]
    assert len(set(keys)) == len(both.nodes)


def test_a_configuration_is_placed_by_the_settings_it_changed_from_its_session_file_as_written(tmp_path):
    launch = launched(tmp_path, recipe("sweep", overrides=[], vary=[{**LR, "values": [0.001, 0.0003]}]),
                      recipe("both", overrides=[{"component": "fine_tuned_model", "path": "frozen",
                                                 "value": ["module.*"]}], vary=[{**LR, "values": [0.0003]}]))

    graph = graph_of(launch)

    (start,) = graph.starts
    assert start.session_file == "configs/train.yaml" and start.version == 1
    # A vary of the value the file writes ran the file as written: the starting point.
    as_written = node(graph, launch, "probes/sweep/000")
    assert start.node == as_written and graph.nodes[as_written].level == 1
    slower = node(graph, launch, "probes/sweep/001")
    assert graph.nodes[slower].level == 2 and addresses(graph, graph.nodes[slower].changes) == {
        "optimizer: optimizer.kwargs.lr"}
    assert graph.nodes[slower].parent == as_written
    both = node(graph, launch, "probes/both/000")
    assert graph.nodes[both].level == 3 and graph.nodes[both].parent == slower
    assert addresses(graph, graph.nodes[both].changes) == {"optimizer: optimizer.kwargs.lr", "fine_tuned_model: frozen"}


def test_a_session_file_no_experiment_ran_as_written_is_a_starting_point_with_no_experiment(tmp_path):
    launch = launched(tmp_path, recipe("frozen", vary=[{**LR, "values": [0.003, 0.0003]}]))

    graph = graph_of(launch)

    (start,) = graph.starts
    assert graph.nodes[start.node].experiments == () and graph.nodes[start.node].level == 1
    assert {graph.nodes[index].level for index in range(len(graph.nodes)) if index != start.node} == {3}
    assert all(link.steps >= 1 for link in graph.links)


def test_each_configuration_is_linked_to_those_it_differs_from_least(tmp_path):
    launch = launched(tmp_path, recipe("sweep", overrides=[], vary=[{**LR, "values": [0.001, 0.003, 0.0003]}]),
                      recipe("jump", overrides=[{"component": "fine_tuned_model", "path": "frozen",
                                                 "value": ["module.*"]}], vary=[{**LR, "values": [0.01]}]))

    graph = graph_of(launch)

    start, fast, slow, jump = (node(graph, launch, name) for name in (
        "probes/sweep/000", "probes/sweep/001", "probes/sweep/002", "probes/jump/000"))
    assert link(graph, start, fast).kind == SETTING and link(graph, fast, slow).kind == SETTING
    # Two settings from every other: linked to all of them, as several at once.
    for other in (start, fast, slow):
        assert link(graph, jump, other).kind == SEVERAL and link(graph, jump, other).steps == 2
    assert len(graph.links) == 6


def test_the_same_changes_to_two_session_files_are_a_file_apart(tmp_path):
    other = session()
    other["sessions"][0]["fine_tuned_model"] = {"frozen": ["head.*"]}
    launch = launched(tmp_path, recipe("two", overrides=[], vary=[{**LR, "values": [0.001, 0.0003]}],
                                       config_files=["configs/train.yaml", "configs/other.yaml"]),
                      files={"configs/other.yaml": yaml.safe_dump(other)})

    graph = graph_of(launch)

    assert [start.session_file for start in graph.starts] == ["configs/train.yaml", "configs/other.yaml"]
    a, a_slow, b, b_slow = (node(graph, launch, f"probes/two/{n:03d}") for n in range(4))
    assert [graph.nodes[index].level for index in (a, a_slow, b, b_slow)] == [1, 2, 1, 2]
    swap = link(graph, a_slow, b_slow)
    assert swap.kind == FILE and addresses(graph, swap.file) == {"fine_tuned_model: frozen"}
    frozen = [fact.address for fact in graph.facts].index("fine_tuned_model: frozen")
    lr = [fact.address for fact in graph.facts].index("optimizer: optimizer.kwargs.lr")
    assert not graph.common[frozen] and graph.common[lr]


def test_a_session_file_edited_between_launches_starts_from_each_version(tmp_path):
    first = launched(tmp_path, recipe("plain", overrides=[], vary=[]))
    second = launched(tmp_path, recipe("plain", overrides=[], vary=[]), root=first.root, receipts=first.receipts,
                      config=session(max_iterations=20))

    graph = graph_of(first, second)

    assert [(start.session_file, start.version) for start in graph.starts] == [
        ("configs/train.yaml", 1), ("configs/train.yaml", 2)]
    edited = link(graph, graph.starts[0].node, graph.starts[1].node)
    assert edited.kind == FILE and addresses(graph, edited.file) == {"session_config.max_iterations"}


# -- scored ------------------------------------------------------------------------------------


def curve(*values, start=0):
    return tuple(Point(start + step, value, 0.0) for step, value in enumerate(values))


@pytest.fixture
def sweep(tmp_path):
    """The session file as written, and lr 3e-3 and 3e-4, two seeds each."""
    launch = launched(tmp_path, recipe("sweep", overrides=[], vary=[
        {**LR, "values": [0.001, 0.003, 0.0003]}, {"path": "session_config.rng_seed", "values": [1, 2]}]))
    graph = graph_of(launch)
    return launch, graph, [node(graph, launch, f"probes/sweep/{n:03d}") for n in (0, 2, 4)]


def runs_of(launch, values, *, states=None):
    """Runs of `values` (name -> its curve)."""
    return {launch.experiment(name): Run(launch.experiment(name), (states or {}).get(name, FINISHED), points)
            for name, points in values.items()}


def test_a_configuration_scores_the_mean_of_its_finished_runs(sweep):
    launch, graph, (start, fast, slow) = sweep
    runs = runs_of(launch, {"probes/sweep/000": curve(0.5, 0.6), "probes/sweep/001": curve(0.5, 0.8),
                            "probes/sweep/002": curve(0.9), "probes/sweep/003": curve(0.1),
                            "probes/sweep/004": curve(0.2)},
                   states={"probes/sweep/003": FAILED, "probes/sweep/004": RUNNING})

    found = scored(graph, runs, Outcome("val/acc", reading="last"))

    assert found.nodes[start].score.mean == pytest.approx(0.7) and found.nodes[start].score.n == 2
    assert found.nodes[fast].score.n == 1 and found.nodes[fast].failed == 1
    assert found.nodes[slow].score is None and found.nodes[slow].so_far.mean == pytest.approx(0.2)
    assert found.nodes[slow].unread == 1           # its second run is not read
    assert found.best == fast


@pytest.mark.parametrize("reading, expected", [("last", 0.4), ("best", 0.9), ("mean_last_n", 0.6)])
def test_a_run_is_read_by_its_last_point_its_best_or_the_mean_of_its_last_points(reading, expected):
    points = curve(0.1, 0.9, 0.2, 0.5, 0.7, 0.6, 0.4)
    assert Outcome("acc", reading=reading, last_n=3 if reading == "mean_last_n" else 5).read(points) == (
        pytest.approx(expected) if reading != "mean_last_n" else pytest.approx((0.7 + 0.6 + 0.4) / 3))


@pytest.mark.parametrize("reading, higher, expected", [
    ("last", True, (0.4, 6)), ("best", True, (0.9, 1)), ("best", False, (0.1, 0)),
    ("mean_last_n", True, ((0.7 + 0.6 + 0.4) / 3, 6))])
def test_a_reading_says_the_step_it_is_of(reading, higher, expected):
    outcome = Outcome("acc", reading=reading, higher_is_better=higher, last_n=3)
    points = curve(0.1, 0.9, 0.2, 0.5, 0.7, 0.6, 0.4)

    value, step = outcome.read_at(points)

    assert (value, step) == (pytest.approx(expected[0]), expected[1])
    assert value == pytest.approx(outcome.read(points))
    assert outcome.read_at(points, upto=0) == (pytest.approx(0.1), 0)
    assert outcome.read_at(curve(float("nan"))) == (None, None)


@pytest.mark.parametrize("values", [
    (4.0, 2.0, 3.0, 1.0, 2.0), (4.0, float("nan"), 1.0, float("nan"), 3.0), (4.0, 1.0, 2.0, float("nan"))])
def test_a_run_reads_the_same_on_the_overview_as_in_a_report(tmp_path, values):
    from naavik.reporting import discover_sessions, summarize_sessions
    from tests.reporting.test_session_summary import config, losses, write_session

    write_session(tmp_path, losses(*values), config())
    (record,) = discover_sessions(str(tmp_path)).sessions
    (reported,) = summarize_sessions(discover_sessions(str(tmp_path)), ["loss:min"], last_n=3).sessions
    summary = reported.metrics["loss"]

    for reading in ("last", "best", "mean_last_n"):
        outcome = Outcome("loss", reading=reading, higher_is_better=False, last_n=3)
        value, step = outcome.read_at(record.scalars["loss"])
        said = getattr(summary, reading)
        # What is not a finite number is no score.
        assert (value is None and not math.isfinite(said)) or value == pytest.approx(said)
        if value is not None:
            assert step == (summary.best_step if reading == "best" else summary.last_step)


def test_a_link_is_better_only_past_twice_its_noise(sweep):
    launch, graph, (start, fast, slow) = sweep
    clear = scored(graph, runs_of(launch, {"probes/sweep/000": curve(0.50), "probes/sweep/001": curve(0.52),
                                           "probes/sweep/002": curve(0.70), "probes/sweep/003": curve(0.72)}),
                   Outcome("acc", reading="last"))
    verdict = clear.links[graph.links.index(link(graph, start, fast))]
    assert verdict.verdict == BETTER and verdict.better == fast and abs(verdict.difference) == pytest.approx(0.2)

    noisy = scored(graph, runs_of(launch, {"probes/sweep/000": curve(0.3), "probes/sweep/001": curve(0.7),
                                           "probes/sweep/002": curve(0.5), "probes/sweep/003": curve(0.6)}),
                   Outcome("acc", reading="last"))
    assert noisy.links[graph.links.index(link(graph, start, fast))].verdict == ABOUT

    single = scored(graph, runs_of(launch, {"probes/sweep/000": curve(0.5), "probes/sweep/002": curve(0.4)}),
                    Outcome("acc", reading="last"))
    verdict = single.links[graph.links.index(link(graph, start, fast))]
    assert verdict.verdict == ONE_RUN and verdict.better == start and verdict.noise is None


def test_runs_of_unequal_length_are_compared_at_the_step_both_reached(sweep):
    launch, graph, (start, fast, slow) = sweep
    found = scored(graph, runs_of(launch, {"probes/sweep/000": curve(0.1, 0.2, 0.3, 0.9),
                                           "probes/sweep/002": curve(0.25, 0.25)}),
                   Outcome("acc", reading="last"))

    verdict = found.links[graph.links.index(link(graph, start, fast))]
    assert verdict.step == 1 and verdict.better == fast
    assert found.best == start                    # its score is where it ended


def test_any_two_configurations_have_the_verdict_a_link_between_them_would(sweep):
    launch, graph, (start, fast, slow) = sweep
    runs = runs_of(launch, {"probes/sweep/000": curve(0.1, 0.2, 0.3, 0.9), "probes/sweep/002": curve(0.25, 0.25)})
    outcome = Outcome("acc", reading="last")

    for each, verdict in zip(graph.links, scored(graph, runs, outcome).links):
        assert pair_verdict(graph, runs, outcome, each.a, each.b) == verdict
    # Not at each one's own end, where the start is the better.
    forth, back = (pair_verdict(graph, runs, outcome, *ends) for ends in ((start, fast), (fast, start)))
    assert (forth.step, forth.better) == (back.step, back.better) == (1, fast)
    assert forth.difference == pytest.approx(0.05) and back.difference == pytest.approx(-0.05)


def test_lower_is_better_turns_every_verdict_round(sweep):
    launch, graph, (start, fast, slow) = sweep
    runs = runs_of(launch, {"probes/sweep/000": curve(0.5), "probes/sweep/002": curve(0.2)})

    lower = scored(graph, runs, Outcome("loss", reading="last", higher_is_better=False))

    assert lower.best == fast and lower.links[graph.links.index(link(graph, start, fast))].better == fast


def test_the_path_is_the_fewest_better_steps_from_a_starting_point_to_the_best(tmp_path):
    launch = launched(tmp_path, recipe("sweep", overrides=[], vary=[{**LR, "values": [0.001, 0.003]}]),
                      recipe("frozen", vary=[{**LR, "values": [0.003]}]))
    graph = graph_of(launch)
    start, fast, both = (node(graph, launch, name) for name in (
        "probes/sweep/000", "probes/sweep/001", "probes/frozen/000"))

    better = scored(graph, runs_of(launch, {"probes/sweep/000": curve(0.5), "probes/sweep/001": curve(0.6),
                                            "probes/frozen/000": curve(0.8)}), Outcome("acc", reading="last"))
    assert better.best == both and better.path == (start, fast, both) and better.path_improves
    assert [graph.links[index] for index in better.path_links] == [link(graph, start, fast), link(graph, fast, both)]

    worse_first = scored(graph, runs_of(launch, {"probes/sweep/000": curve(0.5), "probes/sweep/001": curve(0.4),
                                                 "probes/frozen/000": curve(0.8)}), Outcome("acc", reading="last"))
    assert worse_first.path == (start, fast, both) and not worse_first.path_improves


def test_a_best_joined_to_its_starting_point_only_through_unscored_configurations_has_its_path_said_so(tmp_path):
    launch = launched(tmp_path, recipe("sweep", overrides=[], vary=[{**LR, "values": [0.001, 0.003]}]),
                      recipe("frozen", vary=[{**LR, "values": [0.003]}]))
    graph = graph_of(launch)
    start, between, best = (node(graph, launch, name) for name in (
        "probes/sweep/000", "probes/sweep/001", "probes/frozen/000"))

    # The one between has no run with the outcome yet.
    made = scored(graph, runs_of(launch, {"probes/sweep/000": curve(0.5), "probes/frozen/000": curve(0.8)}),
                  Outcome("acc", reading="last"))

    assert made.best == best and made.nodes[between].score is None
    assert made.path == (start, between, best) and not made.path_scored and not made.path_improves
    assert [graph.links[index] for index in made.path_links] == [link(graph, start, between), link(graph, between, best)]
    assert "no score" in made.path_note

    joined = scored(graph, runs_of(launch, {"probes/sweep/000": curve(0.5), "probes/sweep/001": curve(0.6),
                                            "probes/frozen/000": curve(0.8)}), Outcome("acc", reading="last"))
    assert joined.path == (start, between, best) and joined.path_scored and joined.path_note is None


def test_a_run_stopped_part_way_is_told_from_one_that_failed():
    for state in ("interrupted", "preempted", "cancelled"):
        assert run_state(state) == STOPPED
    for state in ("failed", "failed_to_start", "timeout", "out_of_memory", "node_fail", "ended without a record"):
        assert run_state(state) == FAILED
    assert (run_state("done"), run_state("running"), run_state("pending"), run_state(None)) == (FINISHED, RUNNING, QUEUED, None)


def test_a_run_whose_state_is_not_known_is_not_taken_as_waiting():
    # A submission whose outcome is not known, a cancel that failed: neither says the run waits.
    for state in ("unknown", "cancel failed"):
        assert run_state(state) is None
    for state in ("pending", "waiting", "held", "not submitted yet"):
        assert run_state(state) == QUEUED


def test_a_run_that_will_never_start_failed_and_does_not_wait():
    # A step it runs after did not complete; its job's submission was refused.
    for state in ("not started", "refused"):
        assert run_state(state) == FAILED


def test_every_end_but_done_or_a_stop_is_a_failure_and_steps_and_runs_tell_it_alike():
    from naavik.launcher.services.status import STOPPED_STATES, ended_failing

    for state in ("boot_fail", "deadline", "revoked", "ended without a record", "failed (exit 1)"):
        assert run_state(state) == FAILED and ended_failing(state)
    for state in STOPPED_STATES:
        assert run_state(state) == STOPPED and not ended_failing(state)
    assert not ended_failing("completed") and not ended_failing("running")


def test_the_configurations_are_ranked_best_first_a_tie_going_to_more_runs(sweep):
    launch, graph, (start, fast, slow) = sweep
    runs = runs_of(launch, {"probes/sweep/000": curve(0.7), "probes/sweep/001": curve(0.7), "probes/sweep/002": curve(0.7),
                            "probes/sweep/003": curve(0.1), "probes/sweep/004": curve(0.2)},
                   states={"probes/sweep/003": FAILED, "probes/sweep/004": RUNNING})

    found = scored(graph, runs, Outcome("val/acc", reading="last"))

    assert found.ranking == (start, fast)           # equal means: two runs before one; no finished run: unranked
    assert found.best == found.ranking[0]


def test_an_outcome_to_start_with_is_a_held_out_metric():
    assert default_outcome(["train/loss", "val/loss", "val/acc"]).tag == "val/acc"
    assert default_outcome(["train/loss", "val/loss"]) == Outcome("val/loss", higher_is_better=False)
    assert default_outcome([]) is None


@pytest.mark.parametrize("name, higher", [
    ("val/acc", True), ("probe/normalized_acc", True), ("interrupted_fraction", True),
    ("train/loss", False), ("test/error_rate", False), ("mean_abs_err", False), ("optimizer/grad_norm", False),
    ("perplexity", False), ("probe/cosine_distance", False)])
def test_which_way_is_better_is_guessed_by_name_alike_for_every_outcome(name, higher):
    assert higher_is_better(name) is higher
    assert default_outcome([name]).higher_is_better is higher


# -- a mission's launches ----------------------------------------------------------------------


def fetch(fetched, launch, runs: dict[str, dict[str, list[tuple[int, float]]]]):
    """A fetched copy of `launch` in `fetched` whose experiments (name -> scalars) wrote those points."""
    from tests.reporting.helpers import write_session

    for name, scalars in runs.items():
        task = fetched / launch.launch / "tasks" / name
        write_session(task / "sessions", scalars)
        (task / "variant.json").write_text(json.dumps([]))


def test_a_missions_overview_reads_each_launchs_runs_where_they_are(tmp_path):
    first = launched(tmp_path, recipe("sweep", overrides=[], vary=[{**LR, "values": [0.001, 0.003]}]))
    second = launched(tmp_path, recipe("sweep", overrides=[], vary=[{**LR, "values": [0.0003]}]),
                      root=first.root, receipts=first.receipts, files={"notes.txt": "again"})
    fetched = tmp_path / "fetched"
    fetch(fetched, first, {"probes/sweep/000": {"val/acc": [(0, 0.5), (1, 0.6)]},
                           "probes/sweep/001": {"val/acc": [(0, 0.7), (1, 0.8)], "train/loss": [(0, 1.0)]}})

    found = mission_overview(load_receipts(str(first.receipts)), fetched=str(fetched), defaults=None)

    assert [launch.launch for launch in found.launches] == [first.launch, second.launch]
    here = {launch.launch: launch.here for launch in found.launches}
    assert here == {first.launch: True, second.launch: False}
    assert found.tags[0] == "val/acc" and found.outcome.tag == "val/acc"
    graph = found.graph
    assert len(graph.nodes) == 3
    fast = graph.node_of(first.experiment("probes/sweep/001"))
    assert found.scored.best == fast
    not_here = graph.node_of(second.experiment("probes/sweep/000"))
    assert found.scored.nodes[not_here].score is None and found.scored.nodes[not_here].unread == 1
    sweep_launch = next(launch for launch in found.launches if launch.launch == first.launch)
    assert addresses(graph, sweep_launch.varied) == {"optimizer: optimizer.kwargs.lr"}


def test_the_best_so_far_steps_up_by_launch_to_the_best(tmp_path):
    first = launched(tmp_path, recipe("sweep", overrides=[], vary=[{**LR, "values": [0.001, 0.003]}]))
    second = launched(tmp_path, recipe("sweep", overrides=[], vary=[{**LR, "values": [0.01, 0.001]}]),
                      root=first.root, receipts=first.receipts, files={"notes.txt": "again"})
    for day, launch in enumerate((first, second), 1):
        path = first.receipts / f"{launch.launch}.json"
        path.write_text(json.dumps({**json.loads(path.read_text()), "created": f"2026-12-0{day}T09:00:00+00:00"}))
    fetched = tmp_path / "fetched"
    fetch(fetched, first, {"probes/sweep/000": {"acc": [(0, 0.5)]}, "probes/sweep/001": {"acc": [(0, 0.6)]}})
    fetch(fetched, second, {"probes/sweep/000": {"acc": [(0, 0.8)]}, "probes/sweep/001": {"acc": [(0, 0.3)]}})

    def overview(higher):
        return mission_overview(load_receipts(str(first.receipts)), fetched=str(fetched), defaults=None,
                                outcome=Outcome("acc", reading="last", higher_is_better=higher))

    found = overview(True)
    steps = [launch.best_so_far for launch in found.launches]
    assert steps[1].configuration == found.scored.best
    assert [step.value for step in steps] == pytest.approx([0.6, 0.8])
    assert steps[0].gain is None and steps[1].gain == pytest.approx(0.2)
    # A later launch's runs count to the configurations they are of: 0.5 and 0.3.
    assert overview(False).launches[1].best_so_far.value == pytest.approx(0.4)


def test_the_bridge_gives_a_missions_overview_scored_by_the_outcome_asked(tmp_path, monkeypatch):
    pytest.importorskip("fastapi")
    from fastapi.testclient import TestClient

    from naavik.bridge.api import BridgeSettings, create_app
    from naavik.bridge.api.auth import new_token
    from naavik.launcher.services.receipt import default_receipts_dir
    from naavik.launcher.services.source_mission import FETCHED

    monkeypatch.setenv("XDG_STATE_HOME", str(tmp_path / "state"))
    launch = launched(tmp_path, recipe("sweep", overrides=[], vary=[{**LR, "values": [0.001, 0.003]}]),
                      receipts=default_receipts_dir())
    fetch(launch.root / FETCHED, launch, {"probes/sweep/000": {"val/loss": [(0, 0.9), (1, 0.4)]},
                                          "probes/sweep/001": {"val/loss": [(0, 0.8), (1, 0.6)]}})
    token = new_token()
    api = TestClient(create_app(BridgeSettings(repository=launch.root), token=token, port=8790),
                     base_url="http://127.0.0.1:8790", headers={"Authorization": f"Bearer {token}"})

    answered = api.get("/api/v1/missions/overview", params={"file": "batch.yaml"})
    assert answered.status_code == 200, answered.text
    overview = answered.json()
    assert [item["launch"] for item in overview["launches"]] == [launch.launch] and overview["launches"][0]["here"]
    assert overview["outcome"] == {"tag": "val/loss", "reading": "mean_last_n", "higher_is_better": False,
                                   "last_n": 5}
    (start,) = overview["starts"]
    assert start["session_file"] == "configs/train.yaml"
    by_name = {item["name"]: item for item in overview["experiments"]}
    assert {"state", "status"} <= set(by_name["probes/sweep/000"])
    as_written = by_name["probes/sweep/000"]["configuration"]
    other = by_name["probes/sweep/001"]["configuration"]
    assert start["configuration"] == as_written and overview["configurations"][other]["level"] == 2
    assert [fact["address"] for fact in overview["facts"]] == ["optimizer: optimizer.kwargs.lr"]
    assert overview["links"][0]["kind"] == "setting" and overview["links"][0]["verdict"] == "one_run"
    assert overview["best"] == as_written

    last = api.get("/api/v1/missions/overview", params={"file": "batch.yaml", "metric": "val/loss:max",
                                                        "reading": "last"}).json()
    assert last["outcome"]["higher_is_better"] and last["best"] == other
    assert last["configurations"][other]["score"] == {"mean": pytest.approx(0.6), "std": None, "n": 1}

    refused = api.get("/api/v1/missions/overview", params={"file": "batch.yaml", "reading": "median"})
    assert refused.status_code == 422


def test_the_bridge_gives_the_verdict_between_two_configurations_by_the_outcome_asked(tmp_path, monkeypatch):
    pytest.importorskip("fastapi")
    from fastapi.testclient import TestClient

    from naavik.bridge.api import BridgeSettings, create_app
    from naavik.bridge.api.auth import new_token
    from naavik.launcher.services.receipt import default_receipts_dir
    from naavik.launcher.services.source_mission import FETCHED

    monkeypatch.setenv("XDG_STATE_HOME", str(tmp_path / "state"))
    launch = launched(tmp_path, recipe("sweep", overrides=[], vary=[{**LR, "values": [0.001, 0.003]}]),
                      receipts=default_receipts_dir())
    fetch(launch.root / FETCHED, launch, {"probes/sweep/000": {"acc": [(0, 0.2), (1, 0.9)]},
                                          "probes/sweep/001": {"acc": [(0, 0.6)]}})
    token = new_token()
    api = TestClient(create_app(BridgeSettings(repository=launch.root), token=token, port=8790),
                     base_url="http://127.0.0.1:8790", headers={"Authorization": f"Bearer {token}"})
    asked = {"file": "batch.yaml", "metric": "acc:max", "reading": "last"}
    overview = api.get("/api/v1/missions/overview", params=asked).json()
    (link,) = overview["links"]
    keys = [configuration["key"] for configuration in overview["configurations"]]

    answered = api.get("/api/v1/missions/overview/verdict", params={**asked, "a": keys[link["a"]], "b": keys[link["b"]]})
    assert answered.status_code == 200, answered.text
    assert answered.json() == {name: link[name] for name in ("verdict", "difference", "noise", "step", "better",
                                                             "margin", "cautions")}
    assert answered.json()["step"] == 0
    assert api.get("/api/v1/missions/overview/verdict", params={**asked, "a": keys[0], "b": "none"}).status_code == 404


def test_the_bridge_says_the_step_each_experiments_value_was_read_at(tmp_path, monkeypatch):
    pytest.importorskip("fastapi")
    from fastapi.testclient import TestClient

    from naavik.bridge.api import BridgeSettings, create_app
    from naavik.bridge.api.auth import new_token
    from naavik.launcher.services.receipt import default_receipts_dir
    from naavik.launcher.services.source_mission import FETCHED

    monkeypatch.setenv("XDG_STATE_HOME", str(tmp_path / "state"))
    launch = launched(tmp_path, recipe("sweep", overrides=[], vary=[{**LR, "values": [0.001, 0.003]}]),
                      receipts=default_receipts_dir())
    fetch(launch.root / FETCHED, launch, {"probes/sweep/000": {"val/acc": [(0, 0.5), (10, 0.9), (20, 0.7)]},
                                          "probes/sweep/001": {"val/acc": [(0, 0.6), (10, 0.8), (30, 0.7)]}})
    token = new_token()
    api = TestClient(create_app(BridgeSettings(repository=launch.root), token=token, port=8790),
                     base_url="http://127.0.0.1:8790", headers={"Authorization": f"Bearer {token}"})

    def steps(reading):
        answered = api.get("/api/v1/missions/overview", params={"file": "batch.yaml", "metric": "val/acc:max",
                                                                "reading": reading})
        assert answered.status_code == 200, answered.text
        return {item["name"]: (item["value_step"], item["last_step"]) for item in answered.json()["experiments"]}

    # The last point's step, read by the last or the mean of the last; the best point's, read by the best.
    assert steps("last") == {"probes/sweep/000": (20, 20), "probes/sweep/001": (30, 30)}
    assert steps("mean_last_n") == {"probes/sweep/000": (20, 20), "probes/sweep/001": (30, 30)}
    assert steps("best") == {"probes/sweep/000": (10, 20), "probes/sweep/001": (10, 30)}
