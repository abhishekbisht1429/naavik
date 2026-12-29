"""A step that runs detached on the login node: its log, its ends, stopping
it, and a connection that fails while it runs. (Real processes, here.)"""

from __future__ import annotations

import json
import os
import signal
import subprocess
import sys
import time
from pathlib import Path

import pytest

from naavik.cli import main as naavik_cli
from naavik.launcher.actions.cancellation import Cancellation
from naavik.launcher.errors import HpcError
from naavik.launcher.ports.local import LocalExecutor, LocalFilesystem
from naavik.launcher.ports.ssh import TransportError
from naavik.launcher.remote.bootstrap import render_login_step
from naavik.launcher.services import login_step
from naavik.launcher.services.login_step import LoginStep, StepStopped, run_login_step
from naavik.launcher.services.status import fetch_batches, launch_notice, task_rows
from tests.hpc.fake_cluster import fake_cluster  # noqa: F401 (fixture)
from tests.hpc.services import test_artifact_services as services
from tests.hpc.test_cli_submit import probed_identity, setup as cli_setup


def wait_for(condition, what, timeout=30.0):
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        if found := condition():
            return found
        time.sleep(0.05)
    raise AssertionError(f"{what} did not happen")


class Step:
    """A mission directory with a step that runs `script`."""

    def __init__(self, tmp_path):
        self.dir = tmp_path / "mission"
        self.dir.mkdir()
        (self.dir / "login_step.py").write_text(render_login_step())
        self.step = LoginStep.of(str(self.dir), "setup")
        self.lines: list[str] = []
        self.owners: list[dict] = []

    def start_argv(self, script):
        return [sys.executable, str(self.dir / "login_step.py"), self.step.directory, self.step.log,
                "sh", "-c", script]

    def run(self, script, executor=None, **kwargs):
        kwargs.setdefault("progress", self.lines.append)
        return run_login_step(self.step, self.start_argv(script), None, executor=executor or LocalExecutor(),
                              filesystem=LocalFilesystem(), started=self.owners.append, poll=0.05, **kwargs)

    @property
    def log(self):
        return Path(self.step.log).read_bytes().decode()


@pytest.fixture
def step(tmp_path):
    made = Step(tmp_path)
    yield made
    for owner in made.owners:
        if not alive(owner["pid"]):
            continue
        Path(made.step.directory, "cancel").write_text("")
        wait_for(lambda: not alive(owner["pid"]), "the step to stop")


def alive(pid) -> bool:
    try:
        os.kill(pid, 0)
    except ProcessLookupError:
        return False
    try:
        state = Path(f"/proc/{pid}/stat").read_text()
    except FileNotFoundError:  # it ended after the signal check
        return False
    return state.rsplit(")", 1)[1].split()[0] != "Z"


def test_its_output_is_kept_and_told_line_by_line(step):
    end = step.run("echo one; printf 'drawn 1%%\\rdrawn 100%%\\n' >&2; printf 'no newline'")
    assert end.status == 0 and step.log == "one\ndrawn 1%\rdrawn 100%\nno newline"
    assert step.lines == ["setup: one", "setup: drawn 100%", "setup: no newline"]
    assert "no newline" in end.output and step.owners[0]["pid"]


def test_a_failure_has_its_status_and_the_end_of_its_output(step):
    end = step.run("echo it broke; exit 3")
    assert (end.status, end.output) == (3, "it broke") and "it broke" in step.log


def test_a_command_that_cannot_run_is_a_failure(step):
    end = run_login_step(step.step, [*step.start_argv("")[:4], "/nowhere/at/all"], None, executor=LocalExecutor(),
                         filesystem=LocalFilesystem(), progress=step.lines.append, poll=0.05)
    assert end.status == 127 and "/nowhere/at/all cannot be run" in end.output


def test_lines_are_told_while_it_runs(step, tmp_path):
    go = tmp_path / "go"

    def progress(text):
        step.lines.append(text)
        if text == "setup: first":
            assert not Path(step.step.directory, "exit.json").exists() and "first" in step.log
            go.write_text("")

    end = step.run(f"echo first; while [ ! -e {go} ]; do sleep 0.1; done; echo second", progress=progress)
    assert end.status == 0 and step.lines == ["setup: first", "setup: second"]


def test_a_large_output_is_followed_whole(step):
    end = step.run("i=0; while [ $i -lt 60000 ]; do echo line $i; i=$((i+1)); done")
    assert end.status == 0 and len(step.lines) == 60000 and step.lines[-1] == "setup: line 59999"


def test_one_started_twice_runs_once(step, tmp_path):
    executor, argv = LocalExecutor(), step.start_argv(f"echo ran >> {tmp_path}/ran; sleep 0.5")
    first, second = executor.run(argv), executor.run(argv)
    assert first.status == second.status == 0 and first.stdout == second.stdout
    assert step.run("exit 9").status == 0           # follows the one that runs
    assert (tmp_path / "ran").read_text() == "ran\n"


def test_cancelling_the_launch_stops_it_and_what_it_started(step, tmp_path):
    cancellation = Cancellation()

    def progress(text):
        cancellation.cancel()

    with pytest.raises(StepStopped, match="cancelled while setup ran on the login node; setup was stopped") as error:
        step.run(f"sleep 300 & echo $! > {tmp_path}/child; echo up; wait", progress=progress, cancellation=cancellation)
    assert error.value.stopped
    child = int((tmp_path / "child").read_text())
    wait_for(lambda: not alive(child), "its child to end")


def test_one_that_ignores_being_told_to_stop_is_killed(step, monkeypatch):
    cancellation = Cancellation()
    with pytest.raises(StepStopped, match="setup was stopped"):
        step.run("trap '' TERM; echo up; while :; do sleep 0.2; done",
                 progress=lambda text: cancellation.cancel(), cancellation=cancellation)


def test_one_that_cannot_be_asked_to_stop_may_still_run(step):
    class NoWrites(LocalFilesystem):
        def write(self, path, data):
            raise HpcError("no space left")

    cancellation = Cancellation()
    with pytest.raises(StepStopped, match="could not be asked to stop .no space left.; it may still run") as error:
        run_login_step(step.step, step.start_argv("echo up; sleep 60"), None, executor=LocalExecutor(),
                       filesystem=NoWrites(), progress=lambda text: cancellation.cancel(),
                       cancellation=cancellation, started=step.owners.append, poll=0.05)
    assert not error.value.stopped and alive(step.owners[0]["pid"])


def test_a_ctrl_c_stops_it_and_says_so(step):
    told = []

    def progress(text):
        raise KeyboardInterrupt

    with pytest.raises(KeyboardInterrupt):
        step.run("echo up; sleep 300", progress=progress, interrupted=lambda *how: told.append(how))
    assert told == [(True, "setup was stopped")]


def test_killed_outright_it_died_without_a_record(step):
    def progress(text):
        os.kill(step.owners[0]["pid"], signal.SIGKILL)

    with pytest.raises(HpcError, match="died without a record: process .* is gone(.|\n)*last words"):
        step.run("echo last words; sleep 1", progress=progress)


def test_stopped_by_its_host_it_says_so(step):
    def progress(text):
        os.kill(step.owners[0]["pid"], signal.SIGTERM)

    end = step.run("echo up; sleep 300", progress=progress)
    assert end.status != 0 and "the host stopped it (SIGTERM)" in end.output


class Elsewhere(LocalExecutor):
    """Every look lands on another login node: its process is not there."""

    def run(self, argv, context=None, timeout=None):
        if argv[:2] == ["sh", "-c"] and argv[2] == login_step._LOOK:
            argv = [*argv[:-2], "another-login-node", argv[-1]]
        return super().run(argv, context, timeout)


def test_a_look_from_another_login_node_is_not_a_death(step):
    assert step.run("echo up; sleep 1.5", executor=Elsewhere()).status == 0


def test_without_a_heartbeat_it_died_whichever_node_looks(step):
    now = [0.0]

    def clock():
        now[0] += 30.0
        return now[0]

    with pytest.raises(HpcError, match="gave no sign of life"):
        step.run("sleep 60", executor=Elsewhere(), clock=clock)


class Failing(LocalExecutor):
    """The connection fails for calls `fail` (the start is call 1)."""

    def __init__(self, fail, error=None):
        self.fail, self.calls = fail, 0
        self.error = error or TransportError("cluster", "connection reset")

    def run(self, argv, context=None, timeout=None):
        self.calls += 1
        if self.calls in self.fail:
            if self.calls == 1:
                super().run(argv, context, timeout)      # it started; its answer was lost
            raise self.error
        return super().run(argv, context, timeout)


def test_a_dropped_connection_does_not_end_it(step):
    end = step.run("echo one; sleep 1; echo two", executor=Failing({2, 3, 4}))
    assert end.status == 0 and "setup: one" in step.lines and "setup: two" in step.lines
    lost = [line for line in step.lines if "cannot be reached (connection reset)" in line]
    assert len(lost) == 1 and "last contact" in lost[0] and "goes on there" in lost[0]
    assert "setup: the host answers again" in step.lines


def test_a_connection_that_hangs_is_one_that_failed(step):
    hangs = Failing({2}, subprocess.TimeoutExpired("ssh", 60))
    assert step.run("sleep 0.5", executor=hangs).status == 0
    assert any("no answer in 60 s" in line for line in step.lines)


def test_a_start_whose_answer_was_lost_is_not_a_second_start(step, tmp_path):
    end = step.run(f"echo ran >> {tmp_path}/ran", executor=Failing({1}))
    assert end.status == 0 and (tmp_path / "ran").read_text() == "ran\n"


def test_a_host_that_cannot_be_reached_at_all_fails_the_start(tmp_path):
    made = Step(tmp_path)

    class Unreachable(LocalExecutor):
        def run(self, argv, context=None, timeout=None):
            raise TransportError("cluster", "no route")

    with pytest.raises(TransportError):
        made.run("true", executor=Unreachable())
    assert not Path(made.step.directory).exists()


def test_a_silent_step_is_said_to_be_silent_and_left_running(step, monkeypatch):
    monkeypatch.setattr(login_step, "SILENCE", 0.5)
    end = step.run("sleep 3; echo done")
    said = [line for line in step.lines if "no output for" in line]
    assert end.status == 0 and 1 <= len(said) <= 5 and "still running (process" in said[0]


# In a launch ---------------------------------------------------------------------------


def test_the_builds_log_is_the_missions_and_naavik_logs_prints_it(fake_cluster, tmp_path, monkeypatch, capsys):  # noqa: F811
    root, path = cli_setup(tmp_path, monkeypatch)
    identity = probed_identity(path, capsys)
    root, path = cli_setup(tmp_path / "second", monkeypatch, identity)
    assert naavik_cli(["launch", str(root / "batch.yaml"), "--hosts-file", str(path), "--yes"]) == 0
    output = capsys.readouterr().out
    # The launch ends once the build is started; the build goes on there.
    assert "started setup on the login node" in output and "naavik status" in output
    batch_dir = Path(output.split("submitted: ")[1].splitlines()[0])
    receipt = json.loads((batch_dir / "receipt.json").read_text())
    setup = receipt["nodes"]["setup"]
    assert (setup["job_ref"], setup["log"]) == ("login:setup", "logs/setup/login.out")
    end = wait_for(lambda: _json(batch_dir / "nodes" / "setup" / "login" / "exit.json"), "the build's end", 300)
    # It succeeded, and released the groups held for it.
    assert end["status"] == 0 and end["dependents"]["action"] == "release"
    assert all(result["ok"] for result in end["dependents"]["results"].values())
    assert "environment ready" in (batch_dir / "logs" / "setup" / "login.out").read_text()
    assert naavik_cli(["logs", batch_dir.name, "setup"]) == 0
    assert "environment ready" in capsys.readouterr().out


def _json(path: Path):
    try:
        return json.loads(path.read_text())
    except (FileNotFoundError, ValueError):
        return None


class LoginExecutor(services.ScriptedExecutor):
    """The launch's other questions as scripted; the step itself, `script`,
    started detached for real (with its dependents)."""

    def __init__(self, plan, script):
        super().__init__(plan)
        self.script, self.local = script, LocalExecutor()

    def run(self, argv, context=None, timeout=None):
        if "--detach" in argv:
            directory, log = argv[argv.index("--detach") + 1:][:2]
            dependents = argv[argv.index("--dependents") + 1]
            runner = Path(self.plan.batch_dir, "login_step.py")
            runner.write_text(render_login_step())
            return self.local.run([sys.executable, str(runner), "--dependents", dependents, directory, log,
                                   "sh", "-c", self.script])
        if argv[:2] == ["sh", "-c"]:
            return self.local.run(argv, None, timeout)
        return super().run(argv, context, timeout)


def launch(tmp_path, script, progress=lambda text: None, **kwargs):
    compiled = services.compiled_for(tmp_path, setup_location="login")
    executor = LoginExecutor(compiled.plan, script)
    receipt, submitter = services.run(compiled, tmp_path, executor=executor, progress=progress, **kwargs)
    return receipt, submitter, executor


def saved(tmp_path) -> dict:
    (path,) = (tmp_path / "receipts").glob("*.json")
    return json.loads(path.read_text())


def rows_of(receipt: dict) -> dict:
    files = fetch_batches(LocalExecutor(), [receipt["batch_dir"]]).get(receipt["batch_dir"])
    return {row.name: row for row in task_rows(receipt, files, {})}


def test_the_launch_ends_once_the_step_runs_and_status_follows_it(tmp_path):
    flag = tmp_path / "go-on"
    receipt, _, _ = launch(tmp_path, f"echo building; while [ ! -e {flag} ]; do sleep 0.1; done; exit 1")
    # Handed over: the launch is done while the step still runs there.
    assert receipt.status == "submitted"
    node = receipt.node("setup")
    assert node["status"] == "submitted" and node["log"] == "logs/setup/login.out"
    row = wait_for(lambda: (r := rows_of(receipt.data)["setup"]).state == "running" and r, "the step running")
    assert row.live and "on the login node" in row.detail and row.log == "logs/setup/login.out"
    flag.touch()
    ended = wait_for(lambda: (r := rows_of(receipt.data)["setup"]).state != "running" and r, "the step's end")
    assert not ended.live and ended.log == "logs/setup/login.out"
    assert "building" in Path(receipt.data["batch_dir"], "logs/setup/login.out").read_text()


def test_a_launch_cancelled_before_the_hand_over_starts_nothing(tmp_path):
    cancellation = Cancellation()
    cancellation.cancel()
    with pytest.raises(HpcError):
        launch(tmp_path, "echo never", cancellation=cancellation)
    ended = saved(tmp_path)
    # Staged, nothing handed over: no job, and no step started.
    assert ended["status"] == "staged" and ended["submission_order"] == []
    assert ended["nodes"]["setup"]["status"] == "pending"
    assert not list(Path(ended["batch_dir"]).glob("nodes/*/login"))


def test_a_ctrl_c_during_the_hand_over_cancels_the_held_jobs_and_starts_no_step(tmp_path):
    submitter = services.FakeSubmitter()

    def progress(text):
        if text.startswith("submitted group-probes"):
            raise KeyboardInterrupt

    with pytest.raises(KeyboardInterrupt):
        launch(tmp_path, "echo never", progress, submitter=submitter)
    ended = saved(tmp_path)
    assert ended["status"] == "failed" and "no jobs left submitted" in ended["error"]
    assert submitter.cancelled == ["1000"]
    assert not Path(ended["batch_dir"], "nodes/setup/login").exists()


def test_a_data_step_on_the_login_node_stages_what_runs_it(tmp_path):
    compiled = services.prepare_batch(tmp_path, prepare_location="login", setup_location="login")
    receipt, _ = services.run(compiled, tmp_path)
    assert receipt.status == "submitted" and Path(compiled.plan.batch_dir, "login_step.py").is_file()
