"""`naavik launch --session CONFIG`: one config as a one-task batch built from the project
file, launched like any batch and followed to its end."""

from __future__ import annotations

import json
import re
from pathlib import Path

import pytest
import yaml

from tests.hpc.batch_repo import make_repo
from tests.hpc.test_end_to_end import COMPONENTS, environment, session  # noqa: F401 (fixture)
from tests.launcher.test_host_end_to_end import here  # noqa: F401 (fixture)
from naavik.cli import main as naavik_cli
from naavik.launcher.config.schema import PROJECT_FILE, RunDefaults
from naavik.launcher.errors import HpcError
from naavik.launcher.services.follow import DETACHED, Follower
from naavik.launcher.services.quick_run import parse_override, run_manifest
from naavik.launcher.services.status import Row

RESOURCES = {"walltime": "00:10:00", "cpus": 2, "memory": "4G"}


@pytest.fixture(autouse=True)
def code_check_on(monkeypatch):
    monkeypatch.setenv("TRAINING_FRAMEWORK_CODE_CHECK", "1")


def project(tmp_path, run_defaults=None, with_project_file=True):
    files = {"my_project/components.py": COMPONENTS.read_text(),
             "configs/model/base.yaml": yaml.safe_dump({"sessions": [session()]})}
    shared = {"code": {"framework": "dependency", "paths": ["."]},
              "run_defaults": run_defaults or {"resources": RESOURCES}}
    if with_project_file:
        files[PROJECT_FILE] = yaml.safe_dump(shared)
    return make_repo(tmp_path, extra_files=files)


def run(root, targets, *extra):
    return naavik_cli(["launch", "--session", str(root / "configs" / "model" / "base.yaml"),
                   "--targets", str(targets), *extra])


def batch_dir_of(output: str) -> Path:
    return Path(output.split("submitted: ")[1].splitlines()[0])


# The manifest it builds -----------------------------------------------------------------------


@pytest.mark.parametrize("text, item", [
    ("session_config.max_iterations=5", {"path": "session_config.max_iterations", "value": 5}),
    ("optimizer:optimizer.kwargs.lr=3.0e-4",
     {"component": "optimizer", "path": "optimizer.kwargs.lr", "value": 3e-4}),
    # Read as session files are: `3e-4` is a float there too.
    ("optimizer:optimizer.kwargs.lr=3e-4",
     {"component": "optimizer", "path": "optimizer.kwargs.lr", "value": 3e-4}),
    ("note='3e-4'", {"path": "note", "value": "3e-4"}),
    ("a.b=[1, 2]", {"path": "a.b", "value": [1, 2]}),
    ("a.b=", {"path": "a.b", "value": None}),
])
def test_override_forms(text, item):
    assert parse_override(text) == item


@pytest.mark.parametrize("text", ["no-equals", "=5", ":path=1", "model:=1", "a=[unclosed"])
def test_a_malformed_override_is_refused(text):
    with pytest.raises(HpcError, match="--override"):
        parse_override(text)


def test_the_options_override_run_defaults():
    defaults = RunDefaults({"gpus": 1, "walltime": "04:00:00", "memory": "8G"}, 2, None)
    manifest = run_manifest(config="configs/vit attn.yaml", project=PROJECT_FILE,
                            run_defaults=defaults, overrides=[], note="why", gpus=0,
                            walltime="00:05:00")
    job = manifest["jobs"]["run"]
    assert job["per_experiment"] == {"gpus": 0, "walltime": "00:05:00", "memory": "8G"}
    assert job["max_parallel_experiments"] == 2
    assert job["recipes"] == [{"name": "vit-attn", "overrides": []}]
    assert manifest["note"] == "why" and manifest["project_file"] == PROJECT_FILE


# Following ------------------------------------------------------------------------------------


class Script:
    """A task that is live for `live_polls` polls, then ends in `final`; its
    log grows by one line per poll."""

    def __init__(self, final, live_polls=2, interrupts=()):
        self.final, self.live_polls, self.interrupts = final, live_polls, list(interrupts)
        self.polls, self.cancels, self.out, self.said = 0, 0, b"", []
        self.log = b""

    def rows(self):
        self.polls += 1
        self.log += f"line {self.polls}\n".encode()
        live = self.polls <= self.live_polls and not self.cancels
        return [Row("setup", "", "done", ""),
                Row("run/x/000", "", "running" if live else self.final, "", live)]

    def sleep(self, _):
        if self.interrupts and self.interrupts.pop(0):
            raise KeyboardInterrupt

    def follower(self):
        return Follower(task="run/x/000", rows=self.rows, log=lambda: "log",
                        read=lambda path, offset: self.log[offset:],
                        cancel=self.cancel, write=self.write, say=self.said.append,
                        interval=0, sleep=self.sleep)

    def cancel(self):
        self.cancels += 1

    def write(self, chunk):
        self.out += chunk


@pytest.mark.parametrize("final, status", [("done", 0), ("failed (exit 3)", 3),
                                           ("failed (exit -9)", 1), ("interrupted", 1),
                                           ("ended without a record", 1)])
def test_a_followed_task_gives_its_exit_status_and_whole_log(final, status):
    script = Script(final)
    outcome = script.follower().run()
    assert (outcome.status, outcome.state) == (status, final)
    assert script.out == script.log                       # every byte, once, in order


def test_the_first_ctrl_c_cancels_and_keeps_following():
    script = Script("cancelled", live_polls=10, interrupts=[True])
    outcome = script.follower().run()
    assert script.cancels == 1 and outcome.cancelled and outcome.state == "cancelled"
    assert script.said == ["cancelling the experiment (Ctrl-C again to stop following)"]


def test_the_second_ctrl_c_detaches():
    script = Script("cancelled", live_polls=10, interrupts=[True, True])
    script.cancel = lambda: None                           # the task does not stop
    outcome = script.follower().run()
    assert outcome.status == DETACHED and outcome.state is None
    assert script.said[-1] == "detached; the experiment was asked to stop"


def test_an_unknown_task_is_an_error():
    follower = Follower(task="nope", rows=lambda: [], log=lambda: None, read=None,
                        cancel=None, write=None, say=None)
    with pytest.raises(HpcError, match="'nope' is not an experiment"):
        follower.run()


# End to end on this machine -------------------------------------------------------------------


def test_a_run_is_followed_to_its_end(tmp_path, here, capsys):
    root = project(tmp_path)
    assert run(root, here, "--yes", "--note", "baseline",
               "--override", "session_config.max_iterations=2") == 0
    out = capsys.readouterr().out
    assert "following run/base/000" in out
    assert "finished: exit 0 (ok)" in out                 # the task's log, followed
    assert out.rstrip().endswith("run/base/000: done")
    batch_dir = batch_dir_of(out)
    receipt = json.loads((batch_dir / "receipt.json").read_text())
    assert receipt["description"] == "baseline" and receipt["manifest"] == \
        "naavik launch --session configs/model/base.yaml"
    config = yaml.safe_load((batch_dir / "tasks" / "run" / "base" / "000" / "config.yaml").read_text())
    assert config["sessions"][0]["session_config"]["max_iterations"] == 2


def test_the_note_reaches_the_runs_record(tmp_path, here, capsys):
    root = project(tmp_path)
    assert run(root, here, "--yes", "--note", "attention pooling") == 0
    mission = batch_dir_of(capsys.readouterr().out).name
    assert naavik_cli(["runs", "list", "--mission", mission]) == 0
    run_id = capsys.readouterr().out.splitlines()[1].split()[0]
    assert naavik_cli(["runs", "show", run_id, "--mission", mission]) == 0
    assert "note     attention pooling" in capsys.readouterr().out


def test_a_failing_run_exits_with_its_status(tmp_path, here, capsys):
    # An optimizer argument's value is checked only by torch, when it builds
    # the optimizer: the check passes, the task fails.
    root = project(tmp_path)
    status = run(root, here, "--yes", "--override", "optimizer:optimizer.kwargs.lr=fast")
    out = capsys.readouterr().out
    assert status == 1 and "run/base/000: failed (exit 1)" in out


def test_an_unknown_optimizer_is_refused_before_launch(tmp_path, here, capsys):
    root = project(tmp_path)
    status = run(root, here, "--yes", "--override", "optimizer:optimizer.name=NoSuchOptimizer")
    captured = capsys.readouterr()
    assert status == 2 and "Unknown optimizer class: NoSuchOptimizer" in captured.err
    assert "submitted" not in captured.out


def test_detach_returns_once_launched(tmp_path, here, capsys):
    root = project(tmp_path)
    assert run(root, here, "--yes", "--detach") == 0
    out = capsys.readouterr().out
    assert "following" not in out
    assert re.search(r"^follow: naavik logs \S+ run/base/000 --follow$", out, re.M)


def test_launch_says_where_the_sessions_are_instead_of_sessions_dir(tmp_path, here, capsys):
    root = project(tmp_path)
    assert run(root, here, "--yes", "--detach") == 0
    out = capsys.readouterr().out
    batch_dir = batch_dir_of(out)
    assert (f"note: each experiment's sessions are in {batch_dir}/tasks/<experiment>/sessions: "
            "a mission sets session_config.sessions_dir; the session file's value is not "
            "used") in out


def test_run_defaults_choose_the_target(tmp_path, here, capsys):
    targets = yaml.safe_load(here.read_text())
    targets["profiles"]["elsewhere"] = targets["profiles"]["cluster"]
    targets["default"] = "nowhere"                        # the file's default would fail
    here.write_text(yaml.safe_dump(targets))
    root = project(tmp_path, run_defaults={"resources": RESOURCES, "target": "elsewhere"})
    assert run(root, here, "--yes", "--detach") == 0


def test_without_a_project_file_it_is_named(tmp_path, here, capsys):
    root = project(tmp_path, with_project_file=False)
    assert run(root, here, "--yes") == 2
    assert f"naavik launch --session needs a project file: {root.resolve() / PROJECT_FILE}" in \
        capsys.readouterr().err


def test_a_config_outside_the_repository_is_refused(tmp_path, here, capsys):
    root = project(tmp_path / "repo")
    outside = tmp_path / "elsewhere.yaml"
    outside.write_text("sessions: []\n")
    assert root.exists()
    assert naavik_cli(["launch", "--session", str(outside), "--targets", str(here), "--yes"]) == 2
    assert f"{tmp_path} is not inside a Git repository" in capsys.readouterr().err


def test_a_missing_config_is_named(tmp_path, here, capsys):
    root = project(tmp_path)
    assert naavik_cli(["launch", "--session", str(root / "configs" / "nope.yaml"), "--targets", str(here)]) == 2
    assert "nope.yaml does not exist" in capsys.readouterr().err


def test_the_code_check_refuses_a_bad_config_before_launch(tmp_path, here, capsys):
    root = project(tmp_path)
    assert run(root, here, "--yes", "--override", "role_bindings.model=integration_ddp_modell") == 2
    assert "run/base/000: " in capsys.readouterr().err
    assert not (tmp_path / "here" / "batches").exists()


def test_ctrl_c_cancels_the_running_task_and_waits_for_it(tmp_path, here, capsys, monkeypatch):
    import signal

    from naavik.launcher.services import follow

    started = {"following": False, "sent": False}
    original = follow.Follower.run

    def run_and_mark(self):
        started["following"] = True
        return original(self)

    monkeypatch.setattr(follow.Follower, "run", run_and_mark)

    def interrupt(*_):
        if started["following"] and not started["sent"]:
            started["sent"] = True
            raise KeyboardInterrupt

    previous = signal.signal(signal.SIGALRM, interrupt)
    signal.setitimer(signal.ITIMER_REAL, 3.0, 0.5)
    try:
        root = project(tmp_path)
        status = run(root, here, "--yes", "--override", "session_config.max_iterations=10000000")
    finally:
        signal.setitimer(signal.ITIMER_REAL, 0)
        signal.signal(signal.SIGALRM, previous)
    captured = capsys.readouterr()
    assert started["sent"]
    assert "cancelling the experiment (Ctrl-C again to stop following)" in captured.err
    assert "cancelled run/base/000" in captured.out
    final = captured.out.rstrip().splitlines()[-1]
    assert final.startswith("run/base/000: ") and not final.endswith(": done"), final
    assert status != 0


def test_following_reads_the_lines_written_after_the_record_until_the_job_ends():
    # The wrapper writes the task's record, then its last log lines, then
    # exits: a record alone must not end the follow.
    log = bytearray()
    polls = []

    def rows():
        polls.append(1)
        n = len(polls)
        if n == 1:
            log.extend(b"training\n")
            return [Row("run/x/000", "", "running", "job 1_0", True, queue_state="running")]
        if n == 2:      # the record exists; the wrapper is still writing
            return [Row("run/x/000", "", "done", "", queue_state="running")]
        if n == 3:
            log.extend(b"finished: exit 0 (ok)\n")
            return [Row("run/x/000", "", "done", "", queue_state="running")]
        return [Row("run/x/000", "", "done", "")]

    out = bytearray()
    outcome = Follower(task="run/x/000", rows=rows, log=lambda: "log",
                       read=lambda path, offset: bytes(log[offset:]), cancel=lambda: None,
                       write=out.extend, say=lambda _: None, interval=0,
                       sleep=lambda _: None).run()
    assert outcome.status == 0
    assert out.decode().endswith("finished: exit 0 (ok)\n")


@pytest.mark.parametrize("text, item", [
    ("optimizer:param_groups[match=backbone.*].kwargs.lr=0.1",
     {"component": "optimizer", "path": "param_groups[match=backbone.*].kwargs.lr", "value": 0.1}),
    ("schedules[name=a:b].value=1", {"path": "schedules[name=a:b].value", "value": 1}),
    ("note=a:b=c", {"path": "note", "value": "a:b=c"}),
])
def test_an_override_may_pick_a_list_item_by_its_key(text, item):
    assert parse_override(text) == item


def test_overrides_as_a_recipe_holds_them_come_after_the_command_lines():
    defaults = RunDefaults({"gpus": 1}, None, None)
    manifest = run_manifest(config="configs/a.yaml", project=PROJECT_FILE, run_defaults=defaults,
                            overrides=["session_config.max_iterations=5"], note=None, gpus=None,
                            walltime=None, override_entries=[{"path": "model", "remove": True}])
    (recipe,) = manifest["jobs"]["run"]["recipes"]
    assert recipe["overrides"] == [{"path": "session_config.max_iterations", "value": 5},
                                   {"path": "model", "remove": True}]


def test_engine_options_are_in_the_prepared_session_launch(tmp_path, here):
    from naavik.launcher.__main__ import WorkstationFacts
    from naavik.launcher.actions.hosts import HostSelection
    from naavik.launcher.actions.missions import prepare_session_launch
    from naavik.launcher.actions.reporting import RecordingReporter

    root = project(tmp_path)
    options = ("--heartbeat-timeout=45", "--process_timeout_on_join=6")
    prepared = prepare_session_launch(
        root / "configs/model/base.yaml", HostSelection(here), facts_for=WorkstationFacts,
        report=RecordingReporter(), fetch_here=False, engine_options=options,
    )

    assert prepared.mission.plan.engine_options == options
