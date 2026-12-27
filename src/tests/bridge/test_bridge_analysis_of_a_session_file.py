"""An analysis of a launch's checkpoints started from the bridge is a launch
of the analysis session file's own mission: what it analyses is a choice of
that launch, no mission file is written, and every such analysis with the
same session file is a launch of the same mission."""

import json
from pathlib import Path

import pytest
import yaml

pytest.importorskip("fastapi")

from tests.bridge.test_bridge_launch import bridge, ended  # noqa: F401,E402 (fixture)
from tests.bridge.test_bridge_mission_files import ANALYSIS_FILE, checkpointed_mission, commit  # noqa: E402
from tests.hpc.test_end_to_end import environment, session  # noqa: F401,E402 (fixture)
from tests.launcher.test_host_end_to_end import here  # noqa: F401,E402 (fixture)

RUN = "cpu/seeds/000"


@pytest.fixture
def trained(bridge, monkeypatch, tmp_path):
    """(the bridge's client, the repository, a trained mission with checkpoints at iterations 4 and 8), an
    analysis session file committed in the repository."""
    api, root = bridge
    mission, checkpoint_dir = checkpointed_mission(root, monkeypatch, tmp_path)
    later = checkpoint_dir.parent / "iteration_8"
    later.mkdir()
    (later / "manifest.json").write_text(json.dumps({"iteration": 8}))
    (root / ANALYSIS_FILE).write_text(yaml.safe_dump({"sessions": [{
        "session_type": "analysis",
        "session_config": {"rng_seed": 0, "sessions_dir": "./runs", "max_iterations": 1, "device": "cpu",
                           "components_package": "my_project.components"},
        "trained_model": {"model_checkpoint_path": "unset"}}]}))
    commit(root, "analysis session")
    return api, root, mission


def analysis_of(api, mission, **analysed) -> dict:
    read = api.get(f"/api/v1/configs/{ANALYSIS_FILE}").json()
    edit = {"base_file": read["path"], "overrides": [],
            "sources": [{"path": source["path"], "sha256": source["sha256"]} for source in read["sources"]]}
    return {"edit": edit, "host": "cluster", "analysed": {"mission": mission, **analysed}}


def launched(api, request) -> dict:
    prepared = api.post("/api/v1/operations/launch/prepare", json=request)
    assert prepared.status_code == 200, prepared.text
    started = api.post("/api/v1/operations/launch", json={"prepared": prepared.json()["prepared"]})
    done = ended(api, started.json()["operation"])
    assert done["state"] == "succeeded", done["error"]
    return done["result"]


def receipt_of(tmp_path, launch) -> dict:
    return json.loads((tmp_path / "state" / "naavik" / "submissions" / f"{launch}.json").read_text())


def experiments_of(checked) -> list[str]:
    """The experiments a check says launching would run, by name."""
    return [item.split(" ")[0] for item in checked["would_do"] if " (config " in item]


def test_the_check_is_of_the_experiments_the_drafted_mission_file_would_launch(trained):
    api, _, mission = trained
    checked = api.post("/api/v1/configs/check", json=analysis_of(api, mission, picks={RUN: [4, 8]})).json()
    assert checked["problems"] == [] and len(experiments_of(checked)) == 2, checked
    draft = api.post("/api/v1/mission-draft/analysis",
                     json={"session_file": ANALYSIS_FILE, "mission": mission, "picks": {RUN: [4, 8]}}).json()
    previewed = api.post("/api/v1/mission-files/preview",
                         json={"path": "missions/eval.yaml", "mission": draft, "host": "cluster"}).json()
    # The same recipes and experiments, under each one's own job.
    assert sorted(name.split("/", 1)[1] for name in experiments_of(checked)) == sorted(
        item["name"].split("/", 1)[1] for item in previewed["experiments"])


def test_a_checkpoint_the_launch_lacks_is_a_problem_of_the_check(trained):
    api, _, mission = trained
    checked = api.post("/api/v1/configs/check", json=analysis_of(api, mission, picks={RUN: [2]})).json()
    assert checked["would_do"] == []
    assert any("has no complete checkpoint at iteration 2" in problem["message"] for problem in checked["problems"])


def test_a_rule_and_when_it_ends_are_checked_as_their_drafts_are(trained):
    api, _, mission = trained
    by_rule = api.post("/api/v1/configs/check", json=analysis_of(api, mission, rule={"multiple_of": 4})).json()
    assert by_rule["problems"] == [] and len(experiments_of(by_rule)) == 2, by_rule
    for analysed in ({}, {"picks": {RUN: [4]}, "when_it_ends": True}, {"picks": {}}):
        refused = api.post("/api/v1/configs/check", json=analysis_of(api, mission, **analysed))
        assert refused.status_code in (400, 422), refused.text
    # A rule a mission file would refuse is a problem of the check, as it is of the file.
    wrong = api.post("/api/v1/configs/check", json=analysis_of(api, mission, rule={"every": 2})).json()
    assert wrong["would_do"] == [] and any("unknown field 'every'" in problem["message"] for problem in wrong["problems"])


def test_what_is_analysed_is_not_a_mission_files_choice(trained):
    api, _, mission = trained
    refused = api.post("/api/v1/configs/check", json={
        "mission_file": "missions/eval.yaml", "analysed": {"mission": mission, "picks": {RUN: [4]}}})
    assert refused.status_code == 422, refused.text


def test_each_analysis_with_a_session_file_is_a_launch_of_its_one_mission(trained, tmp_path):
    api, root, mission = trained
    first = launched(api, analysis_of(api, mission, picks={RUN: [4]}))
    second = launched(api, analysis_of(api, mission, picks={RUN: [8]}))
    assert first["mission"] != second["mission"]
    receipts = [receipt_of(tmp_path, result["mission"]) for result in (first, second)]
    # Both are launches of the mission generated from the session file: no mission file was written for either.
    assert receipts[0]["manifest"] == receipts[1]["manifest"] and receipts[0]["manifest"].endswith(ANALYSIS_FILE)
    assert not (root / "missions" / "launch-analysis").exists()
    assert [receipt["source_missions"] for receipt in receipts] == [[mission], [mission]]
    launches = {item["mission"]: item for item in api.get("/api/v1/missions").json()["items"]}
    assert [launches[result["mission"]]["launched_file"] for result in (first, second)] == [ANALYSIS_FILE] * 2
    assert [launches[result["mission"]]["source_missions"] for result in (first, second)] == [[mission]] * 2
    # Each analysed the checkpoint its launch chose.
    for receipt, iteration in zip(receipts, (4, 8)):
        plan = json.loads((Path(receipt["batch_dir"]) / "plan.json").read_text())
        assert [(task["source"]["experiment"], task["source"]["iteration"]) for task in plan["tasks"]] == [(RUN, iteration)]


def test_a_listing_says_which_launches_are_analyses(trained):
    api, _, mission = trained
    result = launched(api, analysis_of(api, mission, picks={RUN: [4]}))
    kinds = {item["mission"]: item["kind"] for item in api.get("/api/v1/missions").json()["items"]}
    assert kinds[result["mission"]] == "analysis"
    # The launch it analysed is never one (its kind is as far as its receipt lets it be known).
    assert kinds[mission] != "analysis"


def test_an_analysis_launch_says_it_is_one_and_what_each_experiment_analyses(trained, tmp_path):
    api, _, mission = trained
    result = launched(api, analysis_of(api, mission, picks={RUN: [4, 8]}))
    status = api.get(f"/api/v1/missions/{result['mission']}").json()
    assert status["kind"] == "analysis"
    assert sorted((item["mission"], item["experiment"], item["iteration"]) for item in status["analysed"].values()) == [
        (mission, RUN, 4), (mission, RUN, 8)]
    assert set(status["analysed"]) == {item["name"] for item in status["experiments"]}
    (name,) = [name for name, item in status["analysed"].items() if item["iteration"] == 8]
    detail = api.get(f"/api/v1/missions/{result['mission']}/experiments/{name}").json()
    assert detail["kind"] == "analysis" and detail["analysed"] == {"mission": mission, "experiment": RUN, "iteration": 8}
