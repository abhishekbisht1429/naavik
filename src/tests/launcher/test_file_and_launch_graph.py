"""The launch graph (launches and how they follow each other, from the
receipts here) and the file-and-launch graph (a repository's config files,
its launches and the file each was launched from, as it is now), with what
depends on a file or a launch."""

from __future__ import annotations

import json
import subprocess
from datetime import datetime, timedelta, timezone
from pathlib import Path

import pytest

from naavik.config_files.graph import read_config_file_graph
from naavik.config_files.moves import rename_file
from naavik.config_files.versions import History
from naavik.graphs import GraphError
from naavik.launcher.actions.file_and_launch_graph import (
    dependents, experiment_node, file_and_launch_graph, file_node, launch_node, with_experiments)
from naavik.launcher.actions.missions import mission_chain
from naavik.launcher.config.config_file_kinds import REPOSITORY_KINDS
from naavik.launcher.services.batches import BatchView, fill_last_observations, load_receipts
from naavik.launcher.services.launch_graph import launch_graph, launch_id

SETTINGS = "session_config: {rng_seed: 0, sessions_dir: runs, components_package: p, max_iterations: 1}\n"
MISSION = "jobs:\n  main:\n    recipes:\n      - config_file: configs/small.yaml\n"


@pytest.fixture
def repository(tmp_path, monkeypatch):
    monkeypatch.setenv("XDG_STATE_HOME", str(tmp_path / "state"))
    root = tmp_path / "repository"
    subprocess.run(["git", "init", "-q", str(root)], check=True)
    files = {"configs/small.yaml": "includes: [optimizer.yaml]\n" + SETTINGS, "configs/optimizer.yaml": "lr: 0.1\n",
             "missions/sweep.yaml": MISSION}
    for name, text in files.items():
        (root / name).parent.mkdir(parents=True, exist_ok=True)
        (root / name).write_text(text)
    return root


@pytest.fixture
def receipts(tmp_path):
    folder = tmp_path / "receipts"
    folder.mkdir()
    return folder


def _launch(receipts: Path, repository: Path | None, batch_id: str, path: str | None, *, minutes_ago: int,
            after: tuple[str, ...] = (), analyses: tuple[str, ...] = ()) -> None:
    created = datetime.now(timezone.utc) - timedelta(minutes=minutes_ago)
    receipt = {"batch_id": batch_id, "batch_dir": f"/runs/{batch_id}", "status": "submitted", "nodes": {},
               "created": created.isoformat(), "after": [{"mission": name, "jobs": [f"{name}-job"]} for name in after],
               "source_missions": list(analyses),
               **({"manifest": path} if path else {}), **({"repository": str(repository)} if repository else {})}
    (receipts / f"{batch_id}.json").write_text(json.dumps(receipt))


def _graph(repository: Path, receipts: Path):
    return file_and_launch_graph(repository, read_config_file_graph(repository, REPOSITORY_KINDS),
                                 load_receipts(str(receipts)))


# -- the launch graph ------------------------------------------------------------------------------------------


def test_the_launch_graph_joins_launches_run_after_and_analysing_others(receipts):
    _launch(receipts, None, "train", None, minutes_ago=30)
    _launch(receipts, None, "more", None, minutes_ago=20, after=("train",))
    _launch(receipts, None, "probe", None, minutes_ago=10, after=("more",), analyses=("train", "gone"))

    graph = launch_graph(load_receipts(str(receipts)))

    assert [(node.id, node.kind) for node in graph.nodes] == [
        ("probe", "launch"), ("more", "launch"), ("train", "launch"), ("gone", "missing_launch")]
    assert graph.node("probe").data.batch_id == "probe" and graph.node("gone").data is None
    assert [(edge.target, edge.relation, edge.data) for edge in graph.out_edges("probe")] == [
        ("more", "runs_after", ("more-job",)), ("train", "analyses", None), ("gone", "analyses", None)]


def test_a_launch_has_its_receipts_name_and_only_a_receipt_here_is_in_the_launch_graph(receipts):
    _launch(receipts, None, "train", None, minutes_ago=1)
    view = load_receipts(str(receipts))[0]
    assert launch_id(view) == "train"
    with pytest.raises(GraphError, match="the launch train has no receipt on this machine"):
        launch_graph([BatchView(view.receipt, "cluster")])


def test_the_missions_run_after_a_launch_are_read_from_the_launch_graph(receipts):
    _launch(receipts, None, "train", None, minutes_ago=30)
    _launch(receipts, None, "more", None, minutes_ago=20, after=("train",))
    _launch(receipts, None, "again", None, minutes_ago=10, after=("train", "more"))

    chain = mission_chain("train", receipts_dir=receipts)
    assert (chain.mission, chain.after, chain.runs_after_it) == ("train", (), ("again", "more"))
    chain = mission_chain(str(receipts / "again.json"))
    assert [(item.mission, item.jobs) for item in chain.after] == [("train", ("train-job",)), ("more", ("more-job",))]
    assert chain.runs_after_it == ()


# -- the file-and-launch graph ---------------------------------------------------------------------------------


def test_files_and_launches_are_one_graph_each_launch_joined_to_the_file_it_was_launched_from(repository, receipts):
    _launch(receipts, repository, "sweep-1", "missions/sweep.yaml", minutes_ago=10)

    graph = _graph(repository, receipts)

    assert file_node("missions/sweep.yaml") in graph and graph.node(launch_node("sweep-1")).kind == "launch"
    assert [(edge.target, edge.relation) for edge in graph.out_edges(launch_node("sweep-1"))] == [
        (file_node("missions/sweep.yaml"), "launched_from")]
    assert graph.out_edges(file_node("missions/sweep.yaml")) == graph.out_edges(file_node("missions/sweep.yaml"),
                                                                                ["runs"])


def test_a_launch_is_joined_to_its_file_where_it_is_now(repository, receipts):
    _launch(receipts, repository, "sweep-1", "missions/sweep.yaml", minutes_ago=10)
    rename_file(repository, "missions/sweep.yaml", "grid", history=History("editor"))

    graph = _graph(repository, receipts)

    assert [edge.target for edge in graph.out_edges(launch_node("sweep-1"))] == [file_node("missions/grid.yaml")]
    assert file_node("missions/sweep.yaml") not in graph


def test_a_file_launched_from_that_is_gone_or_no_config_file_is_a_node_of_its_own(repository, receipts):
    _launch(receipts, repository, "old-1", "missions/old.yaml", minutes_ago=10)
    (repository / "notes.txt").write_text("not yaml\n")
    _launch(receipts, repository, "notes-1", "notes.txt", minutes_ago=5)
    _launch(receipts, repository, "quick-1", None, minutes_ago=1)

    graph = _graph(repository, receipts)

    gone, other = graph.node(file_node("missions/old.yaml")), graph.node(file_node("notes.txt"))
    assert (gone.kind, gone.data.problem) == ("missing", "no such file (launches were made from missions/old.yaml)")
    assert (other.kind, other.data.problem) == ("other", "notes.txt was launched, and is not a config file of the "
                                                         "repository")
    assert graph.out_edges(launch_node("quick-1")) == ()


def test_another_repositorys_launch_is_in_the_graph_only_when_one_of_its_launches_follows_it(repository, receipts,
                                                                                               tmp_path):
    elsewhere = tmp_path / "elsewhere"
    _launch(receipts, elsewhere, "theirs", "missions/x.yaml", minutes_ago=30)
    _launch(receipts, elsewhere, "unrelated", "missions/x.yaml", minutes_ago=25)
    _launch(receipts, repository, "probe", "missions/sweep.yaml", minutes_ago=10, analyses=("theirs",))

    graph = _graph(repository, receipts)

    assert launch_node("theirs") in graph and launch_node("unrelated") not in graph
    assert graph.out_edges(launch_node("theirs")) == ()
    assert file_node("missions/x.yaml") not in graph


def test_what_depends_on_a_file_is_what_includes_runs_or_was_launched_from_it_and_what_follows_those(repository,
                                                                                                    receipts):
    _launch(receipts, repository, "sweep-1", "missions/sweep.yaml", minutes_ago=30)
    _launch(receipts, repository, "sweep-2", "missions/sweep.yaml", minutes_ago=20, after=("sweep-1",))
    _launch(receipts, repository, "probe", "missions/sweep.yaml", minutes_ago=10, analyses=("sweep-1",))

    graph = _graph(repository, receipts)

    assert dependents(graph, file_node("configs/optimizer.yaml")) == (
        file_node("configs/small.yaml"), file_node("missions/sweep.yaml"),
        launch_node("probe"), launch_node("sweep-2"), launch_node("sweep-1"))
    assert dependents(graph, launch_node("sweep-1")) == (launch_node("probe"), launch_node("sweep-2"))
    assert dependents(graph, launch_node("probe")) == ()


# -- the experiments of its launches ---------------------------------------------------------------------------


def _with_experiments(receipts: Path, batch_id: str, *, recorded: tuple[str, ...] = (), observed: tuple = (),
                      nodes: dict | None = None) -> None:
    from naavik.launcher.services.launch_states import record_observation
    from naavik.launcher.services.status import Row

    path = receipts / f"{batch_id}.json"
    receipt = json.loads(path.read_text()) | {"nodes": nodes or {}}
    if recorded:
        receipt["experiment_sessions"] = {"base": {}, "changes": {name: [] for name in recorded}}
    path.write_text(json.dumps(receipt))
    if observed:
        record_observation(path, receipt, rows=[Row(*row) for row in observed])


def _observed_views(receipts: Path) -> list[BatchView]:
    views = load_receipts(str(receipts))
    fill_last_observations(views)
    return views


def test_the_shown_graph_has_each_launch_s_experiments_as_last_observed(repository, receipts):
    _launch(receipts, repository, "sweep-1", "missions/sweep.yaml", minutes_ago=20)
    _with_experiments(receipts, "sweep-1", recorded=("main/a/000", "main/a/001", "main/a/002"), nodes={
        "setup": {"status": "submitted"}, "group-main": {"status": "submitted"}},
        observed=(("setup", "", "completed", ""), ("main/a/000", "lr=0.1", "running", ""), ("main/a/001", "lr=0.2", "failed", "")))
    _launch(receipts, repository, "sweep-2", "missions/sweep.yaml", minutes_ago=10)
    graph = file_and_launch_graph(repository, read_config_file_graph(repository, REPOSITORY_KINDS), _observed_views(receipts))

    shown = with_experiments(graph)

    assert {node.id: (node.data.launch, node.data.values, node.data.state) for node in shown.of_kind("experiment")} == {
        experiment_node("sweep-1", "main/a/000"): ("sweep-1", "lr=0.1", "running"),
        experiment_node("sweep-1", "main/a/001"): ("sweep-1", "lr=0.2", "failed"),
        # Recorded, and not observed yet. A setup step is no experiment, and a launch none is known of stays alone.
        experiment_node("sweep-1", "main/a/002"): ("sweep-1", "", None)}
    assert {(edge.target, edge.relation) for node in shown.of_kind("experiment") for edge in shown.out_edges(node.id)} == {
        (launch_node("sweep-1"), "experiment_of")}
    assert shown.nodes[:len(graph.nodes)] == graph.nodes and shown.edges[:len(graph.edges)] == graph.edges


def test_a_group_whose_experiments_were_not_seen_is_no_experiment(repository, receipts):
    _launch(receipts, repository, "sweep-1", "missions/sweep.yaml", minutes_ago=20)
    _with_experiments(receipts, "sweep-1", nodes={"group-main": {"status": "submitted"}},
                      observed=(("group-main", "", "queued", "no experiment table"),))
    graph = file_and_launch_graph(repository, read_config_file_graph(repository, REPOSITORY_KINDS), _observed_views(receipts))

    assert with_experiments(graph).of_kind("experiment") == ()


def test_nothing_depends_on_a_launch_for_its_experiments(repository, receipts):
    """Deletion asks this graph: a launch's experiments go with it, and keep nothing back."""
    _launch(receipts, repository, "sweep-1", "missions/sweep.yaml", minutes_ago=20)
    _with_experiments(receipts, "sweep-1", recorded=("main/a/000",))

    assert dependents(_graph(repository, receipts), launch_node("sweep-1")) == ()
