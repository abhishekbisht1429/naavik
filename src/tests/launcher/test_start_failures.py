"""Every way an experiment can fail before its session starts leaves a trace:
its state and what it says lead to the reason. Each is a real launch on this
machine (builtin scheduler, real steps), with stand-ins for conda and uv."""

from __future__ import annotations

import json
import os
import re
import signal
import subprocess
from pathlib import Path

import pytest
import yaml

from naavik.cli import main as naavik_cli
from naavik.launcher.remote import host_runner
from tests.bridge.conftest import api, bridge_repository  # noqa: F401 (fixtures)
from tests.bridge.test_bridge_streams import read
from tests.hpc.batch_repo import PROFILE, make_repo
from tests.hpc.fake_cluster import fake_cluster  # noqa: F401 (fixture)
from tests.launcher.test_host_end_to_end import here, wait_for  # noqa: F401 (fixture)
from tests.hpc.test_end_to_end import COMPONENTS, environment, session  # noqa: F401 (fixture)

TASK = "cpu/one/000"
REQUIREMENTS = "naavik==0.5.0\n"


def stand_in(folder: Path, name: str, body: str) -> None:
    folder.mkdir(exist_ok=True)
    path = folder / name
    path.write_text(f"#!/bin/bash\n{body}\n")
    path.chmod(0o755)


@pytest.fixture
def machine(tmp_path, monkeypatch, here):  # noqa: F811
    """Where conda and uv are only what a test puts in `bin`."""
    folder = tmp_path / "bin"
    folder.mkdir()
    for tool in ("bash", "sh", "git", "python3", "cat", "tr", "base64", "ls", "date", "dirname", "mkdir", "rm", "mv",
                 "env", "sleep", "kill", "hostname", "cp", "sed", "head", "tail", "stat", "find", "chmod", "ps", "touch",
                 "sync", "id", "uname", "basename", "readlink", "realpath", "wc", "grep", "cut", "sort", "tee", "printf",
                 "true", "false", "awk", "ln", "du", "df", "tar", "gzip", "sha256sum", "mktemp"):
        found = subprocess.run(["bash", "-c", f"type -P {tool}"], capture_output=True, text=True).stdout.strip()
        if found:
            (folder / tool).symlink_to(found)
    monkeypatch.setenv("PATH", str(folder))
    monkeypatch.delenv("CONDA_EXE", raising=False)
    return folder, here


class Mission:
    def __init__(self, batch_dir: Path, capsys):
        self.batch_dir, self.name, self.capsys = batch_dir, batch_dir.name, capsys
        self.receipt = json.loads((batch_dir / "receipt.json").read_text())

    def ref(self, node):
        return self.receipt["nodes"][node]["job_ref"]

    def wait(self):
        refs = [node["job_ref"] for node in self.receipt["nodes"].values()]
        wait_for(lambda: not any(host_runner.ref_alive(ref) for ref in refs), "the jobs to end")

    def run(self, *args):
        self.capsys.readouterr()
        code = naavik_cli(list(args))
        output = self.capsys.readouterr()
        return code, output.out + output.err

    def status(self):
        return self.run("status", self.name)[1]

    def line(self, name):
        (line,) = [line for line in self.status().splitlines() if line.startswith(name)]
        return line

    def log(self, name):
        return self.run("logs", self.name, name)[1]


@pytest.fixture
def launch(machine, tmp_path, capsys):
    folder, targets = machine

    def run(python_environment, *, hooks=None, components=None, dataset=None, refused=False, ssh=None, slurm=False,
            told=False, name="m", **manifest):
        hosts = yaml.safe_load(targets.read_text())
        entry = hosts["profiles"]["cluster"]
        if "conda" in python_environment:
            entry["python_environment"] = python_environment
            del entry["env"], entry["roots"]["envs"]
        else:
            entry["env"] = python_environment
        if ssh is not None:
            del entry["local"]
            entry["ssh_host"] = ssh
        if slurm:
            entry.update(scheduler="slurm", slurm=PROFILE["profiles"]["cluster"]["slurm"])
            del entry["host"]
        entry["hooks"] = hooks or {}
        path = tmp_path / f"{name}-hosts.yaml"
        path.write_text(yaml.safe_dump(hosts))
        mission = {
            "version": 1, "name": name, "code": {"framework": "dependency", "paths": ["."]},
            "environment": {"requirements": "requirements/hpc.txt", "python": "3.12"},
            "training": {"config": "configs/train.yaml"},
            "groups": {"cpu": {"resources": {"walltime": "00:10:00", "cpus": 1, "memory": "1G"}, "max_parallel": 1,
                               "experiments": [{"name": "one"}]}}, **manifest}
        training = session()
        training["integration_dataset"].update(dataset or {})
        if "existing" in python_environment:
            del mission["environment"]
        root = make_repo(tmp_path / name, manifest=mission, requirements=REQUIREMENTS,
                         config={"sessions": [training]},
                         extra_files={"my_project/components.py": components or COMPONENTS.read_text()})
        code = naavik_cli(["launch", str(root / "batch.yaml"), "--targets", str(path), "--yes"])
        captured = capsys.readouterr()
        if refused:
            assert code != 0 and "submitted: " not in captured.out
            return captured.err
        assert code == 0, captured.err
        output = captured.out
        if told:
            return captured.out + captured.err
        return Mission(Path(output.split("submitted: ")[1].splitlines()[0]), capsys)
    return run


CONDA = {"backend": "conda", "python_source": "conda"}
UV = {"python_source": "uv"}


def never_started(mission, cause, reason=None):
    """The experiment says which step kept it from starting, and the step's
    log holds the reason."""
    mission.wait()
    line = mission.line(TASK)
    assert "not started" in line and f"naavik logs {mission.name} {cause}" in line
    if reason is not None:
        assert reason in mission.log(cause)
    code, failures = mission.run("failures", mission.name)
    assert "not started" in failures and TASK in failures
    return line


# Building the environment -----------------------------------------------------------------


@pytest.mark.parametrize("env, tool", [(CONDA, "conda"), (UV, "uv")])
def test_the_tool_that_builds_is_not_on_the_host(launch, env, tool, tmp_path):
    error = launch(env, refused=True)
    assert f"{tool} is not on this host's PATH" in error and "shell_commands_before" in error
    assert not list((tmp_path / "here").glob("batches/*"))            # nothing staged


@pytest.mark.parametrize("env, tool", [(CONDA, "conda"), (UV, "uv")])
def test_the_tool_that_builds_is_gone_when_the_job_runs(launch, machine, env, tool):
    stand_in(machine[0], tool, "exit 1")
    mission = launch(env, hooks={"setup": [f'[ -z "$TF_HOST_JOB" ] || rm -f {machine[0] / tool}']})
    line = never_started(mission, "setup", f"{tool} is not on this host's PATH")
    assert f"setup failed ({tool} is not on this host's PATH" in line
    assert "ln:" not in mission.log("setup")            # it stopped there
    record = json.loads((mission.batch_dir / "nodes" / "setup" / "record.json").read_text())
    assert (record["status"], record["node"]) == ("failed", "setup")


def test_the_conda_the_host_names_is_the_one_used(launch, machine, tmp_path, monkeypatch):
    asked = tmp_path / "asked"
    conda = tmp_path / "with space" / "conda"
    conda.parent.mkdir()
    stand_in(conda.parent, "conda", f'echo "$1" >> {asked}\nif [ "$1" = run ]; then type -P python3; exit 0; fi\n'
                                    'echo "no such channel" >&2; exit 4')
    mission = launch({"conda": {"directory": str(tmp_path / "here" / "envs"), "conda_executable": str(conda)}})
    line = never_started(mission, "setup", "no such channel")
    assert "conda create failed (exit 4)" in line
    assert asked.read_text().split() == ["run", "create"]


@pytest.mark.parametrize("packages, asked_for", [
    ([], "pip"), (["pip=25"], "pip=25"), (["conda-forge::Pip >=25"], "conda-forge::Pip >=25"), (["pipx=1"], "pip"),
])
def test_a_conda_environment_has_pip_though_conda_does_not_add_it(launch, machine, tmp_path, packages, asked_for):
    asked = tmp_path / "asked"
    stand_in(machine[0], "conda", f"""if [ "$1" = run ]; then type -P python3; exit 0; fi
printf '%s\\n' "$@" > {asked}
while [ "$1" != -p ]; do shift; done
mkdir -p "$2/bin"
printf '#!/bin/sh\\necho "installing with $*" >&2; exit 7\\n' > "$2/bin/python"
chmod +x "$2/bin/python\"""")
    never_started(launch({**CONDA, "conda_packages": packages}), "setup", "installing with -m pip")
    lines = asked.read_text().splitlines()
    assert "python=3.12" in lines and lines.count(asked_for) == 1
    assert sum(re.match(r"(.*::)?pip\b(?!x)", line, re.IGNORECASE) is not None for line in lines) == 1   # asked for once


def test_the_conda_the_host_names_is_not_there(launch, tmp_path):
    error = launch({"conda": {"directory": str(tmp_path / "here" / "envs"),
                              "conda_executable": "/nowhere/conda"}}, refused=True)
    assert "/nowhere/conda is not a program on this host" in error and "conda_executable" in error


def test_the_conda_that_creates_the_environment_cannot_be_run(launch, machine, tmp_path):
    (tmp_path / "conda").write_text("not a program\n")
    (tmp_path / "conda").chmod(0o755)
    stand_in(machine[0], "bootstrap", 'rm -f ' + str(tmp_path / "conda") + '\nexec python3 "$@"')
    mission = launch({"conda": {"directory": str(tmp_path / "here" / "envs"), "bootstrap_interpreter": "bootstrap",
                                "conda_executable": str(tmp_path / "conda")}})
    assert "cannot be run" in never_started(mission, "setup", "conda")


def test_launch_over_ssh_says_the_host_has_no_rsync(launch, machine, tmp_path, monkeypatch):
    here_only = tmp_path / "here-only"
    here_only.mkdir()
    # What ssh reaches is this machine, without the rsync it has here.
    stand_in(here_only, "ssh", f'while [ "$1" != -- ]; do shift; done; shift 2; PATH={machine[0]} exec sh -c "$*"')
    stand_in(here_only, "rsync", "exit 0")
    monkeypatch.setenv("PATH", f"{here_only}:{machine[0]}")
    error = launch({"existing": "/env"}, ssh="box", refused=True)
    assert "rsync is not installed on box" in error
    assert not list((tmp_path / "here").glob("batches/*"))


def test_on_slurm_a_tool_missing_where_one_logs_in_is_only_a_note(launch, machine, fake_cluster, monkeypatch):  # noqa: F811
    monkeypatch.setenv("PATH", f"{fake_cluster.parent / 'fake-bin'}:{machine[0]}")
    told = launch(UV, slurm=True, told=True)
    assert "submitted: " in told and "uv is not on this host's PATH" in told and "compute node" in told


@pytest.mark.parametrize("env, tool, message", [
    (CONDA, "conda", "PackagesNotFoundError: python=3.12"),
    (UV, "uv", "error: no download found for request: cpython-3.12"),
])
def test_the_tool_that_builds_fails(launch, machine, env, tool, message):
    stand_in(machine[0], tool, f'if [ "$1" = info ]; then echo /nowhere; exit 0; fi\necho "{message}" >&2\nexit 1')
    never_started(launch(env), "setup", message)


def test_the_build_is_killed_and_leaves_no_record(launch, machine):
    stand_in(machine[0], "uv", "kill -9 $PPID")
    mission = launch(UV)
    never_started(mission, "setup")
    assert "ended without a record" in mission.line("setup") and "logs/setup/" in mission.line("setup")
    assert not (mission.batch_dir / "nodes" / "setup" / "record.json").exists()


def test_the_build_is_killed_with_its_runner(launch, machine):
    stand_in(machine[0], "uv", "sleep 60")
    mission = launch(UV)
    setup = mission.ref("setup")
    wait_for(lambda: (host_runner.read_job(host_runner.state_dir(), setup) or {}).get("elements") == {"0": "running"},
             "the build to start")
    os.kill(host_runner.parse_ref(setup)[0], signal.SIGKILL)
    never_started(mission, "setup")


def test_a_command_before_the_build_fails(launch):
    mission = launch(UV, hooks={"setup": ["echo no such module >&2; exit 7"]})
    never_started(mission, "setup", "no such module")


def test_the_build_is_cancelled(launch, machine):
    stand_in(machine[0], "uv", "sleep 60")
    mission = launch(UV)
    setup = mission.ref("setup")
    wait_for(lambda: (host_runner.read_job(host_runner.state_dir(), setup) or {}).get("elements") == {"0": "running"},
             "the build to start")
    assert mission.run("cancel", mission.name, "--yes")[0] == 0
    mission.wait()
    line = mission.line(TASK)
    assert "cancelled" in line or "not started" in line
    assert "ended without a record" not in line


# After it -----------------------------------------------------------------------------------


def test_preparing_the_data_fails(launch, environment, tmp_path):  # noqa: F811
    mission = launch(
        {"existing": str(environment)}, dataset={"root": str(tmp_path / "here" / "data" / "d")},
        data={"sources": [{"name": "d", "target": {"component": "integration_dataset", "path": "root"},
                           "prepare": {"command": ["bash", "-c", "echo disk is full >&2; exit 9", "{path}"], "version": "1",
                                       "resources": {"walltime": "00:10:00", "cpus": 1, "memory": "1G"}}}]})
    (step,) = [name for name in mission.receipt["nodes"] if name.startswith("prepare-")]
    assert "command exited 9" in never_started(mission, step, "disk is full")


# Only in a job does the host say so: launch checked the same before it.
IN_JOB = '[ -z "$TF_HOST_JOB" ] || { echo no such module >&2; exit 7; }'


def test_a_command_before_the_experiment_fails(launch, environment):  # noqa: F811
    mission = launch({"existing": str(environment)}, hooks={"task": [IN_JOB]})
    mission.wait()
    line = mission.line(TASK)
    assert "ended without a record" in line and "logs/cpu/" in line
    assert "no such module" in mission.log(TASK)


def test_the_environment_breaks_after_the_launch_checked_it(launch, environment):  # noqa: F811
    mission = launch({"existing": str(environment)}, hooks={"task": [
        '[ -z "$TF_HOST_JOB" ] || export PYTHONHOME=/nowhere']})
    mission.wait()
    line = mission.line(TASK)
    assert "ended without a record" in line or "failed" in line
    assert "ModuleNotFoundError" in mission.log(TASK)


def test_the_projects_components_fail_only_in_the_job(launch, environment):  # noqa: F811
    broken = COMPONENTS.read_text() + (
        "\nimport os\nif os.environ.get('TF_HOST_JOB'):\n    raise RuntimeError('no license for this component')\n")
    mission = launch({"existing": str(environment)}, components=broken)
    mission.wait()
    assert "failed (exit" in mission.line(TASK)
    assert "no license for this component" in mission.log(TASK)
    assert "no license for this component" in mission.run("failures", mission.name)[1]


# What launch itself finds: nothing is submitted.


def test_launch_says_the_environment_is_not_there(launch, tmp_path):
    assert "nowhere/bin/python" in launch({"existing": str(tmp_path / "nowhere")}, refused=True)


def test_launch_says_what_a_command_before_the_experiment_printed(launch, environment):  # noqa: F811
    assert "no such module" in launch({"existing": str(environment)}, refused=True,
                                      hooks={"task": ["echo no such module >&2; exit 7"]})


def test_launch_says_why_the_projects_components_cannot_be_imported(launch, environment):  # noqa: F811
    broken = COMPONENTS.read_text() + "\nraise RuntimeError('no license for this component')\n"
    assert "no license for this component" in launch({"existing": str(environment)}, refused=True, components=broken)


# The bridge -------------------------------------------------------------------------------


def test_the_bridge_serves_the_reason_and_the_steps_log(launch, machine, tmp_path, monkeypatch, api):
    stand_in(machine[0], "uv", 'echo "error: no download found" >&2; exit 1')
    mission = launch(UV, name="m")
    mission.wait()
    folder = tmp_path / "config" / "naavik"
    folder.mkdir(parents=True)
    (folder / "hosts.yaml").write_text((tmp_path / "m-hosts.yaml").read_text())
    monkeypatch.setenv("XDG_CONFIG_HOME", str(tmp_path / "config"))
    found = api.get(f"/api/v1/missions/{mission.name}/experiments/{TASK}").json()["experiment"]
    assert (found["state"], found["blocked_by"], found["in_queue"]) == ("not started", "setup", False)
    found = read(api, f"/api/v1/missions/{mission.name}/experiments/setup/output")
    text = "".join(event["data"]["text"] for _, kind, data in found if kind == "events" for event in data["events"])
    assert "no download found" in text
