"""Opt-in smoke test of login preparation against a Slurm host over SSH."""

from __future__ import annotations

import json
import os
import posixpath
import time

import pytest

from naavik.launcher.actions.hosts import HostSelection, load_host
from naavik.launcher.actions.reporting import RecordingReporter
from naavik.launcher.compile.plan import ExecutionContext, JobNode
from naavik.launcher.config.schema import parse_resources
from naavik.launcher.errors import Problems
from naavik.launcher.ports.shell import exec_script
from naavik.launcher.ports.targets import ports_for, target_of_profile
from naavik.launcher.remote.bootstrap import render_login_step
from naavik.launcher.scheduler import get_scheduler


HOST = os.environ.get("NAAVIK_SMOKE_SLURM_HOST")
SCRATCH = os.environ.get("NAAVIK_SMOKE_SLURM_SCRATCH")
pytestmark = pytest.mark.skipif(
    not HOST or not SCRATCH,
    reason="set NAAVIK_SMOKE_SLURM_HOST and NAAVIK_SMOKE_SLURM_SCRATCH to use a live Slurm cluster",
)

BUILD = """
import json, os, subprocess, sys, time
from pathlib import Path
directory, case = Path(sys.argv[1]), sys.argv[2]
while not (directory / "start-build").exists():
    time.sleep(0.5)
record = directory / "nodes/setup/record.json"
if case == "success":
    subprocess.run([sys.executable, "-m", "venv", "--without-pip", str(directory / "env")], check=True)
    result = {"status": "built"}
else:
    result = {"status": "failed", "error": "smoke fixture failed setup"}
pending = record.with_suffix(".tmp")
pending.write_text(json.dumps(result))
os.replace(pending, record)
sys.exit(case != "success")
"""


def wait_for(check, message):
    deadline = time.monotonic() + float(os.environ.get("NAAVIK_SMOKE_SLURM_TIMEOUT", "300"))
    while not (result := check()):
        if time.monotonic() >= deadline:
            pytest.fail(message)
        time.sleep(2)
    return result


def read_json(files, path):
    data = files.read(path)
    return json.loads(data) if data else None


@pytest.mark.parametrize("case", ["success", "failure", "cancel_setup"])
def test_login_preparation_on_live_slurm(case):
    profile = load_host(HostSelection(host=HOST), RecordingReporter())
    assert profile.scheduler == "slurm" and not profile.local, "choose an SSH Slurm profile"
    assert posixpath.isabs(SCRATCH) and posixpath.normpath(SCRATCH) != "/", "choose a writable scratch directory"
    ports = ports_for(target_of_profile(profile))
    executor, files = ports.executor, ports.filesystem
    created = executor.run(["mktemp", "-d", "--", f"{SCRATCH.rstrip('/')}/naavik-setup-smoke.XXXXXXXX"])
    assert created.status == 0, created.stderr
    directory = created.stdout.strip().splitlines()[-1]
    print(f"Slurm fixture directory {directory}", flush=True)
    bundle = get_scheduler("slurm")
    scheduler = bundle.submitter(executor)
    dialect = bundle.dialect(profile.scheduler_settings)
    problems = Problems()
    resources = parse_resources({"walltime": "00:05:00", "cpus": 1, "memory": "1G"}, "smoke", problems)
    problems.raise_if_any()
    python = profile.env.bootstrap_python or "python3"
    environment = f"{directory}/env"
    context = ExecutionContext(
        phase="setup", interpreter=python, environment=environment, working_directory=directory,
        pythonpath=(), set_variables=(), unset_variables=(), hooks=profile.hooks["common"],
    )
    setup = JobNode("setup", "setup", "job", (), context, resources)
    task = JobNode("consumer", "prepare", "job", (), context, resources)
    setup_script = f"{directory}/nodes/setup/setup.sbatch"
    task_script = f"{directory}/nodes/consumer/consumer.sbatch"
    prep = f"{directory}/nodes/prepare/login"
    prep_log = f"{directory}/logs/prepare/login.out"
    dependencies = f"{directory}/nodes/prepare/dependents.json"
    for folder in ("nodes/setup", "nodes/consumer", "logs/setup", "logs/consumer", "logs/prepare"):
        files.makedirs(f"{directory}/{folder}")
    name = posixpath.basename(directory)
    files.write(setup_script, dialect.render(setup, name, directory, [python, "-c", BUILD, directory, case], None).encode())
    files.write(task_script, dialect.render(
        task, name, directory, ["sh", "-ec", 'test -f "$1/prepared"; touch "$1/experiment"', "sh", directory],
        None,
    ).encode())
    files.write(f"{directory}/login_step.py", render_login_step().encode())
    refs = []
    start_requested = False
    try:
        setup_ref = scheduler.submit(setup, setup_script, [])
        refs.append(setup_ref)
        # The login preparation exclusively holds this job. A second scheduler dependency
        # would mask whether cancellation came from the login supervisor.
        task_ref = scheduler.submit(task, task_script, [], held=True)
        refs.append(task_ref)
        files.write(dependencies, json.dumps({
            "scheduler": "slurm", "batch_dir": directory,
            "after_jobs": {"setup": setup_ref}, "release": [task_ref],
        }).encode())
        interpreter = f"{environment}/bin/python"
        prepare_context = ExecutionContext(
            phase="prepare", interpreter=interpreter, environment=environment, working_directory=directory,
            pythonpath=(), set_variables=(), unset_variables=(), hooks=profile.hooks["common"],
        )
        start_requested = True
        started = executor.run([
            python, f"{directory}/login_step.py", "--dependents", dependencies, prep, prep_log,
            "bash", "-c", exec_script(prepare_context), "bash", interpreter, "-c",
            "from pathlib import Path; Path('prepared').touch()",
        ], context)
        assert started.status == 0, started.stderr
        wait_for(lambda: files.read(f"{prep}/waiting"), f"preparation did not wait in {directory}")
        assert not files.exists(f"{environment}/bin/python")
        assert not files.exists(f"{directory}/prepared")
        if case == "cancel_setup":
            assert scheduler.cancel(setup_ref).ok
        else:
            files.write(f"{directory}/start-build", b"")
        end = wait_for(lambda: read_json(files, f"{prep}/exit.json"), f"preparation did not end in {directory}")
        action = end["dependents"]
        assert action["results"][task_ref]["ok"], action
        if case == "success":
            assert end["status"] == 0 and action["action"] == "release", end
            wait_for(lambda: files.exists(f"{directory}/experiment"), f"held job did not run in {directory}")
        else:
            assert end["status"] != 0 and action["action"] == "cancel", end
            assert not files.exists(f"{directory}/prepared")
            assert not files.exists(f"{directory}/experiment")
    finally:
        if start_requested and files.exists(prep) and not files.exists(f"{prep}/exit.json"):
            files.write(f"{prep}/cancel", b"")
        for ref in reversed(refs):
            scheduler.cancel(ref)
