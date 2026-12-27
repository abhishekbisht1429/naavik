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


# A session file launched by itself --------------------------------------------------------------

from tests.hpc.test_end_to_end import environment, session  # noqa: E402,F401 (fixture)
from tests.launcher.test_host_end_to_end import here  # noqa: E402,F401 (fixture)
from tests.launcher.test_launch_session import batch_dir_of, project, run  # noqa: E402


def asking_project(tmp_path):
    """The project, its session file leaving how long it runs to the launch."""
    import subprocess

    import yaml

    root = project(tmp_path)
    file = root / "configs" / "model" / "base.yaml"
    written = yaml.safe_load(file.read_text())
    written["sessions"][0]["session_config"]["max_iterations"] = ASK_AT_LAUNCH
    file.write_text(yaml.safe_dump(written))
    for command in (["add", "-A"], ["-c", "user.email=t@t", "-c", "user.name=t", "commit", "-q", "-m", "asks"]):
        subprocess.run(["git", "-C", str(root), *command], check=True, capture_output=True)
    return root


def test_a_session_file_launched_by_itself_is_refused_until_it_is_answered(tmp_path, here, capsys, monkeypatch):
    monkeypatch.setenv("TRAINING_FRAMEWORK_CODE_CHECK", "1")
    root = asking_project(tmp_path)
    assert run(root, here, "--yes") != 0
    refused = capsys.readouterr()
    assert "session_config.max_iterations is asked at launch" in refused.out + refused.err
    assert "--override PATH=VALUE" in refused.out + refused.err


def test_an_override_on_the_command_line_answers_it_and_the_session_runs(tmp_path, here, capsys, monkeypatch):
    monkeypatch.setenv("TRAINING_FRAMEWORK_CODE_CHECK", "1")
    root = asking_project(tmp_path)
    assert run(root, here, "--yes", "--override", "session_config.max_iterations=2") == 0
    assert batch_dir_of(capsys.readouterr().out).exists()
