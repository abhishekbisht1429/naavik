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
from naavik.comparison.analysed import AnalysisAsked, analysis_graph, analysis_overview
from naavik.comparison.overview import configuration_graph, mission_overview
from naavik.components.builtin.observability import SessionMetrics
from naavik.launcher.ports.targets import this_machine
from naavik.launcher.services.batches import load_receipts
from naavik.quantities import SessionQuantitiesDeclared
from naavik.session.session_events import SESSION_EVENTS_FILE
from tests.comparison.launches import launched, recipe, session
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
            writer.emit(SessionQuantitiesDeclared(quantities={"acc": {"combine": "mean"}}))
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


def test_each_configuration_analysed_has_the_score_its_entry_would_give_it(analysed_sweep):
    sweep, fetched = analysed_sweep
    (depth,) = {name for entry in overview_of(sweep, fetched).analyses.entries for name, _ in entry.settings}

    for checkpoint in ("latest", "best"):
        for entry, own in enumerate(({depth: 1}, {depth: 2})):
            found = overview_of(sweep, fetched, analysis=AnalysisAsked("probe.yaml", "acc", own, checkpoint=checkpoint))
            mine = {item.configuration: item for item in found.analyses.analysed if item.entry == entry}
            assert {node: item.score for node, item in mine.items()} == {
                node: score.score for node, score in enumerate(found.scored.nodes) if score.score is not None}
            assert sorted(mine, key=lambda node: mine[node].rank) == list(found.scored.ranking)
    # At its best checkpoint, 10; whatever scores the page, the others by what is asked of the analyses.
    fast = found.graph.node_of(sweep.experiment("probes/sweep/001"))
    by_first = {item.configuration: item for item in found.analyses.analysed if item.entry == 0}
    assert (by_first[fast].iteration, by_first[fast].rank) == (10, 1)
    # Asked of none: each entry's at the latest checkpoint.
    unasked = {(item.configuration, item.entry): item for item in overview_of(sweep, fetched).analyses.analysed}
    assert (unasked[(fast, 0)].score.mean, unasked[(fast, 0)].iteration) == (pytest.approx(0.6), 20)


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


def test_scored_by_an_analysis_each_run_says_the_checkpoint_its_value_is_of(analysed_sweep):
    pytest.importorskip("fastapi")
    from fastapi.testclient import TestClient

    from naavik.bridge.api import BridgeSettings, create_app
    from naavik.bridge.api.auth import new_token

    sweep, _ = analysed_sweep
    token = new_token()
    api = TestClient(create_app(BridgeSettings(repository=sweep.root), token=token, port=8790),
                     base_url="http://127.0.0.1:8790", headers={"Authorization": f"Bearer {token}"})
    first = api.get("/api/v1/missions/overview", params={"file": "batch.yaml"}).json()["analysis_entries"][0]

    def read(checkpoint):
        answered = api.get("/api/v1/missions/overview", params={
            "file": "batch.yaml", "analysis": "probe.yaml", "quantity": "acc", "own": json.dumps(first["settings"]),
            "checkpoint": checkpoint})
        assert answered.status_code == 200, answered.text
        return {item["name"]: (item["value"], item["value_step"]) for item in answered.json()["experiments"]}

    # Slow: 0.5 at checkpoint 10, 0.7 at 20; fast: 0.9 at 10, 0.6 at 20; the third not analysed.
    latest = read("latest")
    assert latest["probes/sweep/000"] == (pytest.approx(0.7), 20) and latest["probes/sweep/001"] == (pytest.approx(0.6), 20)
    assert latest["probes/sweep/002"] == (None, None)
    best = read("best")
    assert best["probes/sweep/000"] == (pytest.approx(0.7), 20) and best["probes/sweep/001"] == (pytest.approx(0.9), 10)


# -- an analysis mission's own page ----------------------------------------------------------------

DEPTH = {"component": "probe", "path": "depth"}
OWN_SEED = {"path": "session_config.rng_seed"}


def probes(tmp_path, receipts, sweep):
    """An analysis mission over `sweep`'s checkpoints, its own setting `probe.depth` as written (10) and 20, its own
    seeds 1..4: each a training run (000, 001 alike) at a checkpoint (10 the first two, 20 the others)."""
    config = session()
    config["sessions"][0]["session_type"] = "analysis"
    config["sessions"][0]["probe"] = {"depth": 10}
    launch = launched(tmp_path, recipe("probe", overrides=[], vary=[{**DEPTH, "values": [10, 20]},
                                                                    {**OWN_SEED, "values": [1, 2, 3, 4]}]),
                      config=config, folder="probes", receipts=receipts)
    path = receipts / f"{launch.launch}.json"
    receipt = json.loads(path.read_text())
    path.write_text(json.dumps({**receipt, "source_missions": [sweep.launch]}))
    return launch


def analysed_run(fetched, launch, task, trained, experiment, checkpoint, acc):
    """`launch`'s analysis `task` (`probes`' order: its own settings), fetched: it analysed `trained`'s `experiment`
    at `checkpoint`, recording `acc`."""
    index = int(task.rsplit("/", 1)[1])
    session_dir = fetched / launch.launch / "tasks" / task / "sessions" / "session_20261201_120000"
    session_dir.mkdir(parents=True)
    own = {"session_config": {"rng_seed": 1 + index % 4}, "probe": {"depth": [10, 20][index // 4]}}
    (session_dir / "config.yaml").write_text(yaml.safe_dump({"session_type": "analysis", **own}))
    (session_dir.parent.parent / "variant.json").write_text("[]")
    source = {"mission": trained.launch, "experiment": experiment, "iteration": checkpoint, "into": INTO,
              "checkpoint": f"/m/{trained.launch}/tasks/{experiment}/checkpoints/{checkpoint}", "variant": []}
    (session_dir.parent.parent / "record.json").write_text(json.dumps({"exit_status": 0, "source": source}))
    with events.EventWriter(events.FileStore(session_dir / SESSION_EVENTS_FILE)) as writer:
        writer.emit(SessionQuantitiesDeclared(quantities={"acc": {"combine": "mean"}}))
        writer.emit(SessionMetrics(iteration=1, values={"acc": acc}))


def test_analysis_configurations_stand_on_the_training_configurations_they_read(tmp_path, receipts):
    sweep = launched(tmp_path, recipe("sweep", overrides=[], vary=[{**LR, "values": [0.001, 0.003, 0.01]}]), receipts=receipts)
    probe = probes(tmp_path, receipts, sweep)
    training = configuration_graph(comparison_configs(sweep, receipts), defaults=None)
    own = configuration_graph(comparison_configs(probe, receipts), defaults=None, apart_checkpoints=True)
    tasks = [f"probes/probe/{index:03d}" for index in range(8)]          # (10, seeds 1..4), (20, seeds 1..4)
    read = {probe.experiment(task): sweep.experiment(f"probes/sweep/00{index % 2}") for index, task in enumerate(tasks)}

    graph = analysis_graph(training, own, read)

    by = {name: graph.node_of(probe.experiment(task)) for name, task in
          [("as written 000", tasks[0]), ("as written 001", tasks[1]), ("20 000", tasks[4]), ("20 001", tasks[5])]}
    assert len({*by.values()}) == 4 and len(graph.experiments) == 8
    levels = {name: graph.nodes[node].level for name, node in by.items()}
    assert levels == {"as written 000": 1, "as written 001": 2, "20 000": 2, "20 001": 3}
    names = {fact.address: source for fact, source in zip(graph.facts, graph.sources)}
    assert names == {"optimizer: optimizer.kwargs.lr": True, "probe: depth": False}
    (start,) = graph.starts
    assert (start.source, start.session_file, start.node) == ("configs/train.yaml", "configs/train.yaml", by["as written 000"])
    # Linked by one step on either side; the third training configuration, not analysed, is not placed.
    steps = {tuple(sorted((link.a, link.b))): link.steps for link in graph.links}
    assert steps[tuple(sorted((by["as written 000"], by["20 000"])))] == 1
    assert steps[tuple(sorted((by["as written 000"], by["as written 001"])))] == 1
    assert graph.nodes[by["20 001"]].parent in (by["20 000"], by["as written 001"])
    assert len(graph.nodes) == 4


def comparison_configs(launch, receipts):
    from naavik.comparison.effective import effective_configs
    from naavik.launcher.services.receipt import recorded_experiments

    receipt = json.loads((receipts / f"{launch.launch}.json").read_text())
    return effective_configs([launch.experiment(name) for name in recorded_experiments(receipt)], receipts_dir=receipts)


def test_an_analysis_missions_overview_scores_its_configurations_at_their_latest_checkpoint(tmp_path, receipts):
    sweep = launched(tmp_path, recipe("sweep", overrides=[], vary=[{**LR, "values": [0.001, 0.003, 0.01]}]), receipts=receipts)
    probe = probes(tmp_path, receipts, sweep)
    fetched = tmp_path / "fetched"
    tasks = [f"probes/probe/{index:03d}" for index in range(8)]
    accs = [0.4, 0.5, 0.6, 0.7, 0.2, 0.3, 0.9, 0.8]           # as written: 000 at 10 0.4, at 20 0.6; 001 0.5, 0.7 ...
    for index, task in enumerate(tasks):
        analysed_run(fetched, probe, task, sweep, f"probes/sweep/00{index % 2}", 10 if index % 4 < 2 else 20, accs[index])
    views = load_receipts(str(receipts))
    mine = [view for view in views if view.batch_id == probe.launch]
    trained = [view for view in views if view.batch_id == sweep.launch]

    found = analysis_overview(mine, fetched=str(fetched), training_views=trained, defaults=None)

    assert found.kind == "analysis" and found.tags == ("acc",) and found.outcome.tag == "acc"
    graph = found.graph
    written = graph.node_of(probe.experiment(tasks[0]))
    longer = graph.node_of(probe.experiment(tasks[4]))                       # 20 iterations, of training run 000
    assert found.scored.nodes[written].score.mean == pytest.approx(0.6) and found.scored.nodes[written].score.n == 1
    assert found.scored.best == longer and found.scored.nodes[longer].score.mean == pytest.approx(0.9)
    assert found.sources[probe.experiment(tasks[6])] == (sweep.experiment("probes/sweep/000"), 20)
    assert found.experiment_values[probe.experiment(tasks[6])] == (pytest.approx(0.9), 20)
    assert found.trained == ((sweep.launch, "batch.yaml", 1),)
    assert found.training_read == (2, 3)                                        # runs 000 and 001 read, not 002

    lower = analysis_overview(mine, fetched=str(fetched), training_views=trained, defaults=None, higher_is_better=False)
    assert lower.scored.best == written                                         # 0.6 at its latest, the lowest there
    best = analysis_overview(mine, fetched=str(fetched), training_views=trained, defaults=None, checkpoint="best",
                             higher_is_better=False)
    assert best.scored.best == longer and best.scored.nodes[longer].score.mean == pytest.approx(0.2)   # at checkpoint 10


def test_the_best_so_far_of_an_analysis_mission_is_by_its_configurations_scores(tmp_path, receipts):
    sweep = launched(tmp_path, recipe("sweep", overrides=[], vary=[{**LR, "values": [0.001, 0.003]}]), receipts=receipts)
    probe = probes(tmp_path, receipts, sweep)
    fetched = tmp_path / "fetched"
    # The best at its latest checkpoint is not the best over its checkpoints.
    for index, (checkpoint, acc) in enumerate([(10, 0.1), (10, 0.6), (20, 0.8), (20, 0.7)]):
        analysed_run(fetched, probe, f"probes/probe/{index:03d}", sweep, f"probes/sweep/00{index % 2}", checkpoint, acc)
    views = load_receipts(str(receipts))

    found = analysis_overview([view for view in views if view.batch_id == probe.launch], fetched=str(fetched),
                              training_views=views, defaults=None)

    (launch,) = found.launches
    assert launch.best_so_far.configuration == found.scored.best
    assert launch.best_so_far.value == pytest.approx(0.8)
    # Along training, the last of its values is its score.
    best = found.along[found.scored.best]
    assert [point.iteration for point in best] == [10, 20]
    assert best[-1].value == found.scored.nodes[found.scored.best].score


def test_an_analysis_mission_whose_runs_are_not_here_places_nothing_and_says_so(tmp_path, receipts):
    sweep = launched(tmp_path, recipe("sweep", overrides=[], vary=[{**LR, "values": [0.001, 0.003]}]), receipts=receipts)
    probe = probes(tmp_path, receipts, sweep)
    views = load_receipts(str(receipts))

    found = analysis_overview([view for view in views if view.batch_id == probe.launch], fetched=str(tmp_path / "fetched"),
                              training_views=views, defaults=None)
    assert [launch.here for launch in found.launches] == [False]
    assert found.graph.experiments == () and any("not placed" in problem for problem in found.problems)


def test_the_bridge_gives_an_analysis_missions_overview_on_the_training_it_read(tmp_path, receipts):
    pytest.importorskip("fastapi")
    from fastapi.testclient import TestClient

    from naavik.bridge.api import BridgeSettings, create_app
    from naavik.bridge.api.auth import new_token
    from naavik.launcher.services.source_mission import FETCHED

    sweep = launched(tmp_path, recipe("sweep", overrides=[], vary=[{**LR, "values": [0.001, 0.003]}]), receipts=receipts)
    probe = probes(tmp_path, receipts, sweep)
    tasks = [f"probes/probe/{index:03d}" for index in range(8)]
    for index, task in enumerate(tasks):
        analysed_run(probe.root / FETCHED, probe, task, sweep, f"probes/sweep/00{index % 2}", 10 if index % 4 < 2 else 20,
                     0.1 * (index + 1))
    token = new_token()
    api = TestClient(create_app(BridgeSettings(repository=probe.root), token=token, port=8790),
                     base_url="http://127.0.0.1:8790", headers={"Authorization": f"Bearer {token}"})

    answered = api.get("/api/v1/missions/overview", params={"file": "batch.yaml"})
    assert answered.status_code == 200, answered.text
    overview = answered.json()
    assert overview["kind"] == "analysis" and overview["outcome"]["tag"] == "acc"
    assert overview["outcome_field"] == "mean" and overview["outcome"]["reading"] == "last"
    assert [item["name"] for item in overview["quantities"]] == ["acc"]
    assert overview["trained"] == [{"launch": sweep.launch, "file": "batch.yaml", "number": 1}]
    assert {fact["address"]: fact["source"] for fact in overview["facts"]} == {
        "optimizer: optimizer.kwargs.lr": True, "probe: depth": False}
    (start,) = overview["starts"]
    assert (start["source_file"], start["session_file"]) == ("configs/train.yaml", "configs/train.yaml")
    by_name = {item["name"]: item for item in overview["experiments"]}
    assert by_name["probes/probe/007"]["source"] == {"experiment": sweep.experiment("probes/sweep/001"),
                                                     "launch": sweep.launch, "name": "probes/sweep/001", "iteration": 20}
    assert by_name["probes/probe/007"]["value"] == pytest.approx(0.8) and by_name["probes/probe/007"]["last_step"] == 20
    assert overview["best"] == by_name["probes/probe/007"]["configuration"]

    lowest = api.get("/api/v1/missions/overview", params={"file": "batch.yaml", "quantity": "acc:min",
                                                          "checkpoint": "best"}).json()
    assert lowest["outcome"]["reading"] == "best" and not lowest["outcome"]["higher_is_better"]
    assert lowest["best"] == by_name["probes/probe/000"]["configuration"]
    assert api.get("/api/v1/missions/overview", params={"file": "batch.yaml", "checkpoint": "first"}).status_code == 422

    # What its analyses recorded, of one configuration's experiments: each quantity at each checkpoint.
    mine = [item["experiment"] for item in overview["experiments"] if item["configuration"] == by_name["probes/probe/007"]["configuration"]]
    recorded = api.get("/api/v1/missions/overview/recorded", params={"file": "batch.yaml", "experiment": mine})
    assert recorded.status_code == 200, recorded.text
    (acc,) = recorded.json()["quantities"]
    assert (acc["name"], acc["kind"], acc["field"]) == ("acc", "scalar", "mean")
    assert acc["points"] == [[10, pytest.approx(0.6)], [20, pytest.approx(0.8)]] and acc["grid"] == []


def head_varied(root, heads):
    """The analyses at `root` (`analysis_launch`'s) each varied `probe.head` as a whole: `heads`, one each."""
    for index, head in enumerate(heads):
        (root / "tasks" / "eval" / "probe" / f"{index:03d}" / "variant.json").write_text(
            json.dumps([{"address": {"path": ["probe", "head"]}, "value": head}]))


def test_analyses_varying_a_setting_as_a_whole_are_told_apart(tmp_path, receipts):
    sweep = launched(tmp_path, recipe("sweep", overrides=[], vary=[{**LR, "values": [0.001, 0.003]}]), receipts=receipts)
    from naavik.launcher.services.source_mission import FETCHED

    fetched = sweep.root / FETCHED
    fetch(fetched, sweep, {"probes/sweep/000": {"val/acc": [(0, 0.5), (20, 0.6)]},
                           "probes/sweep/001": {"val/acc": [(0, 0.5), (20, 0.9)]}})
    root = tmp_path / "here" / "probe-1"
    slow, fast = "probes/sweep/000", "probes/sweep/001"
    analysis_launch(sweep.receipts, root, sweep, [(slow, 0.001, 20, 1, 0, 0.4), (slow, 0.001, 20, 1, 0, 0.6),
                                                  (fast, 0.003, 20, 1, 0, 0.7), (fast, 0.003, 20, 1, 0, 0.9)])
    linear, wide = {"kind": "linear"}, {"kind": "mlp", "width": 64}
    head_varied(root, [linear, wide, linear, wide])

    found = overview_of(sweep, fetched)

    shown = [dict(entry.settings) for entry in found.analyses.entries]
    assert len(shown) == 2 and {"probe.head": linear} in shown and {"probe.head": wide} in shown
    scored = overview_of(sweep, fetched, analysis=AnalysisAsked(file="probe.yaml", quantity="acc",
                                                                settings={"probe.head": wide}))
    assert scored.analysis is not None and scored.scored.outcome.tag == "acc"
    best = scored.graph.node_of(sweep.experiment(fast))
    assert scored.scored.best == best and scored.scored.nodes[best].score.mean == pytest.approx(0.9)


def test_an_analysis_mission_that_cannot_be_read_says_so_and_the_training_page_stands(analysed_sweep, monkeypatch):
    import naavik.presentation

    sweep, fetched = analysed_sweep

    def broken(*args, **kwargs):
        raise RuntimeError("its events are not as written")

    monkeypatch.setattr(naavik.presentation, "analysis_values", broken)
    found = overview_of(sweep, fetched)

    (mission,) = found.analyses.missions
    assert any("its events are not as written" in problem for problem in mission.problems)
    assert found.analyses.entries == () and found.analyses.analysed == ()
    assert found.outcome.tag == "val/acc" and found.scored.best is not None       # by its own sessions, as before


def test_an_analysis_run_again_with_other_code_and_grown_config_is_a_version_apart_not_settings_to_name_by(
        analysed_sweep, tmp_path):
    pytest.importorskip("fastapi")
    from fastapi.testclient import TestClient

    from naavik.bridge.api import BridgeSettings, create_app
    from naavik.bridge.api.auth import new_token

    sweep, fetched = analysed_sweep
    slow = "probes/sweep/000"
    again = tmp_path / "here" / "probe-2"
    analysis_launch(sweep.receipts, again, sweep, [(slow, 0.001, 20, 1, 0, 0.5), (slow, 0.001, 20, 2, 0, 0.4)],
                    name="probe-2")
    for record in again.glob("tasks/*/*/*/record.json"):
        record.write_text(json.dumps({**json.loads(record.read_text()), "sha": "b" * 40, "snapshot": True}))
    for config in again.glob("tasks/*/*/*/sessions/*/config.yaml"):
        data = yaml.safe_load(config.read_text())
        data["probe"]["every"] = 5
        config.write_text(yaml.safe_dump(data))
        config.parent.rename(config.parent.with_name("session_20261203_120000"))

    found = overview_of(sweep, fetched).analyses

    (mission,) = found.missions
    assert mission.launches == ("probe-1", "probe-2")
    first, second = mission.versions
    assert {"code", "probe.every"} <= set(second.differs) and first.differs == ()
    assert {name for entry in found.entries for name, _ in entry.named} == {"probe.depth"}
    assert sorted((dict(entry.named)["probe.depth"], entry.version) for entry in found.entries) == [
        (1, 0), (1, 1), (2, 0), (2, 1)]

    token = new_token()
    api = TestClient(create_app(BridgeSettings(repository=sweep.root), token=token, port=8790),
                     base_url="http://127.0.0.1:8790", headers={"Authorization": f"Bearer {token}"})
    own = api.get("/api/v1/missions/overview", params={"file": "batch.yaml"}).json()
    (view,) = own["analyses"]
    assert len(view["versions"]) == 2 and "code" in view["versions"][1]["differs"]
    assert {(entry["named"]["probe.depth"], entry["version"]) for entry in own["analysis_entries"]} == {
        (1, 0), (1, 1), (2, 0), (2, 1)}


def test_an_analysis_missions_experiments_say_the_checkpoint_each_analysed(tmp_path, receipts):
    pytest.importorskip("fastapi")
    from fastapi.testclient import TestClient

    from naavik.bridge.api import BridgeSettings, create_app
    from naavik.bridge.api.auth import new_token
    from naavik.launcher.services.source_mission import FETCHED

    sweep = launched(tmp_path, recipe("sweep", overrides=[], vary=[{**LR, "values": [0.001, 0.003]}]), receipts=receipts)
    probe = probes(tmp_path, receipts, sweep)
    tasks = [f"probes/probe/{index:03d}" for index in range(8)]
    for index, task in enumerate(tasks):
        analysed_run(probe.root / FETCHED, probe, task, sweep, f"probes/sweep/00{index % 2}", 10 if index % 4 < 2 else 20,
                     0.1 * (index + 1))
    token = new_token()
    api = TestClient(create_app(BridgeSettings(repository=probe.root), token=token, port=8790),
                     base_url="http://127.0.0.1:8790", headers={"Authorization": f"Bearer {token}"})

    for checkpoint in ("latest", "best"):
        answered = api.get("/api/v1/missions/overview", params={"file": "batch.yaml", "checkpoint": checkpoint})
        assert answered.status_code == 200, answered.text
        steps = {item["name"]: item["value_step"] for item in answered.json()["experiments"]}
        assert steps == {task: 10 if index % 4 < 2 else 20 for index, task in enumerate(tasks)}


def test_an_analysis_is_asked_for_by_the_settings_it_has_those_its_sessions_lack_left_out(analysed_sweep, tmp_path):
    pytest.importorskip("fastapi")
    from fastapi.testclient import TestClient

    from naavik.bridge.api import BridgeSettings, create_app
    from naavik.bridge.api.auth import new_token

    sweep, _ = analysed_sweep
    slow = "probes/sweep/000"
    again = tmp_path / "here" / "probe-2"
    analysis_launch(sweep.receipts, again, sweep, [(slow, 0.001, 20, 1, 0, 0.5), (slow, 0.001, 20, 2, 0, 0.4)],
                    name="probe-2")
    for config in again.glob("tasks/*/*/*/sessions/*/config.yaml"):
        data = yaml.safe_load(config.read_text())
        data["probe"]["every"] = 5                       # a setting the first launch's sessions lack
        config.write_text(yaml.safe_dump(data))
    token = new_token()
    api = TestClient(create_app(BridgeSettings(repository=sweep.root), token=token, port=8790),
                     base_url="http://127.0.0.1:8790", headers={"Authorization": f"Bearer {token}"})
    entries = api.get("/api/v1/missions/overview", params={"file": "batch.yaml"}).json()["analysis_entries"]
    lacking = [index for index, entry in enumerate(entries) if "absent" in entry["settings"].values()]
    assert lacking

    for index in lacking:
        entry = entries[index]
        had = {name: value for name, value in entry["settings"].items() if value != "absent"}
        answers = [api.get("/api/v1/missions/overview", params={
            "file": "batch.yaml", "analysis": entry["file"], "quantity": entry["quantity"], "own": json.dumps(own)})
            for own in (entry["settings"], had)]
        assert all(answer.status_code == 200 for answer in answers)
        assert [answer.json()["analysis"]["entry"] for answer in answers] == [index, index]


def test_an_analysis_mission_says_the_session_files_its_results_are_read_by(analysed_sweep):
    pytest.importorskip("fastapi")
    from fastapi.testclient import TestClient

    from naavik.bridge.api import BridgeSettings, create_app
    from naavik.bridge.api.auth import new_token

    sweep, _ = analysed_sweep
    token = new_token()
    api = TestClient(create_app(BridgeSettings(repository=sweep.root), token=token, port=8790),
                     base_url="http://127.0.0.1:8790", headers={"Authorization": f"Bearer {token}"})

    (mission,) = api.get("/api/v1/missions/overview", params={"file": "batch.yaml"}).json()["analyses"]

    assert mission["files"] == ["configs/probe.yaml"]
    quantities = "/api/v1/presentation/analysis/quantities"
    read = api.get(quantities, params={"mission": mission["here"], "analysis": mission["files"][0]})
    assert read.status_code == 200, read.text
    assert set(read.json()["launches"]) == set(mission["here"])
    assert api.get(quantities, params={"mission": mission["here"], "analysis": mission["file"]}).status_code != 200
