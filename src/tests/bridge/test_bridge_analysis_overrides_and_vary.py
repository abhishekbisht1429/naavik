"""An analysis of a launch's checkpoints started from the bridge takes
overrides and values to vary, as a mission file's recipe holds them: it is
still a launch of the analysis session file's own mission, of an experiment
per checkpoint and combination of the values."""

import json
from pathlib import Path

import pytest
import yaml

pytest.importorskip("fastapi")

from tests.bridge.test_bridge_analysis_of_a_session_file import (  # noqa: F401,E402 (fixture)
    RUN, analysis_of, experiments_of, launched, receipt_of, trained)
from tests.bridge.test_bridge_launch import bridge  # noqa: F401,E402 (fixture)
from tests.bridge.test_bridge_mission_files import ANALYSIS_FILE  # noqa: E402
from tests.hpc.test_end_to_end import environment, session  # noqa: F401,E402 (fixture)
from tests.launcher.test_host_end_to_end import here  # noqa: F401,E402 (fixture)

SEED = {"path": "session_config.rng_seed"}
GRAPH = {"path": "session_config.show_execution_graph"}


def test_values_varied_are_an_experiment_each_of_every_checkpoint_analysed(trained):
    api, _, mission = trained
    asked = {**analysis_of(api, mission, picks={RUN: [4, 8]}), "vary": [{**SEED, "values": [1, 2, 3]}]}
    checked = api.post("/api/v1/configs/check", json=asked).json()
    assert checked["problems"] == [] and len(experiments_of(checked)) == 6, checked


def test_an_analysis_launched_with_an_override_and_a_vary_runs_them(trained, tmp_path):
    api, root, mission = trained
    result = launched(api, {**analysis_of(api, mission, picks={RUN: [4]}),
                            "overrides": [{**GRAPH, "value": False}], "vary": [{**SEED, "values": [1, 2]}]})
    receipt = receipt_of(tmp_path, result["mission"])
    # Still a launch of the session file's own mission: no mission file is written for it.
    assert receipt["manifest"].endswith(ANALYSIS_FILE) and not (root / "missions" / "launch-analysis").exists()
    plan = json.loads((Path(receipt["batch_dir"]) / "plan.json").read_text())
    assert [(task["source"]["experiment"], task["source"]["iteration"]) for task in plan["tasks"]] == [(RUN, 4)] * 2
    # Each ran the session with the override, at its own value of what is varied.
    ran = [yaml.safe_load((Path(receipt["batch_dir"]) / "tasks" / task["name"] / "config.yaml").read_text())["sessions"][0]
           for task in plan["tasks"]]
    assert [(each["session_config"]["show_execution_graph"], each["session_config"]["rng_seed"]) for each in ran] == [(False, 1), (False, 2)]


def test_a_wrong_address_is_a_problem_of_the_check_and_a_mission_file_takes_neither(trained):
    api, _, mission = trained
    wrong = api.post("/api/v1/configs/check", json={
        **analysis_of(api, mission, picks={RUN: [4]}), "vary": [{"path": "session_config.no_such", "values": [1, 2]}]}).json()
    assert wrong["would_do"] == [] and wrong["problems"], wrong
    for more in ({"vary": [{**SEED, "values": [1]}]}, {"overrides": [{**GRAPH, "value": False}]}):
        refused = api.post("/api/v1/configs/check", json={"mission_file": "missions/eval.yaml", **more})
        assert refused.status_code == 422, refused.text
