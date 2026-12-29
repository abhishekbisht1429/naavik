"""Experiments of any launches compared (`comparison.experiments`): their
configurations, their runs read where they are, scored; the answer kept until
something it was made from changes; and `naavik compare` saying how they did."""

from __future__ import annotations

import json
from dataclasses import replace

import pytest

from naavik.cli import main as naavik
from naavik.comparison.experiments import compare_experiments, launches_of
from naavik.comparison.outcome import BETTER, Outcome
from naavik.launcher.services.batches import load_receipts
from naavik.launcher.services.receipt import default_receipts_dir
from tests.comparison.launches import launched, recipe
from tests.reporting.helpers import write_session

LR = {"component": "optimizer", "path": "optimizer.kwargs.lr"}
SEED = {"path": "session_config.rng_seed"}


def fetch(fetched, launch, runs: dict[str, dict[str, list[tuple[int, float]]]], *, again: int = 0):
    """A fetched copy of `launch` in `fetched` whose experiments (name -> scalars) wrote those points; `again`:
    a later session of each (the one read)."""
    for name, scalars in runs.items():
        task = fetched / launch.launch / "tasks" / name
        write_session(task / "sessions", scalars, session=f"session_{again:03d}", wall_time=1000.0 + again)
        (task / "variant.json").write_text(json.dumps([]))


@pytest.fixture
def two(tmp_path):
    """Two launches of one mission file, the second with another learning rate; the first's runs fetched."""
    first = launched(tmp_path, recipe("sweep", overrides=[], vary=[{**LR, "values": [0.001, 0.003]}]))
    second = launched(tmp_path, recipe("sweep", overrides=[], vary=[{**LR, "values": [0.0003]}]),
                      root=first.root, receipts=first.receipts, files={"notes.txt": "again"})
    fetched = tmp_path / "fetched"
    fetch(fetched, first, {"probes/sweep/000": {"val/acc": [(0, 0.5), (1, 0.6)]},
                           "probes/sweep/001": {"val/acc": [(0, 0.7), (1, 0.8)]}})
    return first, second, fetched


def compare(experiments, launch, fetched, **asked):
    return compare_experiments(experiments, load_receipts(str(launch.receipts)), fetched=str(fetched), defaults=None,
                               **asked)


def test_experiments_of_any_launches_are_compared_by_the_runs_that_are_here(two):
    first, second, fetched = two
    chosen = [first.experiment("probes/sweep/001"), second.experiment("probes/sweep/000")]

    found = compare(chosen, first, fetched)

    assert found.experiments == tuple(chosen)
    assert sorted(node.experiments for node in found.graph.nodes if node.experiments) == sorted((each,) for each in chosen)
    assert found.here == {first.launch: True, second.launch: False}
    assert found.outcome.tag == "val/acc"
    scores = {node.experiments: score for node, score in zip(found.graph.nodes, found.scored.nodes)}
    assert scores[(chosen[0],)].score.mean == pytest.approx(0.75)
    assert scores[(chosen[1],)].score is None and scores[(chosen[1],)].unread == 1
    assert found.scored.best == found.graph.node_of(chosen[0])


def test_every_experiment_of_the_launches_compares_as_fewer_of_them_do(two):
    first, second, fetched = two
    every = [first.experiment("probes/sweep/000"), first.experiment("probes/sweep/001"),
             second.experiment("probes/sweep/000")]

    wide = compare(every, first, fetched)
    narrow = compare(every[:2], first, fetched)

    def scores(found):
        return {node.experiments: score.score for node, score in zip(found.graph.nodes, found.scored.nodes)
                if node.experiments and score.score is not None}

    def verdict(found):
        """The first two's verdict, the better one by its experiments (its place is its own graph's)."""
        made = found.verdict(found.graph.node_of(every[0]), found.graph.node_of(every[1]))
        return replace(made, better=None), found.graph.nodes[made.better].experiments

    assert scores(narrow) == scores(wide) and len(scores(wide)) == 2
    assert verdict(narrow) == verdict(wide) and verdict(wide)[1] == (every[1],)


def test_an_experiment_of_a_launch_not_given_is_said_and_left_out(two):
    first, second, fetched = two
    views = [view for view in load_receipts(str(first.receipts)) if view.batch_id == first.launch]

    found = compare_experiments([first.experiment("probes/sweep/000"), second.experiment("probes/sweep/000")], views,
                                fetched=str(fetched), defaults=None)

    assert [node.experiments for node in found.graph.nodes if node.experiments] == [(first.experiment("probes/sweep/000"),)]
    assert any(second.launch in problem for problem in found.problems)


def test_the_answer_is_kept_until_a_run_writes_more(two):
    first, second, fetched = two
    chosen = [first.experiment("probes/sweep/000"), first.experiment("probes/sweep/001")]
    before = compare(chosen, first, fetched)

    assert compare(chosen, first, fetched) is before

    fetch(fetched, first, {"probes/sweep/000": {"val/acc": [(0, 0.5), (1, 0.6), (2, 0.9), (3, 0.9)]}}, again=1)
    after = compare(chosen, first, fetched)
    slow = after.graph.node_of(chosen[0])
    assert after.scored.nodes[slow].score.mean == pytest.approx(0.725)
    assert before.scored.nodes[before.graph.node_of(chosen[0])].score.mean == pytest.approx(0.55)
    assert compare(chosen, first, fetched) is after


def test_another_outcome_or_more_points_scores_again_what_is_already_placed(two):
    """The experiments are placed as configurations once: asked by another outcome, or after a run wrote more,
    the answer is scored anew over the same configurations; a receipt that changed places them again."""
    first, second, fetched = two
    chosen = [first.experiment("probes/sweep/000"), first.experiment("probes/sweep/001")]
    before = compare(chosen, first, fetched)

    by_best = compare(chosen, first, fetched, outcome=Outcome("val/acc", reading="best"))
    assert by_best is not before and by_best.graph is before.graph
    assert by_best.scored.nodes[by_best.graph.node_of(chosen[1])].score.mean == pytest.approx(0.8)

    fetch(fetched, first, {"probes/sweep/000": {"val/acc": [(0, 0.5), (1, 0.6), (2, 0.9), (3, 0.9)]}}, again=1)
    after = compare(chosen, first, fetched)
    assert after is not before and after.graph is before.graph
    assert after.scored.nodes[after.graph.node_of(chosen[0])].score.mean == pytest.approx(0.725)

    receipt = first.receipts / f"{first.launch}.json"
    receipt.write_text(json.dumps({**json.loads(receipt.read_text()), "created": "2026-12-01T09:00:00+00:00"}))
    assert compare(chosen, first, fetched).graph is not before.graph


def test_the_answer_follows_what_is_asked_and_what_the_launch_records(two):
    first, second, fetched = two
    chosen = [first.experiment("probes/sweep/000"), first.experiment("probes/sweep/001")]
    before = compare(chosen, first, fetched)

    by_best = compare(chosen, first, fetched, outcome=Outcome("val/acc", reading="best"))
    assert by_best.scored.nodes[by_best.graph.node_of(chosen[1])].score.mean == pytest.approx(0.8)
    assert compare(chosen[:1], first, fetched).experiments == (chosen[0],)

    receipt = first.receipts / f"{first.launch}.json"
    receipt.write_text(json.dumps({**json.loads(receipt.read_text()), "created": "2026-12-01T09:00:00+00:00"}))
    assert compare(chosen, first, fetched) is not before

    second_copy = {"probes/sweep/000": {"val/acc": [(0, 0.1), (1, 0.2)]}}
    both = [*chosen, second.experiment("probes/sweep/000")]
    assert compare(both, first, fetched).here[second.launch] is False
    fetch(fetched, second, second_copy)
    assert compare(both, first, fetched).here[second.launch] is True


def test_naavik_compare_says_how_each_configuration_did(tmp_path, capsys, monkeypatch):
    monkeypatch.setenv("XDG_STATE_HOME", str(tmp_path / "state"))
    launch = launched(tmp_path, recipe("sweep", overrides=[], vary=[{**LR, "values": [0.001, 0.003]},
                                                                    {**SEED, "values": [41, 42]}]),
                      receipts=default_receipts_dir())
    fetched = tmp_path / "fetched"
    fetch(fetched, launch, {"probes/sweep/000": {"val/acc": [(0, 0.50)]}, "probes/sweep/001": {"val/acc": [(0, 0.51)]},
                            "probes/sweep/002": {"val/acc": [(0, 0.90)]}, "probes/sweep/003": {"val/acc": [(0, 0.91)]}})
    capsys.readouterr()

    assert naavik(["compare", f"launch:{launch.launch}", "--fetched", str(fetched), "--json"]) == 0
    outcome = json.loads(capsys.readouterr().out)["outcome"]
    assert outcome["tag"] == "val/acc" and outcome["higher_is_better"] is True
    scores = {tuple(each["experiments"]): each["score"] for each in outcome["configurations"] if each["experiments"]}
    slow = (launch.experiment("probes/sweep/000"), launch.experiment("probes/sweep/001"))
    fast = (launch.experiment("probes/sweep/002"), launch.experiment("probes/sweep/003"))
    assert scores[slow]["mean"] == pytest.approx(0.505) and scores[fast]["n"] == 2
    assert tuple(outcome["configurations"][outcome["best"]]["experiments"]) == fast and outcome["rivals"] == []
    (pair,) = outcome["pairs"]
    assert pair["verdict"] == BETTER and pair["differ"] == ["optimizer: optimizer.kwargs.lr"]
    assert tuple(outcome["configurations"][pair["better"]]["experiments"]) == fast
    (effect,) = outcome["effects"]
    assert effect["setting"] == "optimizer: optimizer.kwargs.lr"
    assert [(value["value"], value["wins"], value["clear"]) for value in effect["values"]] == [(0.001, 0, 0), (0.003, 1, 1)]

    assert naavik(["compare", f"launch:{launch.launch}", "--fetched", str(fetched), "--metric", "val/acc:min"]) == 0
    printed = capsys.readouterr().out
    assert "By val/acc" in printed and "lower is better" in printed
    assert "1 2 is clearly better than every other." in printed
    assert "0.001: better in 1 of 1 pair, 1 past the noise" in printed

    assert naavik(["compare", f"launch:{launch.launch}", "--fetched", str(fetched), "--metric", "val/f1"]) == 2
    assert "no run read here writes 'val/f1' (they write val/acc)" in capsys.readouterr().err


def test_naavik_compare_compares_configs_alone_when_no_run_is_here(tmp_path, capsys, monkeypatch):
    monkeypatch.setenv("XDG_STATE_HOME", str(tmp_path / "state"))
    launch = launched(tmp_path, receipts=default_receipts_dir())
    capsys.readouterr()

    assert naavik(["compare", f"launch:{launch.launch}", "--fetched", str(tmp_path / "none"), "--json"]) == 0
    assert "outcome" not in json.loads(capsys.readouterr().out)

    assert naavik(["compare", f"launch:{launch.launch}", "--fetched", str(tmp_path / "none")]) == 0
    said = capsys.readouterr()
    assert "By " not in said.out and "not here" in said.err


def test_the_launches_of_experiments_are_those_whose_receipts_are_here(two):
    first, second, _ = two

    found = launches_of([second.experiment("probes/sweep/000"), "experiment:20260101-000000-abcdef/probes/x/000"],
                        receipts_dir=first.receipts)

    assert [view.batch_id for view in found] == [second.launch]
