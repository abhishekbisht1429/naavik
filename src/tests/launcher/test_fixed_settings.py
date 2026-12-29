"""A launch whose experiments vary different settings (one recipe sweeps lr,
another the seed): each experiment's plan says its value of every setting
another varies and it does not (`fixed_settings`, from its config), and the
launch's checkpoint listing gives every value of each as reports name the
setting (`settings`: [{label, value}])."""

from __future__ import annotations

import json

from naavik.cli import main as naavik_cli
from tests.launcher.test_config_files_axis import compile_mission
from tests.launcher.test_from_mission import SOURCE, hand_made_mission, local_receipt

LR = {"component": "optimizer", "path": "optimizer.kwargs.lr", "values": [0.01, 0.1]}
SEED = {"path": "session_config.rng_seed", "values": [41, 42]}


def mission(*recipes):
    return {
        "format_version": 1, "name": "sweeps",
        "code": {"framework_from": "installed", "python_paths": ["."]},
        "python_packages": {"requirements_file": "requirements/hpc.txt"},
        "base": {"config_file": "configs/train.yaml"},
        "jobs": {"sweeps": {
            "per_experiment": {"walltime": "01:00:00", "gpus": 1, "cpus": 8, "memory": "64G"},
            "recipes": [{"name": name, "vary": [vary]} for name, vary in recipes],
        }},
    }


def settings(items) -> dict:
    """[{address, value}] as {last path segment: value}."""
    return {item["address"]["path"][-1]: item["value"] for item in items}


def test_an_experiment_says_its_value_of_what_another_experiment_varies(tmp_path):
    plan = compile_mission(tmp_path, mission(("lr", LR), ("seed", SEED))).plan
    by_name = {task.name: task for task in plan.tasks}
    # The lr sweep fixed the seed (0, as its config has it); the seed sweep fixed lr (0.001).
    assert settings(by_name["sweeps/lr/000"].variant) == {"lr": 0.01}
    assert settings(by_name["sweeps/lr/000"].fixed_settings) == {"rng_seed": 0}
    assert settings(by_name["sweeps/seed/001"].variant) == {"rng_seed": 42}
    assert settings(by_name["sweeps/seed/001"].fixed_settings) == {"lr": 0.001}
    written = {task["name"]: task for task in plan.as_json()["tasks"]}
    assert settings(written["sweeps/seed/001"]["fixed_settings"]) == {"lr": 0.001}


def test_experiments_that_vary_the_same_settings_say_nothing_more(tmp_path):
    plan = compile_mission(tmp_path, mission(("lr", LR))).plan
    assert all(task.fixed_settings == () for task in plan.tasks)
    assert all("fixed_settings" not in task for task in plan.as_json()["tasks"])        # the plan is as it was


def test_the_listing_names_an_experiments_varied_and_fixed_settings_as_reports_do(tmp_path, capsys):
    mission_dir = tmp_path / "missions" / SOURCE
    hand_made_mission(mission_dir)                                   # a plan without fixed settings
    receipts = local_receipt(tmp_path, mission_dir)
    assert naavik_cli(["checkpoints", SOURCE, "--receipts", str(receipts), "--json"]) == 0
    (experiment,) = json.loads(capsys.readouterr().out)["experiments"]
    assert experiment["settings"] == [{"label": "session_config.rng_seed", "value": 41}]     # what it varied alone

    plan = json.loads((mission_dir / "plan.json").read_text())
    lr = {"address": {"component": "optimizer", "path": ["optimizer", "kwargs", "lr"]}, "value": 0.001}
    plan["tasks"][0]["fixed_settings"] = [lr]
    (mission_dir / "plan.json").write_text(json.dumps(plan))
    assert naavik_cli(["checkpoints", SOURCE, "--receipts", str(receipts), "--json"]) == 0
    (experiment,) = json.loads(capsys.readouterr().out)["experiments"]
    assert experiment["settings"] == [{"label": "session_config.rng_seed", "value": 41},
                                      {"label": "optimizer:optimizer.kwargs.lr", "value": 0.001}]
    assert experiment["variant"] == [{"address": {"path": ["session_config", "rng_seed"]}, "value": 41}]


def test_a_status_row_names_its_overrides_as_reports_do():
    from naavik.launcher.services.status import Row

    lr = {"address": {"component": "optimizer", "path": ["optimizer", "kwargs", "lr"]}, "value": 0.01}
    row = Row("sweeps/lr/000", "lr=0.01", "done", "", variant=[lr])
    assert row.settings == [{"label": "optimizer:optimizer.kwargs.lr", "value": 0.01}]
    assert Row("setup", "", "done", "").settings == []                              # a step has none
