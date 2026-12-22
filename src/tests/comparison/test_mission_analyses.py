"""The analyses of a mission's checkpoints on its overview: each analysis
mission file that read them, what may be asked of it (a quantity with a
combination of its own settings), each configuration's values along
training, and the configurations scored by one of them (at the latest
checkpoint analysed or the best); a configuration not analysed is not
scored."""

from __future__ import annotations

import json

import pytest
import yaml

from naavik import events
from naavik.comparison.analysed import AnalysisAsked
from naavik.comparison.overview import mission_overview
from naavik.components.builtin.observability import SessionMetrics
from naavik.launcher.ports.targets import this_machine
from naavik.launcher.services.batches import load_receipts
from naavik.session.session_events import SESSION_EVENTS_FILE
from tests.comparison.launches import launched, recipe
from tests.comparison.test_mission_overview import LR, fetch

INTO = {"component": "trained_model", "path": ["model_checkpoint_path"]}
LR_ADDRESS = {"component": "optimizer", "path": ["optimizer", "kwargs", "lr"]}


def analysis_launch(receipts, root, trained, analyses, *, name="probe-1", file="probe.yaml"):
    """An analysis mission `name`, launched from `file`, that ran here at `root`, reading checkpoints of the
    launch `trained`: `analyses` [(its experiment, lr, checkpoint, depth, own seed, acc)]."""
    for index, (experiment, lr, checkpoint, depth, seed, acc) in enumerate(analyses):
        task_dir = root / "tasks" / "eval" / "probe" / f"{index:03d}"
        session_dir = task_dir / "sessions" / "session_20261201_120000"
        session_dir.mkdir(parents=True)
        path = f"/m/{trained.launch}/tasks/{experiment}/sessions/s/checkpoints/{checkpoint}"
        config = {"session_type": "analysis",
                  "session_config": {"rng_seed": seed, "sessions_dir": str(task_dir / "sessions"),
                                     "max_iterations": 1, "components_package": "my_project.components"},
                  "trained_model": {"model_checkpoint_path": path}, "probe": {"depth": depth}}
        (session_dir / "config.yaml").write_text(yaml.safe_dump(config), encoding="utf-8")
        (task_dir / "variant.json").write_text("[]")
        source = {"mission": trained.launch, "experiment": experiment, "checkpoint": path, "iteration": checkpoint,
                  "into": INTO, "variant": [{"address": LR_ADDRESS, "value": lr}]}
        (task_dir / "record.json").write_text(json.dumps({"exit_status": 0, "source": source,
                                                          "config_file": "configs/probe.yaml"}))
        with events.EventWriter(events.FileStore(session_dir / SESSION_EVENTS_FILE)) as writer:
            writer.emit(SessionMetrics(iteration=1, values={"acc": acc}))
    receipt = {"batch_id": name, "batch_dir": str(root), "status": "submitted", "nodes": {},
               **this_machine().receipt_fields(), "source_missions": [trained.launch], "manifest": file,
               "created": "2026-12-02T10:00:00+00:00"}
    (receipts / f"{name}.json").write_text(json.dumps(receipt))


@pytest.fixture
def receipts(tmp_path, monkeypatch):
    """This machine's receipts (where a launch is looked up by its id)."""
    from pathlib import Path

    from naavik.launcher.services.receipt import default_receipts_dir

    monkeypatch.setenv("XDG_STATE_HOME", str(tmp_path / "state"))
    Path(default_receipts_dir()).mkdir(parents=True, exist_ok=True)
    return Path(default_receipts_dir())


@pytest.fixture
def analysed_sweep(tmp_path, receipts):
    """A sweep of three learning rates whose runs wrote `val/acc`; an analysis mission read the first two's
    checkpoints 10 and 20 with probes of depth 1 and 2 (two seeds of its own at depth 1)."""
    sweep = launched(tmp_path, recipe("sweep", overrides=[], vary=[{**LR, "values": [0.001, 0.003, 0.01]}]),
                     receipts=receipts)
    from naavik.launcher.services.source_mission import FETCHED

    fetched = sweep.root / FETCHED
    fetch(fetched, sweep, {"probes/sweep/000": {"val/acc": [(0, 0.5), (20, 0.6)]},
                           "probes/sweep/001": {"val/acc": [(0, 0.5), (20, 0.9)]},
                           "probes/sweep/002": {"val/acc": [(0, 0.5), (20, 0.7)]}})
    slow, fast = "probes/sweep/000", "probes/sweep/001"
    analysis_launch(sweep.receipts, tmp_path / "here" / "probe-1", sweep, [
        (slow, 0.001, 10, 1, 0, 0.4), (slow, 0.001, 10, 1, 1, 0.6), (slow, 0.001, 20, 1, 0, 0.7),
        (slow, 0.001, 20, 1, 1, 0.7),
        (fast, 0.003, 10, 1, 0, 0.9), (fast, 0.003, 10, 1, 1, 0.9), (fast, 0.003, 20, 1, 0, 0.6),
        (fast, 0.003, 20, 1, 1, 0.6),
        (slow, 0.001, 20, 2, 0, 0.3), (fast, 0.003, 20, 2, 0, 0.8)])
    return sweep, fetched


def overview_of(sweep, fetched, **asked):
    views = load_receipts(str(sweep.receipts))
    return mission_overview([view for view in views if view.batch_id == sweep.launch], fetched=str(fetched),
                            defaults=None, analysing=views, **asked)


def test_the_analyses_of_a_missions_checkpoints_are_found_by_mission_file(analysed_sweep):
    sweep, fetched = analysed_sweep
    found = overview_of(sweep, fetched).analyses

    (mission,) = found.missions
    assert (mission.file, mission.launches, mission.here) == ("probe.yaml", ("probe-1",), ("probe-1",))
    assert mission.reads == (("probe-1", (sweep.launch,)),)
    entries = [(entry.quantity, dict(entry.settings), entry.configurations) for entry in found.entries]
    (depth,) = {name for entry in found.entries for name, _ in entry.settings}
    assert entries == [("acc", {depth: 1}, 2), ("acc", {depth: 2}, 2)]
    assert found.entries[0].role == "sample" and "mean" in found.entries[0].fields     # one iteration each


def test_each_configuration_analysed_has_its_values_along_training(analysed_sweep):
    sweep, fetched = analysed_sweep
    found = overview_of(sweep, fetched)
    graph = found.graph
    slow = graph.node_of(sweep.experiment("probes/sweep/000"))
    along = {(item.configuration, item.entry): item for item in found.analyses.analysed}

    first = along[(slow, 0)]
    assert [point.iteration for point in first.points] == [10, 20]
    assert first.points[0].value.mean == pytest.approx(0.5) and first.points[0].value.n == 2
    assert first.launches == ("probe-1",) and len(first.analyses) == 4
    assert [point.value.mean for point in along[(slow, 1)].points] == [pytest.approx(0.3)]
    not_analysed = graph.node_of(sweep.experiment("probes/sweep/002"))
    assert not any(item.configuration == not_analysed for item in found.analyses.analysed)


def test_the_configurations_are_scored_by_an_analysis_at_their_latest_checkpoint_or_best(analysed_sweep):
    sweep, fetched = analysed_sweep
    graph = overview_of(sweep, fetched).graph
    slow, fast, other = (graph.node_of(sweep.experiment(f"probes/sweep/{index:03d}")) for index in range(3))
    (depth,) = {name for entry in overview_of(sweep, fetched).analyses.entries for name, _ in entry.settings}

    latest = overview_of(sweep, fetched, analysis=AnalysisAsked("probe.yaml", "acc", {depth: 1}))
    assert latest.analysis is not None and latest.scored.outcome.tag == "acc"
    assert latest.scored.nodes[slow].score.mean == pytest.approx(0.7)
    assert latest.scored.nodes[fast].score.mean == pytest.approx(0.6)
    assert latest.scored.best == slow
    assert latest.scored.nodes[other].score is None and latest.scored.nodes[other].unread == 1
    assert latest.training_scored.best == fast                    # the runs' own outcome, kept apart

    best = overview_of(sweep, fetched, analysis=AnalysisAsked("probe.yaml", "acc", {depth: 1}, checkpoint="best"))
    assert best.scored.best == fast and best.scored.nodes[fast].score.mean == pytest.approx(0.9)

    lower = overview_of(sweep, fetched, analysis=AnalysisAsked("probe.yaml", "acc", {depth: 2},
                                                              higher_is_better=False))
    assert lower.scored.best == slow and lower.scored.nodes[slow].score.mean == pytest.approx(0.3)


def test_an_analysis_outcome_not_found_scores_by_the_runs_own(analysed_sweep):
    sweep, fetched = analysed_sweep
    found = overview_of(sweep, fetched, analysis=AnalysisAsked("probe.yaml", "nothing"))
    assert found.analysis is None and found.scored.outcome.tag == "val/acc"
    with pytest.raises(ValueError):
        AnalysisAsked("probe.yaml", "acc", checkpoint="first")


def test_an_analysis_mission_not_here_is_named_to_fetch(tmp_path, receipts):
    sweep = launched(tmp_path, recipe("sweep", overrides=[], vary=[{**LR, "values": [0.001, 0.003]}]),
                     receipts=receipts)
    elsewhere = {"batch_id": "probe-2", "batch_dir": "/far/probe-2", "status": "submitted", "nodes": {},
                 "ssh_host": "far", "source_missions": [sweep.launch], "manifest": "probe.yaml",
                 "created": "2026-12-02T10:00:00+00:00"}
    (sweep.receipts / "probe-2.json").write_text(json.dumps(elsewhere))

    found = overview_of(sweep, tmp_path / "fetched").analyses
    (mission,) = found.missions
    assert (mission.file, mission.launches, mission.here) == ("probe.yaml", ("probe-2",), ())
    assert found.entries == ()


def test_the_bridge_scores_a_missions_overview_by_an_outcome_from_analyses(analysed_sweep):
    pytest.importorskip("fastapi")
    from fastapi.testclient import TestClient

    from naavik.bridge.api import BridgeSettings, create_app
    from naavik.bridge.api.auth import new_token

    sweep, _ = analysed_sweep
    token = new_token()
    api = TestClient(create_app(BridgeSettings(repository=sweep.root), token=token, port=8790),
                     base_url="http://127.0.0.1:8790", headers={"Authorization": f"Bearer {token}"})

    own = api.get("/api/v1/missions/overview", params={"file": "batch.yaml"}).json()
    assert own["analysis"] is None and own["outcome"]["tag"] == "val/acc"
    (mission,) = own["analyses"]
    assert mission["file"] == "probe.yaml" and mission["reads"] == {"probe-1": [sweep.launch]}
    first, second = own["analysis_entries"]
    assert (first["quantity"], first["configurations"]) == ("acc", 2)
    by_name = {item["name"]: item["configuration"] for item in own["experiments"]}
    slow, fast = by_name["probes/sweep/000"], by_name["probes/sweep/001"]
    curve = next(item for item in own["analysed"] if (item["configuration"], item["entry"]) == (slow, 0))
    assert [(point["iteration"], point["value"]["n"]) for point in curve["points"]] == [(10, 2), (20, 2)]
    assert own["best"] == fast and own["training_scores"][fast]["mean"] == pytest.approx(0.7)   # its last 5

    answered = api.get("/api/v1/missions/overview", params={
        "file": "batch.yaml", "analysis": "probe.yaml", "quantity": "acc", "own": json.dumps(first["settings"])})
    assert answered.status_code == 200, answered.text
    scored = answered.json()
    assert scored["analysis"]["entry"] == 0 and scored["analysis"]["checkpoint"] == "latest"
    assert scored["best"] == slow and scored["configurations"][slow]["score"]["mean"] == pytest.approx(0.7)
    assert scored["training_scores"][fast]["mean"] == pytest.approx(0.7)

    best = api.get("/api/v1/missions/overview", params={
        "file": "batch.yaml", "analysis": "probe.yaml", "quantity": "acc:max", "own": json.dumps(first["settings"]),
        "checkpoint": "best"}).json()
    assert best["best"] == fast

    for refused in ({"quantity": None}, {"own": "[1]"}, {"checkpoint": "first"}):
        params = {"file": "batch.yaml", "analysis": "probe.yaml", "quantity": "acc", **refused}
        assert api.get("/api/v1/missions/overview",
                       params={key: value for key, value in params.items() if value is not None}).status_code == 422
