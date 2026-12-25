"""What is picked to compare, read off the file-and-launch graph (`comparison.picks`): a config file stands for
the experiments under it, and how two picks are related is said by the graph."""

from __future__ import annotations

import pytest
import yaml

from naavik.comparison import ComparisonError, experiments_of
from naavik.comparison.picks import (
    APART, EXPERIMENT, HOLDS, INCLUDED_FILE, LAUNCH, MISSION_FILE, OVERLAP, SAME, SESSION_FILE, SIDE_BY_SIDE, STAGE,
    TAG, UNDER, Pick, checkout_graph, configs_of, lineage, picked, related)
from naavik.graphs import Edge, Graph, Node, Relation, Schema
from tests.comparison.launches import launched, recipe, session

LR = {"component": "optimizer", "path": "optimizer.kwargs.lr"}


# -- a checkout's files as picks -------------------------------------------------------------


def sweep(name: str = "sweep", **more) -> dict:
    return recipe(name, overrides=[], vary=[{**LR, "values": [0.001, 0.0001]}], **more)


@pytest.fixture
def twice(tmp_path):
    """One mission file launched twice, and its checkout's graph."""
    first = launched(tmp_path, sweep())
    second = launched(tmp_path, sweep(), root=first.root, files={"notes.txt": "again"})
    return first, second, checkout_graph(first.root, receipts_dir=first.receipts)


def names(experiments) -> list[str]:
    return sorted(experiment.split(":", 1)[1].split("-", 2)[-1] for experiment in experiments)


def test_a_mission_file_stands_for_the_experiments_of_every_launch_made_from_it(twice):
    first, second, graph = twice

    pick = picked("file:batch.yaml", graph, root=first.root, receipts_dir=first.receipts)

    assert (pick.kind, pick.nodes, pick.path) == (MISSION_FILE, ("file:batch.yaml",), "batch.yaml")
    assert set(pick.experiments) == {launch.experiment(f"probes/sweep/00{index}")
                                     for launch in (first, second) for index in (0, 1)}


def test_a_session_file_stands_for_the_experiments_that_ran_it_not_for_all_its_missions_ran(tmp_path):
    other = session()
    other["sessions"][0]["session_config"]["max_iterations"] = 7
    launch = launched(tmp_path, sweep(), sweep("wide", config="configs/other.yaml"),
                      files={"configs/other.yaml": yaml.safe_dump(other)})
    graph = checkout_graph(launch.root, receipts_dir=launch.receipts)

    mission = picked("file:batch.yaml", graph, root=launch.root, receipts_dir=launch.receipts)
    train = picked("file:configs/train.yaml", graph, root=launch.root, receipts_dir=launch.receipts)
    wide = picked("file:configs/other.yaml", graph, root=launch.root, receipts_dir=launch.receipts)

    assert (train.kind, wide.kind) == (SESSION_FILE, SESSION_FILE)
    assert len(mission.experiments) == 4
    assert set(train.experiments) == {launch.experiment("probes/sweep/000"), launch.experiment("probes/sweep/001")}
    assert set(wide.experiments) == {launch.experiment("probes/wide/000"), launch.experiment("probes/wide/001")}
    # A file both sessions include stands for the experiments of both.
    data = picked("file:configs/data.yaml", graph, root=launch.root, receipts_dir=launch.receipts)
    assert (data.kind, set(data.experiments)) == (INCLUDED_FILE, set(mission.experiments))


def test_a_session_file_still_stands_for_what_ran_it_when_its_mission_file_has_stopped_running_it(tmp_path):
    other = session()
    other["sessions"][0]["session_config"]["max_iterations"] = 7
    files = {"configs/other.yaml": yaml.safe_dump(other)}
    both = launched(tmp_path, sweep(), sweep("wide", config="configs/other.yaml"), files=files)
    # The mission file is launched again with the one recipe: as it is now, it runs configs/train.yaml alone.
    one = launched(tmp_path, sweep(), root=both.root, files={**files, "notes.txt": "again"})
    graph = checkout_graph(both.root, receipts_dir=both.receipts)

    wide = picked("file:configs/other.yaml", graph, root=both.root, receipts_dir=both.receipts)
    train = picked("file:configs/train.yaml", graph, root=both.root, receipts_dir=both.receipts)

    assert set(wide.experiments) == {both.experiment("probes/wide/000"), both.experiment("probes/wide/001")}
    assert set(train.experiments) == {launch.experiment(f"probes/sweep/00{index}")
                                      for launch in (both, one) for index in (0, 1)}
    # The file both include stands for the experiments of both.
    data = picked("file:configs/data.yaml", graph, root=both.root, receipts_dir=both.receipts)
    assert set(data.experiments) == set(wide.experiments) | set(train.experiments)
    # Related by what each ran: both under the mission file launched, and the file both session files include.
    ran = {experiment: config.session_file
           for experiment, config in configs_of(data.experiments, receipts_dir=both.receipts).items()}
    assert related(graph, wide, train, ran).shared == ("file:batch.yaml", "file:configs/data.yaml")


def test_a_tag_stands_for_what_it_selects_and_its_nodes_are_what_it_is_on(twice):
    from naavik import tags

    first, second, graph = twice
    tags.add(first.root, "keep", [f"launch:{first.launch}", second.experiment("probes/sweep/000")], graph=graph)

    pick = picked("tag:keep", graph, root=first.root, receipts_dir=first.receipts)

    assert (pick.kind, set(pick.nodes)) == (TAG, {f"launch:{first.launch}", second.experiment("probes/sweep/000")})
    assert set(pick.experiments) == {first.experiment("probes/sweep/000"), first.experiment("probes/sweep/001"),
                                     second.experiment("probes/sweep/000")}
    # The tagged launch is all inside the tag: one under the other.
    launch = picked(f"launch:{first.launch}", graph, receipts_dir=first.receipts)
    assert related(graph, launch, pick).kind == UNDER


def test_a_file_is_a_target_wherever_targets_are_named(twice):
    first, second, graph = twice

    assert set(experiments_of(["file:batch.yaml"], root=first.root, receipts_dir=first.receipts)) == set(
        experiments_of([f"launch:{first.launch}", f"launch:{second.launch}"], receipts_dir=first.receipts))
    # Named with a launch of it, each experiment is there once.
    both = experiments_of([f"launch:{first.launch}", "file:batch.yaml"], root=first.root, receipts_dir=first.receipts,
                          graph=graph)
    assert len(both) == len(set(both)) == 4


@pytest.mark.parametrize("target, said", [
    ("file:configs/none.yaml", "names no config file"), ("file:naavik-project.yaml", "names no config file")])
def test_a_file_that_is_no_config_file_of_the_checkout_is_refused(twice, target, said):
    first, _, graph = twice

    with pytest.raises(ComparisonError, match=said):
        picked(target, graph, root=first.root, receipts_dir=first.receipts)


def test_an_experiment_hangs_under_its_launch_its_mission_file_its_session_file_and_what_that_includes(twice):
    first, _, graph = twice

    assert lineage(graph, first.experiment("probes/sweep/000"), "configs/train.yaml") == (
        f"launch:{first.launch}", "file:batch.yaml", "file:configs/train.yaml", "file:configs/data.yaml")


def test_launches_of_one_mission_file_are_side_by_side_under_it(twice):
    first, second, graph = twice
    one, other = (picked(f"launch:{launch.launch}", graph, receipts_dir=first.receipts) for launch in (first, second))

    found = related(graph, one, other)

    assert (one.kind, found.kind) == (LAUNCH, SIDE_BY_SIDE)
    # The nearest thing both hang under first: the mission file, then the session file and what it includes.
    assert found.shared[0] == "file:batch.yaml"
    # Two experiments of one launch are side by side under that launch.
    a, b = (picked(first.experiment(f"probes/sweep/00{index}"), graph, receipts_dir=first.receipts) for index in (0, 1))
    assert (a.kind, related(graph, a, b).shared[0]) == (EXPERIMENT, f"launch:{first.launch}")


def test_a_run_and_the_launch_or_file_it_is_of_are_one_under_the_other(twice):
    first, _, graph = twice
    run = picked(first.experiment("probes/sweep/001"), graph, receipts_dir=first.receipts)
    launch = picked(f"launch:{first.launch}", graph, receipts_dir=first.receipts)
    file = picked("file:configs/train.yaml", graph, root=first.root, receipts_dir=first.receipts)

    assert related(graph, run, launch).kind == UNDER
    assert related(graph, launch, run).kind == HOLDS
    assert related(graph, run, file).common == run.experiments
    assert related(graph, launch, file).kind == UNDER
    assert related(graph, launch, launch).kind == SAME


# -- how picks are related, on a graph drawn by hand ------------------------------------------

KINDS = ("mission", "session", "fragment", "launch", "experiment")
FILES = ("mission", "session", "fragment")
SCHEMA = Schema(KINDS, (
    Relation("experiment_of", sources=("experiment",), targets=("launch",)),
    Relation("launched_from", sources=("launch",), targets=FILES),
    Relation("runs", sources=("mission",), targets=("session",)),
    Relation("includes", sources=FILES, targets=FILES),
    Relation("trained_from", sources=("launch",), targets=("launch",)),
    Relation("analyses", sources=("launch",), targets=("launch",)),
    Relation("runs_after", sources=("launch",), targets=("launch",)),
))


def drawn(*edges: tuple[str, str, str]) -> Graph:
    """A graph of the edges given (source, relation, target), each node's kind read off its id."""
    def kind(node: str) -> str:
        namespace, _, name = node.partition(":")
        return namespace if namespace != "file" else (
            "mission" if name.startswith("missions/") else "fragment" if name.startswith("parts/") else "session")

    nodes = dict.fromkeys(node for source, _, target in edges for node in (source, target))
    return Graph(SCHEMA, tuple(Node(node, kind(node)) for node in nodes),
                 tuple(Edge(source, target, relation) for source, relation, target in edges))


def launch_of(graph: Graph, launch: str) -> Pick:
    experiments = tuple(edge.source for edge in graph.in_edges(f"launch:{launch}", ["experiment_of"]))
    return Pick(f"launch:{launch}", LAUNCH, (f"launch:{launch}",), experiments)


def a_launch(launch: str, mission: str, session_file: str, *experiments: str) -> list[tuple[str, str, str]]:
    return [*((f"experiment:{launch}/{name}", "experiment_of", f"launch:{launch}") for name in experiments),
            (f"launch:{launch}", "launched_from", f"file:{mission}"), (f"file:{mission}", "runs", f"file:{session_file}")]


def test_a_launch_trained_from_another_is_a_stage_after_it_whichever_is_named_first():
    graph = drawn(*a_launch("base", "missions/base.yaml", "configs/base.yaml", "a/x/000"),
                  *a_launch("tuned", "missions/tune.yaml", "configs/tune.yaml", "a/y/000"),
                  ("launch:tuned", "trained_from", "launch:base"))
    base, tuned = launch_of(graph, "base"), launch_of(graph, "tuned")

    forward, backward = related(graph, tuned, base), related(graph, base, tuned)

    assert (forward.kind, backward.kind) == (STAGE, STAGE)
    (stage,) = forward.stages
    assert (stage.relation, stage.source, stage.target, stage.forward) == ("trained_from", "launch:tuned", "launch:base", True)
    assert backward.stages[0].forward is False


def test_a_launch_that_analyses_another_is_a_stage_of_it():
    graph = drawn(*a_launch("trained", "missions/train.yaml", "configs/train.yaml", "a/x/000"),
                  *a_launch("probed", "missions/probe.yaml", "configs/probe.yaml", "eval/p/000"),
                  ("launch:probed", "analyses", "launch:trained"))

    found = related(graph, launch_of(graph, "trained"), launch_of(graph, "probed"))

    assert [(stage.relation, stage.source, stage.forward) for stage in found.stages] == [
        ("analyses", "launch:probed", False)]


def test_a_launch_only_run_after_another_is_no_stage_of_it():
    graph = drawn(*a_launch("early", "missions/one.yaml", "configs/one.yaml", "a/x/000"),
                  *a_launch("late", "missions/two.yaml", "configs/two.yaml", "a/y/000"),
                  ("launch:late", "runs_after", "launch:early"))

    assert related(graph, launch_of(graph, "late"), launch_of(graph, "early")).kind == APART


def test_launches_of_missions_that_run_one_session_file_are_side_by_side_under_that_file():
    graph = drawn(*a_launch("one", "missions/one.yaml", "configs/train.yaml", "a/x/000"),
                  *a_launch("two", "missions/two.yaml", "configs/train.yaml", "a/y/000"),
                  ("file:configs/train.yaml", "includes", "file:parts/data.yaml"))

    ran = {"experiment:one/a/x/000": "configs/train.yaml", "experiment:two/a/y/000": "configs/train.yaml"}

    found = related(graph, launch_of(graph, "one"), launch_of(graph, "two"), ran)

    assert (found.kind, found.shared) == (SIDE_BY_SIDE, ("file:configs/train.yaml", "file:parts/data.yaml"))
    # What each ran not known: nothing is guessed from the mission files as they are now.
    assert related(graph, launch_of(graph, "one"), launch_of(graph, "two")).kind == APART


def test_session_files_nobody_ran_are_side_by_side_under_what_both_include_or_apart():
    graph = drawn(("file:configs/a.yaml", "includes", "file:parts/data.yaml"),
                  ("file:configs/b.yaml", "includes", "file:parts/data.yaml"),
                  ("file:configs/c.yaml", "includes", "file:parts/other.yaml"))
    a, b, c = (Pick(f"file:configs/{name}.yaml", SESSION_FILE, (f"file:configs/{name}.yaml",), ()) for name in "abc")

    assert related(graph, a, b) == related(graph, b, a)
    assert related(graph, a, a).kind == SAME
    assert (related(graph, a, b).kind, related(graph, a, b).shared) == (SIDE_BY_SIDE, ("file:parts/data.yaml",))
    assert related(graph, a, c).kind == APART


def test_picks_that_share_some_runs_overlap_and_say_which():
    graph = drawn(*a_launch("one", "missions/one.yaml", "configs/train.yaml", "a/x/000", "a/x/001", "a/x/002"))
    low = Pick("tag:low", "tag", (), ("experiment:one/a/x/000", "experiment:one/a/x/001"))
    high = Pick("tag:high", "tag", (), ("experiment:one/a/x/001", "experiment:one/a/x/002"))

    found = related(graph, low, high)

    assert (found.kind, found.common) == (OVERLAP, ("experiment:one/a/x/001",))
