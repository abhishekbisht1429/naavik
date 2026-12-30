"""A host names the torch build its GPUs need; it gets the project's
requirements file of that build."""

import copy
import json

import pytest

from naavik.config_files.graph import read_config_file_graph
from naavik.launcher.config.config_file_kinds import REPOSITORY_KINDS
from naavik.launcher.config.schema import parse_profiles
from naavik.launcher.errors import PlanError
from tests.hpc.batch_repo import REQUIREMENTS, compile_repo, make_repo, manifest
from tests.launcher.test_hosts_file import CURRENT

CU126 = "requirements/cu126.txt"
CU126_PINS = "torch==2.13.0+cu126\ntorchvision==0.28.0+cu126\ntraining-framework==0.5.0\n"


def host(**more):
    data = copy.deepcopy(CURRENT)
    data["hosts"]["cluster"]["python_environment"] = {"conda": {"directory": "/envs", **more}}
    return data


def repo(tmp_path, builds, pins=CU126_PINS):
    data = manifest()
    del data["environment"]
    data["python_packages"] = {"requirements_file": "requirements/hpc.txt", "python_version": "3.12",
                               **({} if builds is None else {"torch_builds": builds})}
    return make_repo(tmp_path, manifest=data, extra_files={CU126: pins})


def environment(root, **more):
    return compile_repo(root, profile_data=host(**more)).plan.environment


def test_each_host_gets_the_file_of_its_build(tmp_path):
    root = repo(tmp_path, {"cu126": CU126})
    v100, default = environment(root, torch_build="cu126"), environment(root)
    assert (v100["requirements"], default["requirements"]) == (CU126, "requirements/hpc.txt")
    # Built beside each other, and the plan says which build it is.
    assert v100["key"] != default["key"] and v100["location"] != default["location"]
    assert json.loads(json.dumps(v100))["torch_build"] == "cu126"


def test_hosts_that_name_none_are_as_before(tmp_path):
    with_builds = environment(repo(tmp_path / "a", {"cu126": CU126}))
    assert with_builds["key"] == environment(repo(tmp_path / "b", None))["key"]


@pytest.mark.parametrize("builds, pins, message", [
    (None, CU126_PINS, "needs the torch build cu126.*no requirements file for it.*update-requirements --torch-build cu126"),
    ({"cu130": CU126}, CU126_PINS, r"torch_builds: cu130"),
    ({"cu126": "requirements/gone.txt"}, CU126_PINS, r"python_packages.torch_builds.cu126 'requirements/gone.txt' does not exist"),
    # The file of another build would be found out only once the GPU is used.
    ({"cu126": CU126}, REQUIREMENTS, r"does not install the torch build cu126: it pins torch 2.13.0"),
    ({"cu126": CU126}, CU126_PINS.replace("0.28.0+cu126", "0.28.0"), "it pins torchvision 0.28.0"),
    ({"cu126": CU126}, "training-framework==0.5.0\n", "it does not pin torch"),
])
def test_a_launch_without_that_build_is_refused(tmp_path, builds, pins, message):
    with pytest.raises(PlanError, match=message):
        environment(repo(tmp_path, builds, pins), torch_build="cu126")


def test_a_torch_compiled_by_oneself_is_pinned_by_its_address(tmp_path):
    wheel = f"torch @ https://example.org/torch.whl#sha256={'0' * 64}\ntraining-framework==0.5.0\n"
    assert environment(repo(tmp_path, {"cu126": CU126}, wheel), torch_build="cu126")["requirements"] == CU126


@pytest.mark.parametrize("builds, message", [
    ("cu126", "must be a mapping of torch builds"),
    ({"+cu126": CU126}, "must be the name of a torch build"),
    ({"cu126": 3}, "torch_builds.cu126 must be a non-empty string"),
    ({"cu126": "requirements/hpc.txt"}, "is named twice"),
    ({"cu126": CU126, "cu130": CU126}, "is named twice"),
])
def test_what_the_project_cannot_say(tmp_path, builds, message):
    with pytest.raises(PlanError, match=message):
        environment(repo(tmp_path, builds))


@pytest.mark.parametrize("python_environment, message", [
    ({"conda": {"directory": "/envs", "torch_build": 126}}, "must be the name of a torch build"),
    ({"venv": {"directory": "/envs", "base_python": "uv", "torch_build": "CUDA 12.6"}}, "must be the name of a torch build"),
    # Nothing is installed in an environment that is there already.
    ({"existing": {"path": "/env", "torch_build": "cu126"}}, "unknown field 'torch_build'"),
])
def test_what_a_host_cannot_say(python_environment, message):
    data = copy.deepcopy(CURRENT)
    data["hosts"]["cluster"]["python_environment"] = python_environment
    with pytest.raises(PlanError, match=message):
        parse_profiles(data, None, "hosts.yaml")


def test_the_config_graph_shows_each_file(tmp_path):
    project = f"python_packages: {{requirements_file: requirements/hpc.txt, torch_builds: {{cu126: {CU126}}}}}\n"
    root = make_repo(tmp_path, extra_files={"naavik-project.yaml": project, CU126: CU126_PINS})
    graph = read_config_file_graph(root, REPOSITORY_KINDS)
    assert {graph.file(name).kind for name in ("requirements/hpc.txt", CU126)} == {"requirements"}
