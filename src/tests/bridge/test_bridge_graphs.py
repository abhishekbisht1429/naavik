"""Graphs through the bridge (`/graphs/...`): the file-and-launch graph and
the launch graph, each node with its kind, its label and what is known of
it, and the graph's kinds and relations."""

from __future__ import annotations

import json
from pathlib import Path

import pytest

from naavik.config_files.new_files import new_campaign

SESSION = ("session_config: {rng_seed: 0, sessions_dir: runs, max_iterations: 2, device: cpu, "
           "components_package: naavik.components.builtin}\n")
SWEEP = "sweep-20261217T000001Z-000000000001"
PROBE = "probe-20261217T000002Z-000000000002"
GONE = "train-20261216T000000Z-000000000000"


@pytest.fixture
def repository(bridge_repository, tmp_path, monkeypatch):
    monkeypatch.setenv("XDG_STATE_HOME", str(tmp_path / "state"))
    root = bridge_repository
    (root / "naavik-project.yaml").write_text("code: {}\n")
    new_campaign(root, "vit")
    files = {"configs/a.yaml": SESSION, "missions/sweep.yaml": "jobs:\n  j:\n    recipes:\n      - config_file: configs/a.yaml\n",
             "campaigns/vit/sessions/small.yaml": SESSION}
    for name, text in files.items():
        (root / name).parent.mkdir(parents=True, exist_ok=True)
        (root / name).write_text(text)
    return root


def _launch(repository: Path, batch_id: str, manifest: str, *, minute: int, after: tuple[str, ...] = (),
            analyses: tuple[str, ...] = ()) -> None:
    from naavik.launcher.services.receipt import default_receipts_dir

    receipts = Path(default_receipts_dir())
    receipts.mkdir(parents=True, exist_ok=True)
    (receipts / f"{batch_id}.json").write_text(json.dumps({
        "batch_id": batch_id, "batch_dir": f"/scratch/{batch_id}", "status": "submitted", "nodes": {},
        "created": f"2026-12-17T09:{minute:02d}:00+00:00", "manifest": manifest, "repository": str(repository),
        "profile": "gpu-box", "after": [{"mission": name, "jobs": [f"{name}-job"]} for name in after],
        "source_missions": list(analyses)}))


def _nodes(graph: dict) -> dict[str, dict]:
    return {node["id"]: node for node in graph["nodes"]}


def _edges(graph: dict) -> set[tuple[str, str, str]]:
    return {(edge["source"], edge["target"], edge["relation"]) for edge in graph["edges"]}


def test_the_file_and_launch_graph_has_files_with_their_campaign_and_launches_with_their_file(api, repository):
    _launch(repository, SWEEP, "missions/sweep.yaml", minute=1)
    _launch(repository, PROBE, "missions/gone.yaml", minute=2, after=(SWEEP,))

    answer = api.get("/api/v1/graphs/file-and-launch")

    assert answer.status_code == 200, answer.text
    graph = answer.json()
    assert {"session", "mission", "missing", "launch", "missing_launch"} <= set(graph["kinds"])
    assert {"includes", "runs", "launched_from", "runs_after", "analyses"} <= set(graph["relations"])
    nodes = _nodes(graph)
    sweep = nodes["file:missions/sweep.yaml"]
    assert (sweep["kind"], sweep["label"]) == ("mission", "missions/sweep.yaml")
    assert sweep["data"]["type"] == "file" and sweep["data"]["campaign"] is None and sweep["data"]["shared"] is False
    assert nodes["file:campaigns/vit/sessions/small.yaml"]["data"]["campaign"] == "vit"
    assert nodes["file:missions/gone.yaml"]["kind"] == "missing"
    launch = nodes[f"launch:{SWEEP}"]
    assert (launch["kind"], launch["label"]) == ("launch", SWEEP)
    assert launch["data"]["type"] == "launch" and launch["data"]["mission"] == SWEEP
    assert launch["data"]["launched_with_host"] == "gpu-box"
    assert {(f"launch:{SWEEP}", "file:missions/sweep.yaml", "launched_from"),
            (f"launch:{PROBE}", "file:missions/gone.yaml", "launched_from"),
            (f"launch:{PROBE}", f"launch:{SWEEP}", "runs_after"),
            ("file:missions/sweep.yaml", "file:configs/a.yaml", "runs")} <= _edges(graph)
    assert graph["problems"] == []


def test_the_launch_graph_has_a_launch_not_here_with_nothing_known_of_it(api, repository):
    _launch(repository, SWEEP, "missions/sweep.yaml", minute=1)
    _launch(repository, PROBE, "missions/sweep.yaml", minute=2, after=(SWEEP,), analyses=(GONE,))

    answer = api.get("/api/v1/graphs/launches")

    assert answer.status_code == 200, answer.text
    graph = answer.json()
    assert graph["kinds"] == ["launch", "missing_launch"] and graph["relations"] == ["runs_after", "analyses", "trained_from"]
    assert [node["id"] for node in graph["nodes"]] == [PROBE, SWEEP, GONE]
    assert _nodes(graph)[GONE] == {"id": GONE, "kind": "missing_launch", "label": GONE, "data": None}
    assert _nodes(graph)[SWEEP]["data"]["mission"] == SWEEP
    assert _edges(graph) == {(PROBE, SWEEP, "runs_after"), (PROBE, GONE, "analyses")}


def test_a_file_node_says_its_subfolder_below_the_folder_of_its_kind(api, repository):
    for name in ("campaigns/vit/sessions/exp/fine_tuning/frozen.yaml",
                 "campaigns/vit/shared-components/exp/fine_tuning/optimizer.yaml"):
        (repository / name).parent.mkdir(parents=True, exist_ok=True)
        (repository / name).write_text(SESSION if "sessions" in name else "optimizer: {optimizer: {name: AdamW}}\n")
    nodes = _nodes(api.get("/api/v1/graphs/file-and-launch").json())
    subfolders = {node["label"]: node["data"]["subfolder"] for node in nodes.values() if node["data"]}
    assert subfolders["campaigns/vit/sessions/exp/fine_tuning/frozen.yaml"] == "exp/fine_tuning"
    assert subfolders["campaigns/vit/shared-components/exp/fine_tuning/optimizer.yaml"] == "exp/fine_tuning"
    assert subfolders["campaigns/vit/sessions/small.yaml"] == ""
    assert subfolders["configs/a.yaml"] == "" and subfolders["missions/sweep.yaml"] == ""


def test_the_file_and_launch_graph_has_the_experiments_of_its_launches(api, repository):
    from naavik.launcher.services.launch_states import record_observation
    from naavik.launcher.services.receipt import default_receipts_dir
    from naavik.launcher.services.status import Row

    _launch(repository, SWEEP, "campaigns/vit/sessions/small.yaml", minute=1)
    receipt = Path(default_receipts_dir()) / f"{SWEEP}.json"
    record_observation(receipt, json.loads(receipt.read_text()), rows=[Row("main/a/000", "lr=0.1", "running", "", live=True)])

    graph = api.get("/api/v1/graphs/file-and-launch").json()

    assert "experiment" in graph["kinds"] and "experiment_of" in graph["relations"]
    assert _nodes(graph)[f"experiment:{SWEEP}/main/a/000"] == {
        "id": f"experiment:{SWEEP}/main/a/000", "kind": "experiment", "label": "main/a/000",
        "data": {"type": "experiment", "launch": SWEEP, "campaign": "vit", "name": "main/a/000", "values": "lr=0.1",
                 "state": "running"}}
    assert (f"experiment:{SWEEP}/main/a/000", f"launch:{SWEEP}", "experiment_of") in _edges(graph)
