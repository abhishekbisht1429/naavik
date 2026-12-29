"""SSH connections shared across processes: a process that records its
connections (the bridge) lets every other naavik process on the machine use
its connection to a host instead of logging in; only when that is safe, else
the other process opens its own. Folders left by killed processes go."""

from __future__ import annotations

import json
import os
import shutil
import subprocess
import sys
import time

import pytest

import naavik
from naavik.launcher.ports.ssh import SshExecutor, record_path, shared_connections
from tests.launcher.test_ssh_round_trips import calls, kinds, ssh  # noqa: F401 (the fake ssh fixture)

OTHER_PROCESS = ("import sys; from naavik.launcher.ports.ssh import SshExecutor; "
                 "print(SshExecutor(sys.argv[1], ssh=tuple(sys.argv[2:])).run(['echo', 'x']).stdout, end='')")


@pytest.fixture(autouse=True)
def state(tmp_path, monkeypatch):
    monkeypatch.setenv("XDG_STATE_HOME", str(tmp_path / "state"))
    yield
    shared_connections.close()


def other_process(ssh, host="cluster") -> list[dict]:  # noqa: F811
    """Run a command to `host` in another naavik process: the calls it made."""
    log = os.environ["FAKE_SSH_CALLS"]
    before = len(open(log).read().splitlines()) if os.path.exists(log) else 0
    source = os.path.dirname(os.path.dirname(naavik.__file__))
    result = subprocess.run([sys.executable, "-c", OTHER_PROCESS, host, *ssh], capture_output=True, text=True,
                            env={**os.environ, "PYTHONPATH": source}, timeout=60, check=True)
    assert result.stdout == "x\n"
    return [json.loads(line) for line in open(log).read().splitlines()[before:]]


def recording_with_a_connection(ssh) -> str:  # noqa: F811
    """This process records its connections and opens one to `cluster`: its socket."""
    shared_connections.share_with_other_processes()
    SshExecutor("cluster", ssh=ssh).run(["true"])
    [opened] = [call["options"]["ControlPath"] for call in calls_so_far() if call["kind"] == "opened"]
    return opened


def calls_so_far() -> list[dict]:
    log = os.environ["FAKE_SSH_CALLS"]
    return [json.loads(line) for line in open(log).read().splitlines()]


def test_another_process_uses_the_recorded_connection(ssh):  # noqa: F811
    socket = recording_with_a_connection(ssh)

    made = other_process(ssh)

    assert [call["kind"] for call in made] == ["checked", "shared"]
    assert made[-1]["options"]["ControlPath"] == socket


def rewrite_record(**changes):
    record = json.loads(record_path().read_text())
    record_path().write_text(json.dumps({**record, **changes}))


def dead_pid() -> int:
    process = subprocess.Popen([sys.executable, "-c", "pass"])
    process.wait()
    return process.pid


def folder_open_to_others(folder):
    os.chmod(folder, 0o750)


def folder_behind_a_link(folder, tmp_path):
    link = tmp_path / "link"
    link.symlink_to(folder)
    rewrite_record(folder=str(link))


@pytest.mark.parametrize("unsafe", ["no record", "another machine", "another boot", "process gone",
                                    "folder open to others", "folder behind a link", "another ssh",
                                    "connection gone"])
def test_another_process_opens_its_own_where_using_the_recorded_one_is_not_safe(ssh, tmp_path, unsafe):  # noqa: F811
    socket = recording_with_a_connection(ssh)
    folder = os.path.dirname(socket)
    used = ssh
    if unsafe == "no record":
        record_path().unlink()
    elif unsafe == "another machine":
        rewrite_record(machine="elsewhere")
    elif unsafe == "another boot":
        rewrite_record(boot="another-boot")
    elif unsafe == "process gone":
        rewrite_record(pid=dead_pid())
    elif unsafe == "folder open to others":
        folder_open_to_others(folder)
    elif unsafe == "folder behind a link":
        folder_behind_a_link(folder, tmp_path)
    elif unsafe == "another ssh":
        shutil.copy(ssh[0], tmp_path / "other-ssh")
        used = (str(tmp_path / "other-ssh"),)
    else:
        os.unlink(socket)

    made = other_process(used)

    assert "opened" in [call["kind"] for call in made]
    assert all(call["options"].get("ControlPath") != socket for call in made)
    os.chmod(folder, 0o700)


def test_the_recording_process_stops_its_connections_and_removes_its_record(ssh, tmp_path):  # noqa: F811
    recording_with_a_connection(ssh)
    assert json.loads(record_path().read_text())["pid"] == os.getpid()

    shared_connections.close()

    assert kinds(tmp_path)[-1] == "stopped"        # commands in flight finish
    assert not record_path().exists()


def test_a_process_that_does_not_record_ends_its_connections(ssh, tmp_path):  # noqa: F811
    SshExecutor("cluster", ssh=ssh).run(["true"])
    shared_connections.close()
    assert kinds(tmp_path)[-1] == "closed"


def test_folders_left_by_killed_processes_are_removed(ssh, tmp_path, monkeypatch):  # noqa: F811
    import tempfile

    temporary = tmp_path / "tmp"
    temporary.mkdir()
    shared_connections.close()
    monkeypatch.setattr(tempfile, "tempdir", str(temporary))

    def folder(name, owner=None, holding=None, age=0.0):
        path = temporary / f"naavik-ssh-{name}"
        path.mkdir(mode=0o700)
        if owner is not None:
            (path / "owner").write_text(str(owner))
        if holding:
            (path / holding).write_text("")
        moment = time.time() - age
        os.utime(path, (moment, moment))
        return path

    old_empty = folder("old", age=3600)
    new_empty = folder("new")
    dead = folder("dead", owner=dead_pid(), holding="a1b2c3")
    live = folder("live", owner=os.getpid())
    old_holding = folder("holding", holding="something", age=3600)
    unrelated = temporary / "unrelated"
    unrelated.mkdir()

    SshExecutor("cluster", ssh=ssh).run(["true"])

    left = {path.name for path in temporary.iterdir()}
    assert old_empty.name not in left and dead.name not in left
    assert {new_empty.name, live.name, old_holding.name, unrelated.name} <= left
