"""Named downloads use a component's fetch contract and the host's allocation."""

import copy

import pytest

from naavik.data import DataRequirement, requirement_key
from naavik.launcher.errors import PlanError
from tests.hpc.batch_repo import TRAINING_CONFIG, make_repo
from tests.launcher.test_data_requirements import port, requirement
from tests.launcher.test_named_datasets import REFERENCE
from tests.launcher.test_path_placeholders import compiled, flowers, host, repo


def fetching(root="/remote/flowers", **options):
    return {"download_on_host": {"root": root, **options}}


def test_a_shared_named_download_uses_one_prepare_step_and_its_own_allocation(tmp_path):
    config = copy.deepcopy(TRAINING_CONFIG)
    session = config["sessions"][0]
    session["flowers102"]["root"] = REFERENCE
    session["resources"]["flowers102#test"] = {"root": REFERENCE, "split": "test"}
    project = make_repo(tmp_path, config=config)
    specification = DataRequirement("flowers102", "root", "2")
    target = host(datasets={"flowers": fetching(runs_on={"compute_node": {"cpus": 8, "memory": "24G"}})},
                  prepare_location="login", path_map={"/remote": "/unwanted"},
                  data_modes={"default": "upload"})
    result = compiled(project, target, code_facts=port([
        requirement(specification, path="/remote/flowers"),
        requirement(specification, path="/remote/flowers", component="flowers102#test"),
    ]))
    assert set(flowers(result)) == {"/remote/flowers"}
    assert result.plan.preflight["cluster_paths"] == []
    (artifact,) = [artifact for artifact in result.plan.artifacts if artifact.kind == "prepare"]
    assert (artifact.source, artifact.location, artifact.key) == (
        "flowers", "/remote/flowers", requirement_key(specification),
    )
    assert not any(artifact.kind == "upload" for artifact in result.plan.artifacts)
    (step,) = [node for node in result.plan.nodes if node.kind == "prepare"]
    assert step.location == "job"
    assert (step.resources.cpus, step.resources.memory) == (8, "24G")
    assert all(step.id in node.depends_on for node in result.plan.nodes if node.kind == "task_set")


def test_named_download_can_run_on_login_and_keeps_the_split_under_its_root(tmp_path):
    project = repo(tmp_path, REFERENCE)
    specification = DataRequirement("flowers102", "root", "2", key={"split": "test"}, subpath="test")
    result = compiled(project, host(datasets={"flowers": fetching(runs_on="login_node")}),
                      code_facts=port([requirement(specification, path="/remote/flowers")]))
    (step,) = [node for node in result.plan.nodes if node.kind == "prepare"]
    (artifact,) = [artifact for artifact in result.plan.artifacts if artifact.kind == "prepare"]
    assert (step.location, step.resources, artifact.location) == ("login", None, "/remote/flowers/test")
    assert set(flowers(result)) == {"/remote/flowers"}
    assert result.plan.preflight["cluster_paths"] == []


def test_a_named_download_requires_the_code_check(tmp_path):
    project = repo(tmp_path, REFERENCE)
    with pytest.raises(PlanError, match=r"flowers102\.root.*datasets\.flowers\.download_on_host.*CODE_CHECK"):
        compiled(project, host(datasets={"flowers": fetching()}))


def test_all_fields_that_request_a_download_must_declare_their_data(tmp_path):
    config = copy.deepcopy(TRAINING_CONFIG)
    config["sessions"][0]["flowers102"]["root"] = REFERENCE
    config["sessions"][0]["flowers102#undeclared"] = {"root": REFERENCE, "split": "test"}
    project = make_repo(tmp_path, config=config)
    with pytest.raises(PlanError, match=r"flowers102#undeclared\.root.*needs a component data requirement"):
        compiled(project, host(datasets={"flowers": fetching()}),
                 code_facts=port([requirement(path="/remote/flowers")]))


def test_a_non_fetchable_requirement_suggests_the_other_delivery_modes(tmp_path):
    project = repo(tmp_path, REFERENCE)
    specification = DataRequirement("flowers102", "root", "1", fetchable=False)
    with pytest.raises(PlanError, match=r"datasets\.flowers\.download_on_host.*cannot be fetched.*already_on_host"):
        compiled(project, host(datasets={"flowers": fetching()}),
                 code_facts=port([requirement(specification, path="/remote/flowers")]))


def test_two_consumers_cannot_schedule_a_shared_download_differently(tmp_path):
    config = copy.deepcopy(TRAINING_CONFIG)
    config["sessions"][0]["flowers102"]["root"] = REFERENCE
    config["sessions"][0]["flowers102#test"] = {"root": "${dataset:test}", "split": "test"}
    project = make_repo(tmp_path, config=config)
    target = host(datasets={"flowers": fetching(), "test": fetching(runs_on="login_node")})
    with pytest.raises(PlanError, match="different preparation settings for the shared destination"):
        compiled(project, target, code_facts=port([
            requirement(path="/remote/flowers"),
            requirement(path="/remote/flowers", component="flowers102#test"),
        ]))


@pytest.mark.parametrize(("settings", "message"), [
    ({"root": "relative"}, "root must be an absolute path"),
    ({"root": "/remote", "runs_on": "workstation"}, "runs_on must be login_node"),
])
def test_named_download_requires_a_remote_root_and_valid_placement(settings, message):
    with pytest.raises(PlanError, match=message) as error:
        host(datasets={"flowers": {"download_on_host": settings}})
    assert "datasets.flowers.download_on_host" in str(error.value)
