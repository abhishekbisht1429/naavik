"""What a host refuses of a job's resources is said where the job says it."""

import copy

import pytest

from naavik.launcher.errors import PlanError
from tests.hpc.batch_repo import MANIFEST, compile_repo, make_repo


def refused(tmp_path, **job):
    groups = copy.deepcopy(MANIFEST["groups"])
    groups["probes"].update(job)
    root = make_repo(tmp_path, manifest={**MANIFEST, "groups": groups})
    with pytest.raises(PlanError) as error:
        compile_repo(root)
    return error.value.located


def test_missing_resources_are_named_and_located_as_the_file_has_them(tmp_path):
    (problem,) = [p for p in refused(tmp_path, resources={"gpus": 1}) if "must be given" in p.message]
    assert problem.message.startswith("jobs.probes.per_experiment: walltime, cpus, memory must be given")
    assert problem.location.path == ("jobs", "probes", "per_experiment")


def test_refused_scheduler_options_are_named_and_located_as_the_file_has_them(tmp_path):
    (problem,) = [p for p in refused(tmp_path, scheduler_options={"slurm": {"time": "1"}}) if "cannot be overridden" in p.message]
    assert problem.message.startswith("jobs.probes.scheduler_options.slurm.time")
    assert problem.location.path == ("jobs", "probes", "scheduler_options")
