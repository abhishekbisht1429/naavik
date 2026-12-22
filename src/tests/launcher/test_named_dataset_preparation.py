"""Project recipes and host placement meet at named dataset references."""

import copy
import subprocess

import pytest
import yaml

from naavik.launcher.config.schema import PROJECT_FILE, parse_mission_file
from naavik.launcher.errors import PlanError
from tests.hpc.batch_repo import TRAINING_CONFIG, make_repo, manifest
from tests.launcher.test_path_placeholders import compiled, flowers, host

RECIPE = {
    "command": ["python", "my_project/prepare.py", "{path}"],
    "content_version": "1",
    "rerun_when_changed": ["my_project/prepare.py"],
}
DESTINATION = "/remote/flowers"


def preparing(recipe="build_flowers", **settings):
    return {"prepare_on_host": {"root": DESTINATION, "recipe": recipe, **settings}}


def project(tmp_path, *, recipes=None, second=None):
    config = copy.deepcopy(TRAINING_CONFIG)
    session = config["sessions"][0]
    session["flowers102"]["root"] = "${dataset:flowers}"
    if second is not None:
        session["resources"]["flowers102#test"] = {"root": second, "split": "test"}
    mission = manifest(project_file=PROJECT_FILE) if recipes is not None else manifest()
    files = {"my_project/prepare.py": "# preparation\n", "README": "initial\n"}
    if recipes is not None:
        files[PROJECT_FILE] = yaml.safe_dump({"dataset_preparations": recipes})
    return make_repo(tmp_path, config=config, manifest=mission, extra_files=files)


def test_aliases_share_a_recipe_and_host_placement(tmp_path):
    repo = project(tmp_path, recipes={"build_flowers": RECIPE}, second="${dataset:test}")
    rules = {"flowers": preparing(runs_on="login_node"), "test": preparing(runs_on="login_node")}
    result = compiled(repo, host(datasets=rules, path_map={"/remote": "/other"}))
    (step,) = [node for node in result.plan.nodes if node.kind == "prepare"]
    (artifact,) = [artifact for artifact in result.plan.artifacts if artifact.kind == "prepare"]
    assert (step.location, step.resources, artifact.location) == ("login", None, DESTINATION)
    assert all(step.id in node.depends_on for node in result.plan.nodes if node.kind == "task_set")
    assert set(flowers(result)) == {DESTINATION}
    assert all(
        task.config["sessions"][0]["resources"]["flowers102#test"]["root"] == DESTINATION
        for task in result.plan.tasks
    )
    assert result.plan.preflight["cluster_paths"] == []


def test_only_tracked_recipe_inputs_invalidate_reuse_across_commits(tmp_path):
    repo = project(tmp_path, recipes={"build_flowers": RECIPE})
    target = host(datasets={"flowers": preparing(runs_on={"compute_node": {"cpus": 4, "memory": "8G"}})},
                  prepare_location="login")

    def key():
        plan = compiled(repo, target).plan
        (step,) = [node for node in plan.nodes if node.kind == "prepare"]
        assert (step.location, step.resources.cpus, step.resources.memory) == ("job", 4, "8G")
        return next(artifact.key for artifact in plan.artifacts if artifact.kind == "prepare")

    def change(path):
        (repo / path).write_text("# changed\n")
        subprocess.run(["git", "-c", "user.email=t@t", "-c", "user.name=t", "commit", "-qam", f"edit {path}"],
                       cwd=repo, check=True, capture_output=True)

    initial = key()
    change("README")
    assert key() == initial
    change("my_project/prepare.py")
    assert key() != initial


def test_a_used_recipe_must_exist_in_the_project_file(tmp_path):
    target = host(datasets={"flowers": preparing()})
    with pytest.raises(PlanError, match=r"batch\.yaml\.project_file is required"):
        compiled(project(tmp_path / "no-project"), target)
    with pytest.raises(PlanError, match=r"hosts\.cluster\.datasets\.flowers.*"
                                       r"naavik-project\.yaml\.dataset_preparations\.build_flowers"):
        compiled(project(tmp_path / "missing-recipe", recipes={}), target)


def test_two_custom_recipes_cannot_write_to_the_same_destination(tmp_path):
    repo = project(tmp_path, recipes={"build_flowers": RECIPE, "build_test": RECIPE}, second="${dataset:test}")
    with pytest.raises(PlanError, match="conflicting destinations"):
        compiled(repo, host(datasets={"flowers": preparing(), "test": preparing("build_test")}))


def test_recipe_validates_its_arguments_and_host_settings_are_refused(tmp_path):
    repo = project(tmp_path, recipes={
        "build_flowers": {**RECIPE, "command": ["echo", "{other}"], "runs_on": "login_node"},
    })
    with pytest.raises(PlanError) as error:
        compiled(repo, host(datasets={"flowers": preparing()}))
    message = str(error.value)
    assert "runs_on" in message and "unknown placeholder {other}" in message
    with pytest.raises(PlanError, match="dataset_preparations"):
        parse_mission_file(manifest(dataset_preparations={"build_flowers": RECIPE}), "batch.yaml")
