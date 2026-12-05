"""How often naavik goes to a host over SSH: the commands to a host share
one connection (unless the user's configuration keeps its own), a host that
does not answer fails instead of waiting for ever, and a reader following a
file there asks once per poll."""

from __future__ import annotations

import json
import subprocess
import sys

import pytest

from naavik import events
from naavik.launcher.ports.ssh import SshByteSource, SshExecutor, SshFilesystem, shared_connections
from tests.events.helpers import Step

#: A fake `ssh`: answers `-G` with `$FAKE_SSH_CONFIG` (`;` between lines);
#: a control connection (`ControlMaster=yes`) is a file at its `ControlPath`
#: (refused with `$FAKE_SSH_NO_SHARING`); `-O exit` and `-O stop` remove it,
#: `-O check` answers whether it is there. Each call is
#: logged to `$FAKE_SSH_CALLS` as what it was and the options it had; a
#: command runs here.
SSH = r'''
import json, os, sys
args, options, flags, i = sys.argv[1:], {}, set(), 0
while args[i].startswith("-"):
    if args[i] == "--":
        i += 1
        break
    if args[i] in ("-o", "-O"):
        key, _, value = args[i + 1].partition("=") if args[i] == "-o" else ("-O", "", args[i + 1])
        options[key] = value
        i += 2
    else:
        flags.add(args[i])
        i += 1
host, rest = args[i], args[i + 1:]
def note(kind):
    with open(os.environ["FAKE_SSH_CALLS"], "a") as log:
        log.write(json.dumps({"kind": kind, "options": options}) + "\n")
if "-G" in flags:
    sys.stdout.write(os.environ.get("FAKE_SSH_CONFIG", "").replace(";", "\n") + "\n")
    sys.exit(0)
socket = options.get("ControlPath")
if options.get("-O") == "check":
    note("checked")
    sys.exit(0 if os.path.exists(socket) else 255)
if options.get("-O") in ("exit", "stop"):
    os.unlink(socket)
    note("closed" if options["-O"] == "exit" else "stopped")
    sys.exit(0)
if options.get("ControlMaster") == "yes":
    if os.environ.get("FAKE_SSH_NO_SHARING"):
        note("refused")
        sys.exit(255)
    open(socket, "w").close()
    note("opened")
    sys.exit(0)
note("shared" if socket and os.path.exists(socket) else "login")
os.execvp("sh", ["sh", "-c", " ".join(rest)])
'''


@pytest.fixture
def ssh(tmp_path, monkeypatch):
    """The fake `ssh`; its calls are read by `calls()`."""
    path = tmp_path / "ssh"
    path.write_text(f"#!{sys.executable}\n{SSH}")
    path.chmod(0o755)
    monkeypatch.setenv("FAKE_SSH_CALLS", str(tmp_path / "calls.jsonl"))
    yield (str(path),)
    shared_connections.close()


def calls(tmp_path) -> list[dict]:
    log = tmp_path / "calls.jsonl"
    return [json.loads(line) for line in log.read_text().splitlines()] if log.exists() else []


def kinds(tmp_path) -> list[str]:
    return [call["kind"] for call in calls(tmp_path)]


def test_the_commands_to_a_host_share_one_connection_until_it_is_closed(ssh, tmp_path):
    executor = SshExecutor("cluster", ssh=ssh)
    assert [executor.run(["echo", str(index)]).stdout for index in (1, 2, 3)] == ["1\n", "2\n", "3\n"]
    assert kinds(tmp_path) == ["opened", "shared", "shared", "shared"]
    shared_connections.close()
    assert kinds(tmp_path)[-1] == "closed"
    assert executor.run(["true"]).status == 0             # opened again when needed
    assert kinds(tmp_path)[-2:] == ["opened", "shared"]


def test_a_host_has_a_connection_of_its_own(ssh, tmp_path):
    for host in ("one", "two", "one"):
        SshExecutor(host, ssh=ssh).run(["true"])
    opened = [call["options"]["ControlPath"] for call in calls(tmp_path) if call["kind"] == "opened"]
    assert len(opened) == len(set(opened)) == 2
    assert kinds(tmp_path) == ["opened", "shared", "opened", "shared", "shared"]


def test_a_control_connection_of_the_users_own_is_left_to_it(ssh, tmp_path, monkeypatch):
    monkeypatch.setenv("FAKE_SSH_CONFIG", "controlpath ~/.ssh/cm-%C;controlmaster auto")
    executor = SshExecutor("cluster", ssh=ssh)
    executor.run(["true"])
    executor.run(["true"])
    assert kinds(tmp_path) == ["login", "login"]
    assert all("ControlPath" not in call["options"] for call in calls(tmp_path))


def test_a_host_that_does_not_answer_fails_after_a_while(ssh, tmp_path):
    SshExecutor("cluster", ssh=ssh).run(["true"])
    options = calls(tmp_path)[-1]["options"]
    assert int(options["ConnectTimeout"]) > 0 and int(options["ServerAliveInterval"]) > 0


def test_timeouts_the_users_configuration_sets_are_its_own(ssh, tmp_path, monkeypatch):
    monkeypatch.setenv("FAKE_SSH_CONFIG", "connecttimeout 60;serveraliveinterval 5")
    SshExecutor("cluster", ssh=ssh).run(["true"])
    options = calls(tmp_path)[-1]["options"]
    assert "ConnectTimeout" not in options and "ServerAliveInterval" not in options


def test_a_connection_that_cannot_open_leaves_each_command_to_log_in(ssh, tmp_path, monkeypatch):
    monkeypatch.setenv("FAKE_SSH_NO_SHARING", "1")
    executor = SshExecutor("cluster", ssh=ssh)
    assert [executor.run(["echo", "ok"]).stdout for _ in range(3)] == ["ok\n"] * 3
    assert kinds(tmp_path) == ["refused", "login", "login", "login"]        # not tried for each


def test_no_connection_is_shared_where_its_socket_would_not_fit(ssh, tmp_path, monkeypatch):
    import tempfile

    deep = tmp_path / ("d" * 60) / ("e" * 60)
    deep.mkdir(parents=True)
    shared_connections.close()
    monkeypatch.setattr(tempfile, "tempdir", str(deep))     # where this process's sockets would go
    SshExecutor("cluster", ssh=ssh).run(["true"])
    assert kinds(tmp_path) == ["login"]
    assert "ConnectTimeout" in calls(tmp_path)[0]["options"]


# A reader following a file over SSH -----------------------------------------------------------


class Counting:
    """`SshExecutor.run_bytes`, run on this machine, counting the commands."""

    host = "this-machine"

    def __init__(self):
        self.commands = 0

    def run_bytes(self, argv, data=None, timeout=None):
        self.commands += 1
        result = subprocess.run(argv, input=data, capture_output=True, timeout=timeout, check=False)
        return result.returncode, result.stdout, result.stderr.decode(errors="replace")


def test_a_reader_following_events_there_asks_once_a_poll(tmp_path):
    path = tmp_path / "events.jsonl"
    writer = events.EventWriter(events.FileStore(path))
    writer.emit(Step(1))
    writer.flush()
    executor = Counting()
    store = events.FileStore(SshByteSource(SshFilesystem(executor), str(path)))
    cursor = store.read(None).cursor

    executor.commands = 0
    nothing = store.read(cursor)
    assert nothing.events == [] and executor.commands == 1

    writer.emit(Step(2))
    writer.flush()
    executor.commands = 0
    found = store.read(nothing.cursor)
    assert [event.data["index"] for event in found.events] == [2] and executor.commands == 1
    writer.close()


def test_a_reader_following_output_there_asks_once_a_poll(tmp_path):
    path = tmp_path / "job.out"
    path.write_text("epoch 1\n")
    executor = Counting()
    store = events.TextOutputStore(SshByteSource(SshFilesystem(executor), str(path)))
    cursor = store.read(None).cursor

    executor.commands = 0
    assert store.read(cursor).events == [] and executor.commands == 1
    with open(path, "a") as handle:
        handle.write("epoch 2\n")
    executor.commands = 0
    found = store.read(cursor)
    assert "".join(event.data["text"] for event in found.events) == "epoch 2\n"
    assert executor.commands == 1


def test_a_file_not_there_yet_is_asked_about_once_a_poll(tmp_path):
    executor = Counting()
    store = events.FileStore(SshByteSource(SshFilesystem(executor), str(tmp_path / "events.jsonl")))
    assert store.read(None).events == [] and executor.commands == 1
