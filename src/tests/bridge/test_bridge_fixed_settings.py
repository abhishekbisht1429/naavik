"""A launch's checkpoint listing, and its status, give each experiment's
settings as reports name them (`settings`: [{label, value}]): what it varied
and, from its plan, what others varied and it fixed; an earlier plan, what it
varied alone."""

from __future__ import annotations

import json

import pytest

pytest.importorskip("fastapi")

from tests.bridge.test_bridge_launch import bridge  # noqa: F401,E402 (fixture)
from tests.bridge.test_bridge_mission_files import checkpointed_mission  # noqa: E402
from tests.hpc.test_end_to_end import environment, session  # noqa: F401,E402 (fixture)
from tests.launcher.test_host_end_to_end import here  # noqa: F401,E402 (fixture)


def test_a_listed_experiment_names_its_settings_as_reports_do(bridge, monkeypatch, tmp_path):
    api, root = bridge
    mission, checkpoint_dir = checkpointed_mission(root, monkeypatch, tmp_path)
    (experiment,) = api.get(f"/api/v1/missions/{mission}/checkpoints").json()["experiments"]
    seed = {"label": "session_config.rng_seed", "value": 41}
    assert experiment["settings"] == [seed]                       # a plan compiled before plans said them

    plan_file = checkpoint_dir.parents[7] / "plan.json"
    plan = json.loads(plan_file.read_text())
    lr = {"address": {"component": "optimizer", "path": ["optimizer", "kwargs", "lr"]}, "value": 0.001}
    plan["tasks"][0]["fixed_settings"] = [lr]
    plan_file.write_text(json.dumps(plan))
    (experiment,) = api.get(f"/api/v1/missions/{mission}/checkpoints").json()["experiments"]
    assert experiment["settings"] == [seed, {"label": "optimizer:optimizer.kwargs.lr", "value": 0.001}]
