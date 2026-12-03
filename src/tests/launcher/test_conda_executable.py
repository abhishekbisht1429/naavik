"""Where a host says its conda is."""

import copy
import json
import shlex

import pytest

from naavik.launcher.config.schema import parse_profiles
from naavik.launcher.errors import PlanError
from tests.hpc.batch_repo import compile_repo, make_repo, manifest
from tests.launcher.test_hosts_file import CURRENT

CONDA = "/opt/my tools/conda"


def host(python_environment):
    data = copy.deepcopy(CURRENT)
    data["hosts"]["cluster"]["python_environment"] = python_environment
    return data


def built(**more):
    return {"conda": {"directory": "/envs", **more}}


def plan_of(root, python_environment):
    return compile_repo(root, profile_data=host(python_environment)).plan


@pytest.fixture
def root(tmp_path):
    return make_repo(tmp_path, manifest=manifest(environment={"requirements": "requirements/hpc.txt", "python": "3.12"}))


def test_every_conda_command_uses_it_and_the_environment_stays_the_same(root):
    plain = plan_of(root, built(activate_with_conda_run=True))
    named = plan_of(root, built(activate_with_conda_run=True, conda_executable=CONDA))
    assert named.environment["key"] == plain.environment["key"]
    assert named.node("group-probes").context.launcher[:2] == (CONDA, "run")
    assert plain.node("group-probes").context.launcher[:2] == ("conda", "run")
    assert shlex.quote(CONDA) in named.node("setup").script
    # What the build reads back from the plan.
    read = json.loads(json.dumps(named.as_json()))
    assert read["environment"]["conda_executable"] == CONDA
    assert plain.as_json()["environment"]["conda_executable"] == "conda"


def test_an_existing_environment_is_activated_with_it(root):
    plan = plan_of(root, {"existing": {"path": "/env", "activate_with_conda_run": True, "conda_executable": CONDA}})
    assert plan.node("group-probes").context.launcher[:2] == (CONDA, "run")


@pytest.mark.parametrize("python_environment, message", [
    (built(conda_executable="miniconda3/bin/conda"), "conda_executable must be an absolute path"),
    (built(conda_executable=3), "conda_executable"),
    ({"existing": {"path": "/env", "conda_executable": CONDA}}, "no effect without activate_with_conda_run"),
    ({"venv": {"directory": "/envs", "base_python": "uv", "conda_executable": CONDA}}, "conda_executable"),
])
def test_where_it_cannot_be_is_refused(python_environment, message):
    with pytest.raises(PlanError, match=message):
        parse_profiles(host(python_environment), None, "hosts.yaml")
