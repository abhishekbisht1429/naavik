"""A component that needs a Python distribution naavik does not install
with itself (the `tensorboard` resource: `naavik[tensorboard]`) says so,
and `validate` refuses a mission whose built environment would not have it,
rather than its jobs failing on the cluster after their wait in the queue."""

from __future__ import annotations

import copy

import pytest

from naavik.components.optional import TENSORBOARD
from naavik.launcher.compile.compiler import CodeFacts, TaskDistribution, compile_plan
from naavik.launcher.config.schema import parse_profiles
from naavik.launcher.errors import PlanError
from naavik.launcher.evaluate import evaluate
from naavik.launcher.ports.repository import GitRepository
from tests.hpc.batch_repo import CLOCK, PROFILE, REQUIREMENTS, FakeFacts, make_repo, manifest
from tests.launcher.test_hosts_file import CURRENT


def _session(tmp_path, **components):
    return {"sessions": [{"session_config": {
        "rng_seed": 1, "sessions_dir": str(tmp_path), "max_iterations": 1,
        "components_package": "tests.data.data_components", "show_execution_graph": False},
        **components}]}


def test_the_code_check_reports_the_distribution_a_component_needs(tmp_path):
    found = evaluate([{"name": "g/e/000", "config": _session(tmp_path, tensorboard={"serve": False})},
                      {"name": "g/e/001", "config": _session(tmp_path)}])
    assert found["tasks"]["g/e/000"]["problems"] == []
    assert found["tasks"]["g/e/000"]["distributions"] == [
        {"session": 0, "component": "tensorboard", "name": "tensorboard", "extra": "tensorboard"}]
    assert found["tasks"]["g/e/001"]["distributions"] == []


def _compile(root, profile=PROFILE):
    def needing_tensorboard(sha, manifest, managed, tasks):
        return CodeFacts(distributions={
            name: (TaskDistribution(0, "tensorboard", TENSORBOARD.name, TENSORBOARD.extra),)
            for name, _ in tasks})

    return compile_plan(manifest_path="batch.yaml", repository=GitRepository(root),
                        profile=parse_profiles(profile, None, "profiles.yaml"),
                        facts=FakeFacts(root), clock=CLOCK, code_facts=needing_tensorboard)


def test_a_built_environment_without_the_distribution_is_refused_naming_the_extra(tmp_path):
    with pytest.raises(PlanError) as refused:
        _compile(make_repo(tmp_path))
    message = str(refused.value)
    assert "tensorboard of " in message and "needs the Python distribution 'tensorboard'" in message
    assert "'requirements/hpc.txt' does not pin it" in message
    assert "naavik[tensorboard]" in message


def test_a_built_environment_pinning_the_distribution_is_accepted(tmp_path):
    compiled = _compile(make_repo(tmp_path, requirements=REQUIREMENTS + "tensorboard==2.18.0\n"))
    assert not [note for note in compiled.plan.notes if "tensorboard" in note]


def test_a_conda_package_of_the_built_environment_counts(tmp_path):
    hosts = copy.deepcopy(CURRENT)
    hosts["hosts"]["cluster"]["python_environment"] = {"conda": {"directory": "/envs"}}
    root = make_repo(tmp_path, manifest=manifest(environment={
        "requirements": "requirements/hpc.txt", "python": "3.12",
        "conda_packages": ["conda-forge::tensorboard>=2.15"]}))
    _compile(root, hosts)


def test_an_existing_environment_is_not_checked_and_that_is_said(tmp_path):
    profile = copy.deepcopy(PROFILE)
    profile["profiles"]["cluster"]["env"] = {"existing": "/home/me/env"}
    compiled = _compile(make_repo(tmp_path), profile)
    assert any("needs the Python distribution 'tensorboard'" in note and "existing environment" in note
               for note in compiled.plan.notes)
