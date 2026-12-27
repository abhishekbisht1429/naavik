"""A mission answers what its session file asks at launch (`ask_at_launch`): a recipe's override, a vary, or
the place `from_mission` writes a checkpoint at. A recipe that leaves a place asked is refused when the mission
is compiled, naming the recipe, the place and the file that asks."""

from __future__ import annotations

import copy

import pytest

from tests.hpc.batch_repo import MANIFEST, TRAINING_CONFIG, compile_repo, make_repo
from tests.launcher.test_from_mission import ANALYSIS, checkpoint_of, compile_with, mission
from naavik.launcher.errors import PlanError
from naavik.session.ask_at_launch import ASK_AT_LAUNCH

#: The training session with its learning rate left to the launch.
ASKING = copy.deepcopy(TRAINING_CONFIG)
ASKING["sessions"][0]["resources"]["optimizer"]["optimizer"]["kwargs"]["lr"] = ASK_AT_LAUNCH
LR = {"component": "optimizer", "path": "optimizer.kwargs.lr"}
SEEDS = {"path": "session_config.rng_seed", "values": [41, 42]}


def compiled(tmp_path, overrides=(), vary=()):
    manifest = copy.deepcopy(MANIFEST)
    experiment = manifest["groups"]["probes"]["experiments"][0]
    experiment["overrides"], experiment["matrix"] = list(overrides), list(vary)
    return compile_repo(make_repo(tmp_path, manifest=manifest, config=ASKING))


def lr_of(task):
    return task.config["sessions"][0]["resources"]["optimizer"]["optimizer"]["kwargs"]["lr"]


def test_a_recipe_that_leaves_a_place_asked_is_refused_once_naming_it(tmp_path):
    with pytest.raises(PlanError) as refused:
        compiled(tmp_path, vary=[SEEDS])                    # two experiments: said once
    message = str(refused.value)
    assert message.count("is asked at launch") == 1
    assert "recipes[frozen]: optimizer: optimizer.kwargs.lr is asked at launch (ask_at_launch in configs/train.yaml)" in message
    assert "override or a vary" in message


def test_an_override_answers_it(tmp_path):
    plan = compiled(tmp_path, overrides=[{**LR, "value": 0.01}]).plan
    assert [lr_of(task) for task in plan.tasks] == [0.01]


def test_a_vary_answers_it_with_a_value_each(tmp_path):
    plan = compiled(tmp_path, vary=[{**LR, "values": [0.1, 0.01]}]).plan
    assert [lr_of(task) for task in plan.tasks] == [0.1, 0.01]


def test_an_answer_that_asks_again_is_no_answer(tmp_path):
    with pytest.raises(PlanError, match="optimizer.kwargs.lr is asked at launch"):
        compiled(tmp_path, overrides=[{**LR, "value": ASK_AT_LAUNCH}])


def test_the_checkpoint_from_mission_writes_answers_the_place_it_writes_at(tmp_path):
    asking = copy.deepcopy(ANALYSIS)
    asking["sessions"][0]["trained_model"]["model_checkpoint_path"] = ASK_AT_LAUNCH
    tasks = compile_with(tmp_path, mission(), config=asking).plan.tasks
    assert tasks and all(checkpoint_of(task).startswith("/m/") for task in tasks)
