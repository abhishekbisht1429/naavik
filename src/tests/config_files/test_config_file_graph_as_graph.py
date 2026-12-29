"""The config file graph as a `naavik.graphs.Graph`: a node per file, an
edge per reference, a reference of the wrong kind of file an edge as well
as a problem."""

from __future__ import annotations

import subprocess

from naavik.config_files.graph import read_config_file_graph
from naavik.graphs import Direction, reachable
from naavik.launcher.config.config_file_kinds import REPOSITORY_KINDS

SETTINGS = "session_config: {rng_seed: 0, sessions_dir: runs, components_package: p, max_iterations: 1}\n"


def test_each_file_is_a_node_and_each_reference_an_edge(tmp_path):
    root = tmp_path / "repository"
    subprocess.run(["git", "init", "-q", str(root)], check=True)
    files = {"small.yaml": "includes: [optimizer.yaml]\n" + SETTINGS, "optimizer.yaml": "lr: 0.1\n",
             "missions/sweep.yaml": "jobs:\n  j:\n    recipes:\n      - config_file: small.yaml\n"
                                    "      - config_file: optimizer.yaml\n      - config_file: gone.yaml\n"}
    for name, text in files.items():
        (root / name).parent.mkdir(parents=True, exist_ok=True)
        (root / name).write_text(text)
    files_graph = read_config_file_graph(root, REPOSITORY_KINDS)

    graph = files_graph.as_graph()

    assert [(node.id, node.kind) for node in graph.nodes] == [(item.path, item.kind) for item in files_graph.files]
    assert graph.node("small.yaml").data is files_graph.file("small.yaml")
    assert [edge.data for edge in graph.edges] == list(files_graph.references)
    assert [(edge.target, edge.relation) for edge in graph.out_edges("missions/sweep.yaml")] == [
        ("small.yaml", "runs"), ("optimizer.yaml", "runs"), ("gone.yaml", "runs")]
    assert graph.node("gone.yaml").kind == "missing"
    assert any("which is a fragment, not a session" in problem.message for problem in files_graph.problems)
    assert reachable(graph, "optimizer.yaml", direction=Direction.IN) == ("missions/sweep.yaml", "small.yaml")
    assert files_graph.as_graph() is graph
