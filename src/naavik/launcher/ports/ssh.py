"""Cluster adapters over the user's OpenSSH: executor, filesystem, a file's
bytes for `naavik.events` stores, and rsync transfer (Slurm-specific
adapters live in `naavik.hpc`).

SSH uses the user's own configuration, agent, host keys, and control
connections; nothing is stored and MFA is never automated (`BatchMode=yes`
fails fast instead of prompting). Where the configuration sets no control
connection of its own, the commands to a host share one connection naavik
opens (`SharedConnections`); where it sets no timeouts, a host that does not
answer fails after `CONNECT_TIMEOUT` seconds instead of waiting for ever.
Remote commands are argument vectors, each argument quoted for the remote
shell.
"""

from __future__ import annotations

import atexit
import hashlib
import json
import os
import posixpath
import queue
import re
import shlex
import shutil
import socket
import stat
import subprocess
import tempfile
import threading
import time
import uuid
from pathlib import Path

from naavik import events
from naavik.launcher.errors import HpcError
from naavik.launcher.names import check_command_argument
from naavik.launcher.compile.plan import ExecutionContext
from naavik.launcher.ports import ExecResult, FetchSummary, Stat, TransferProgress
from naavik.launcher.ports.shell import exec_script

SSH_OPTIONS = ("-o", "BatchMode=yes", "-T")

#: Seconds `ssh` waits for a host to answer, and between its checks that an
#: open connection is alive (failing after 4 unanswered); each only where
#: the user's SSH configuration sets none.
CONNECT_TIMEOUT = 15
SERVER_ALIVE_INTERVAL = 15


class SharedConnections:
    """One SSH connection per host, opened by the first command to it and
    used by the commands after it, which so skip the login (two with a jump
    host). Only where the user's configuration has no control connection of
    its own (`ControlPath`): one the user keeps (e.g. for two-factor login)
    is used as it was.

    Connection 0 is for short commands (reading a mission's files, asking
    the scheduler): every command uses it unless it asks for another. A
    long command (a transfer, which keeps its connection busy for minutes
    or hours) asks for connections 1, 2, ... (`options_for_long_commands`),
    so the short ones are never queued behind it; several at once move
    several times as much (one TCP stream's speed is capped by the round
    trip). A command may also ask for one by number (`options(...,
    connection=k)`). Each is opened, shared and ended as connection 0 is.

    The connections are this process's, their sockets in its own new folder
    (`mkdtemp`: random name, 0700): `close()` ends them (also at exit); one
    left behind ends itself once idle for `IDLE_SECONDS`. A connection that
    cannot be opened leaves the commands to log in each, as without sharing;
    it is tried again `RETRY_AFTER` seconds later.

    Across processes: a long-running process (the bridge) records where its
    connections are (`share_with_other_processes`, in `record_path()`), and
    every other naavik process on the same machine uses its connection to a
    host instead of opening its own, when it is safe to (`_recorded_socket`).
    The recording process ends its connections with `ssh -O stop`, so a
    command another process has in flight finishes."""

    IDLE_SECONDS = 600
    RETRY_AFTER = 60.0
    #: Longer control-socket paths do not fit a Unix socket's address.
    _MAX_SOCKET_PATH = 100
    _PREFIX = "naavik-ssh-"

    def __init__(self) -> None:
        self._lock = threading.Lock()
        self._hosts: dict[tuple, _SharedHost] = {}
        self._directory: str | None = None
        self._recorded = False

    def options(self, ssh: tuple[str, ...], host: str, *, connection: int = 0) -> tuple[str, ...]:
        """The options a command to `host` adds to `SSH_OPTIONS`: the
        timeouts the configuration lacks, and shared connection number
        `connection`'s, once it is open (opening it first when it is not)."""
        return self._host(ssh, host, connection).options()

    def options_for_long_commands(self, ssh: tuple[str, ...], host: str,
                                  count: int) -> list[tuple[str, ...]]:
        """The options of up to `count` separate connections to `host` for
        long commands run at the same time: those of connections 1, 2, ...
        that are open (opened first), never connection 0 (short commands').
        Fewer when one cannot be opened; where none can (a login that needs a
        prompt, or the user's configuration keeps its own control connection),
        connection 0's alone, as every command has without sharing."""
        _require_count(count)
        found = self._open_connections(ssh, host, range(1, count + 1))
        return found or [self.options(ssh, host)]

    def parallel_options(self, ssh: tuple[str, ...], host: str, count: int) -> list[tuple[str, ...]]:
        """Deprecated: `options_for_long_commands`, which keeps connection 0
        for short commands. Connection 0's options, then those of connections
        1 .. `count`-1 that are open."""
        _require_count(count)
        return [self.options(ssh, host), *self._open_connections(ssh, host, range(1, count))]

    def _open_connections(self, ssh: tuple[str, ...], host: str, numbers: range) -> list[tuple[str, ...]]:
        """The options of connections `numbers` in turn (each opened first),
        up to the first that cannot be opened."""
        found = []
        for connection in numbers:
            shared = self._host(ssh, host, connection)
            options = shared.options()
            if not shared.is_open():
                break
            found.append(options)
        return found

    def _host(self, ssh: tuple[str, ...], host: str, connection: int) -> "_SharedHost":
        if isinstance(connection, bool) or not isinstance(connection, int) or connection < 0:
            raise ValueError(f"connection must be an integer >= 0, not {connection!r}")
        with self._lock:
            shared = self._hosts.get((ssh, host, connection))
            if shared is None:
                shared = self._hosts[(ssh, host, connection)] = _SharedHost(
                    self, ssh, host, self._socket(ssh, host, connection), connection)
        return shared

    def share_with_other_processes(self) -> None:
        """Record this process's connections folder, so other naavik
        processes on this machine use its connections (removed at `close`)."""
        with self._lock:
            directory = self._folder()
            record = record_path()
            record.parent.mkdir(parents=True, exist_ok=True, mode=0o700)
            written = record.with_name(f".{record.name}.{os.getpid()}")
            descriptor = os.open(written, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
            with os.fdopen(descriptor, "w") as file:
                json.dump({"folder": directory, "pid": os.getpid(), "machine": socket.gethostname(),
                           "boot": _boot_id()}, file)
            os.replace(written, record)
            self._recorded = True

    def close(self) -> None:
        """End every connection this process opened (stop them, when it
        recorded them for other processes), and remove its record."""
        with self._lock:
            hosts, self._hosts = list(self._hosts.values()), {}
            directory, self._directory = self._directory, None
            recorded, self._recorded = self._recorded, False
        if recorded:
            _remove_own_record()
        for shared in hosts:
            shared.close(stop=recorded)
        if directory is not None:
            shutil.rmtree(directory, ignore_errors=True)

    def _folder(self) -> str:
        if self._directory is None:
            _remove_folders_left_behind(self._PREFIX)
            self._directory = tempfile.mkdtemp(prefix=self._PREFIX)   # this user's only
            with open(os.path.join(self._directory, _OWNER), "w") as owner:
                owner.write(str(os.getpid()))
            atexit.register(self.close)
        return self._directory

    def _socket(self, ssh: tuple[str, ...], host: str, connection: int = 0) -> str | None:
        path = os.path.join(self._folder(), _socket_name(ssh, host, connection))
        return path if len(path) <= self._MAX_SOCKET_PATH else None


def record_path() -> Path:
    """Where a process records its connections folder for other naavik
    processes (`SharedConnections.share_with_other_processes`)."""
    from naavik.paths import app_dir

    return app_dir("state") / "ssh" / "connections.json"


def _socket_name(ssh: tuple[str, ...], host: str, connection: int = 0) -> str:
    """A connection's socket name: the same in every process for the same
    ssh command, host and connection number, so one process finds another's
    (connection 0's is the name a host's one connection always had)."""
    named = (ssh, host) if connection == 0 else (ssh, host, connection)
    return hashlib.sha256(repr(named).encode()).hexdigest()[:16]


def _boot_id() -> str | None:
    try:
        with open("/proc/sys/kernel/random/boot_id") as file:
            return file.read().strip()
    except OSError:
        return None


def _read_record() -> dict | None:
    try:
        record = json.loads(record_path().read_text())
    except (OSError, ValueError):
        return None
    return record if isinstance(record, dict) else None


def _remove_own_record() -> None:
    record = _read_record()
    if record is not None and record.get("pid") == os.getpid():
        try:
            record_path().unlink()
        except OSError:
            pass


def _process_alive(pid) -> bool:
    if not isinstance(pid, int) or isinstance(pid, bool) or pid <= 0:
        return False
    try:
        os.kill(pid, 0)
    except ProcessLookupError:
        return False
    except PermissionError:
        return True
    return True


def _private_folder(path: str) -> bool:
    """Whether `path` is a real folder (not a link) of this user's that no
    one else may enter: only then are the sockets in it this user's."""
    try:
        status = os.lstat(path)
    except OSError:
        return False
    return (stat.S_ISDIR(status.st_mode) and status.st_uid == os.getuid()
            and not status.st_mode & 0o077)


def _recorded_socket(ssh: tuple[str, ...], host: str, connection: int = 0) -> str | None:
    """The socket of the recorded process's connection `connection` to
    `host` (same ssh command), when this process may use it: the record is from this machine
    and boot, by another live process; its folder is a private folder of
    this user's; the socket is there and its connection answers."""
    record = _read_record()
    if (record is None or record.get("pid") == os.getpid() or not _process_alive(record.get("pid"))
            or record.get("machine") != socket.gethostname() or record.get("boot") != _boot_id()):
        return None
    folder = record.get("folder")
    if not isinstance(folder, str) or not _private_folder(folder):
        return None
    path = os.path.join(folder, _socket_name(ssh, host, connection))
    if not os.path.exists(path):
        return None
    try:
        checked = subprocess.run([*ssh, "-o", f"ControlPath={path}", "-O", "check", "--", host],
                                 stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL,
                                 stderr=subprocess.DEVNULL, timeout=CONNECT_TIMEOUT, check=False)
    except (OSError, subprocess.TimeoutExpired):
        return None
    return path if checked.returncode == 0 else None


#: The file in a connections folder naming the process it is of.
_OWNER = "owner"
#: An empty connections folder younger than this may be one being made (s).
_LEFT_BEHIND_AFTER = 60.0


def _remove_folders_left_behind(prefix: str) -> None:
    """Remove this user's connections folders left by processes killed
    before they could: one whose `owner` process is gone, and an empty one
    (made before folders named their process) older than a minute."""
    temporary = tempfile.gettempdir()
    try:
        names = os.listdir(temporary)
    except OSError:
        return
    for name in names:
        path = os.path.join(temporary, name)
        if not name.startswith(prefix) or not _private_folder(path):
            continue
        try:
            with open(os.path.join(path, _OWNER)) as owner:
                pid = int(owner.read().strip() or 0)
        except FileNotFoundError:
            pid = None
        except (OSError, ValueError):
            continue
        try:
            if pid is None:
                if time.time() - os.lstat(path).st_mtime >= _LEFT_BEHIND_AFTER:
                    os.rmdir(path)      # fails, and is left, when not empty
            elif not _process_alive(pid):
                shutil.rmtree(path)
        except OSError:
            pass


class _SharedHost:
    """`SharedConnections`' connection to one host: its own, or the
    recorded process's (`_recorded_socket`)."""

    def __init__(self, owner: SharedConnections, ssh: tuple[str, ...], host: str, socket: str | None,
                 connection: int = 0):
        self.ssh, self.host, self.socket, self.connection = ssh, host, socket, connection
        self._lock = threading.Lock()
        self._timeouts: tuple[str, ...] = ()
        self._configured = False
        self._shares = False            # the configuration leaves control connections to naavik
        self._tried: float | None = None
        self._borrowed: str | None = None   # the recorded process's socket, while it answers

    def options(self) -> tuple[str, ...]:
        with self._lock:
            if not self._configured:
                self._configured = True
                self._configure()
            if not self._open() and self._shares:
                if self._borrowed is not None and not os.path.exists(self._borrowed):
                    self._borrowed = None   # its process stopped it
                if self._borrowed is None:
                    self._borrowed = _recorded_socket(self.ssh, self.host, self.connection)
                if self._borrowed is not None:
                    return (*self._timeouts, "-o", f"ControlPath={self._borrowed}", "-o", "ControlMaster=no")
                if self._tried is None or time.monotonic() - self._tried >= SharedConnections.RETRY_AFTER:
                    self._tried = time.monotonic()
                    self._start()
            if self._open():
                return (*self._timeouts, "-o", f"ControlPath={self.socket}", "-o", "ControlMaster=no")
            return self._timeouts

    def close(self, stop: bool = False) -> None:
        """End its own connection: `-O stop` (no new commands; ones in flight
        finish) when other processes may be using it, else `-O exit`."""
        with self._lock:
            if self._open():
                subprocess.run([*self.ssh, "-o", f"ControlPath={self.socket}", "-O",
                                "stop" if stop else "exit", "--", self.host],
                               stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL,
                               stderr=subprocess.DEVNULL, timeout=CONNECT_TIMEOUT, check=False)

    def is_open(self) -> bool:
        """Commands go over it: its own connection, or the recorded process's."""
        with self._lock:
            return self._open() or (self._borrowed is not None and os.path.exists(self._borrowed))

    def _open(self) -> bool:
        return self._shares and self.socket is not None and os.path.exists(self.socket)

    def _configure(self) -> None:
        """What the user's configuration for the host sets (`ssh -G`, which
        connects to nothing)."""
        try:
            result = subprocess.run([*self.ssh, "-G", "--", self.host], stdin=subprocess.DEVNULL,
                                    capture_output=True, timeout=CONNECT_TIMEOUT, check=False)
            lines = result.stdout.decode(errors="replace").splitlines() if result.returncode == 0 else []
        except (OSError, subprocess.TimeoutExpired):
            lines = []
        settings = dict(line.split(" ", 1) for line in lines if " " in line)
        timeouts = []
        if settings.get("connecttimeout", "none") == "none":
            timeouts += ["-o", f"ConnectTimeout={CONNECT_TIMEOUT}"]
        if settings.get("serveraliveinterval", "0") == "0":
            timeouts += ["-o", f"ServerAliveInterval={SERVER_ALIVE_INTERVAL}"]
        self._timeouts = tuple(timeouts)
        self._shares = self.socket is not None and settings.get("controlpath", "none") == "none"

    def _start(self) -> None:
        """Open the connection: `ssh` logs in, opens the socket, and goes to
        the background (`ControlPersist`); its output is not read, as a
        process left holding a captured pipe would keep a reader waiting."""
        try:
            os.unlink(self.socket)
        except FileNotFoundError:
            pass
        try:
            subprocess.run([*self.ssh, *SSH_OPTIONS, *self._timeouts, "-o", f"ControlPath={self.socket}",
                            "-o", "ControlMaster=yes", "-o", f"ControlPersist={SharedConnections.IDLE_SECONDS}",
                            "-N", "--", self.host],
                           stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
                           start_new_session=True, timeout=2 * CONNECT_TIMEOUT, check=False)
        except (OSError, subprocess.TimeoutExpired):
            pass


#: This process's shared SSH connections.
shared_connections = SharedConnections()


def ssh_options(ssh: tuple[str, ...], host: str, *, connection: int = 0) -> tuple[str, ...]:
    """Every option a command to `host` runs with (over shared connection
    `connection`; see `SharedConnections`)."""
    return (*SSH_OPTIONS, *shared_connections.options(ssh, host, connection=connection))


def ssh_options_for_long_commands(ssh: tuple[str, ...], host: str, count: int) -> list[tuple[str, ...]]:
    """Every option of each of up to `count` long commands to `host` (a
    transfer) run at the same time, each over a connection of its own other
    than short commands' (`SharedConnections.options_for_long_commands`):
    at least one."""
    return [(*SSH_OPTIONS, *options)
            for options in shared_connections.options_for_long_commands(ssh, host, count)]


def parallel_ssh_options(ssh: tuple[str, ...], host: str, count: int) -> list[tuple[str, ...]]:
    """Deprecated: `ssh_options_for_long_commands`, which keeps connection 0
    for short commands. As before: connection 0's options first."""
    import warnings

    warnings.warn("parallel_ssh_options is deprecated: use ssh_options_for_long_commands, which keeps "
                  "connection 0 for short commands", DeprecationWarning, stacklevel=2)
    return [(*SSH_OPTIONS, *options) for options in shared_connections.parallel_options(ssh, host, count)]


def _require_count(count) -> None:
    if isinstance(count, bool) or not isinstance(count, int) or count < 1:
        raise ValueError(f"count must be an integer >= 1, not {count!r}")


class TransportError(HpcError):
    """The SSH connection itself failed (exit 255); the remote command may or
    may not have run. `reason` is what SSH said, without its noise."""

    def __init__(self, host: str, reason: str):
        self.host, self.reason = host, reason
        super().__init__(f"cannot reach {host} over SSH: {reason}")


#: What to check when SSH cannot log in (shown once by the CLI).
SSH_HINT = ("check that `ssh {host} true` works here without a prompt: the key file "
            "and its permissions (chmod 600), the SSH agent (ssh-add -l), the host entry "
            "in ~/.ssh/config, and, if the site uses two-factor login, an open control "
            "connection")


def ssh_reason(stderr: str) -> str:
    """SSH's error output without host-key notices, on one line."""
    lines = [line.strip() for line in stderr.splitlines()
             if line.strip() and not line.startswith("Warning: Permanently added")]
    return "; ".join(lines) or "ssh exited 255 without a message"


def _require_destination(host) -> None:
    """Refuse a host that `ssh` or `rsync` would read as an option."""
    if problem := check_command_argument(host, "the SSH host"):
        raise ValueError(problem)


class SshExecutor:
    def __init__(self, host: str, ssh: tuple[str, ...] = ("ssh",)):
        _require_destination(host)
        self.host = host
        self.ssh = tuple(ssh)

    def _command(self, remote: list[str]) -> list[str]:
        return [*self.ssh, *ssh_options(self.ssh, self.host), "--", self.host, shlex.join(remote)]

    def run_bytes(self, argv: list[str], data: bytes | None = None,
                  timeout: float | None = None) -> tuple[int, bytes, str]:
        result = subprocess.run(self._command(argv), input=data, capture_output=True,
                                timeout=timeout, check=False)
        stderr = result.stderr.decode(errors="replace")
        if result.returncode == 255:
            raise TransportError(self.host, ssh_reason(stderr))
        return result.returncode, result.stdout, stderr

    def stream(self, argv: list[str]) -> int:
        """Run with the output going straight to this process's (`logs
        --follow`); returns the exit status."""
        status = subprocess.run(self._command(argv), check=False).returncode
        if status == 255:
            raise TransportError(self.host, "ssh exited 255")
        return status

    def run(self, argv: list[str], context: ExecutionContext | None = None,
            timeout: float | None = None) -> ExecResult:
        if not argv:
            raise ValueError("argv must not be empty")
        remote = list(argv)
        if context is not None:
            remote = ["bash", "-c", exec_script(context), "bash", *argv]
        status, stdout, stderr = self.run_bytes(remote, timeout=timeout)
        return ExecResult(status, stdout.decode(errors="replace"), stderr)


#: `file_count` on the host: files and links (not folders) under $1, 1 for a
#: file; exit 3 when $1 does not exist.
_FILE_COUNT = ('test -e "$1" || test -L "$1" || exit 3; '
               'if test -d "$1" && ! test -L "$1"; then find "$1" ! -type d | wc -l; else echo 1; fi')


class SshFilesystem:
    def __init__(self, executor: SshExecutor):
        self.executor = executor

    def _ok(self, argv: list[str]) -> bool:
        return self.executor.run_bytes(argv)[0] == 0

    def _must(self, argv: list[str], what: str) -> None:
        status, _, stderr = self.executor.run_bytes(argv)
        if status != 0:
            raise HpcError(f"{what} failed on {self.executor.host}: {stderr.strip()}")

    def mkdir_atomic(self, path: str) -> bool:
        if self._ok(["mkdir", path]):
            return True
        if self.exists(path):
            return False
        raise HpcError(f"mkdir {path} failed on {self.executor.host}")

    def makedirs(self, path: str) -> None:
        self._must(["mkdir", "-p", path], f"mkdir -p {path}")

    def rename(self, source: str, target: str) -> None:
        self._must(["mv", "-f", source, target], f"mv {source} {target}")

    def read(self, path: str) -> bytes | None:
        status, stdout, stderr = self.executor.run_bytes(["cat", path])
        if status == 0:
            return stdout
        if not self.exists(path):
            return None
        raise HpcError(f"reading {path} failed on {self.executor.host}: {stderr.strip()}")

    def write(self, path: str, data: bytes) -> None:
        directory = posixpath.dirname(path) or "."
        temporary = f"{directory}/.tmp-{uuid.uuid4().hex}"
        status, _, stderr = self.executor.run_bytes(
            ["sh", "-c", 'mkdir -p "$1" && cat > "$2" && mv -f "$2" "$3"',
             "sh", directory, temporary, path],
            data,
        )
        if status != 0:
            raise HpcError(f"writing {path} failed on {self.executor.host}: {stderr.strip()}")

    def delete(self, path: str) -> None:
        self._must(["rm", "-rf", "--", path], f"rm -rf {path}")

    def exists(self, path: str) -> bool:
        return self._ok(["sh", "-c", 'test -e "$1" || test -L "$1"', "sh", path])

    def file_count(self, path: str) -> int | None:
        status, stdout, stderr = self.executor.run_bytes(["sh", "-c", _FILE_COUNT, "sh", path])
        if status == 3:
            return None
        if status != 0:
            raise HpcError(f"counting the files of {path} failed on {self.executor.host}: {stderr.strip()}")
        return int(stdout.decode().split()[0])

    def stat(self, path: str) -> Stat | None:
        status, stdout, _ = self.executor.run_bytes(["stat", "-c", "%s %F", path])
        if status != 0:
            return None
        size, kind = stdout.decode().strip().split(" ", 1)
        return Stat(int(size), kind == "directory")

    def byte_source(self, path: str) -> "SshByteSource":
        return SshByteSource(self, path)

    def byte_source_batch(self) -> "SshByteSourceBatch":
        return SshByteSourceBatch(self)


#: `stat`'s format for a file's identity and size, on one line (`_identity_of`).
_STAT_FORMAT = "%d:%i %s"


def _identity_of(line: bytes) -> tuple[str, int]:
    """(identity, size) of a `_STAT_FORMAT` line: the file's own identity, as
    its writer there records it in the summary (`LocalByteSource`'s format);
    where it is read from is not part of it."""
    identity, size = line.decode().split()
    return f"file:{identity}", int(size)


class SshByteSource(events.ByteSource):
    """A file on the host `filesystem` reaches, read over SSH, so a
    `FileStore` or `TextOutputStore` reads events or output written there.
    Each method is one SSH command (`stat_and_read` too, so a reader
    following the file polls with one); a missing file is told apart by the
    command itself (`_MISSING`), not by the status of a pipeline."""

    #: The exit status the commands give when the file does not exist.
    _MISSING = 3
    #: One SSH command per poll: once a second, not twenty times.
    poll_interval = 1.0

    def __init__(self, filesystem: SshFilesystem, path: str):
        self.filesystem = filesystem
        self.path = path

    @property
    def name(self) -> str:
        return posixpath.basename(self.path)

    #: The file's identity and size, on one line.
    _STAT = f'stat -c "{_STAT_FORMAT}" -- "$2"'

    def _run(self, what: str, command: str, start: int = 0, length: int | None = None) -> bytes | None:
        """Run `command` (a shell script: `$1` the 1-based start, `$2` the
        file, `$3` the length) once the file exists; its output, or None
        when it does not exist."""
        argv = ["sh", "-c", f'test -e "$2" || exit {self._MISSING}; {command}',
                "sh", str(start + 1), self.path]
        if length is not None:
            argv.append(str(length))
        status, stdout, stderr = self.filesystem.executor.run_bytes(argv)
        if status == self._MISSING:
            return None
        if status != 0:
            raise HpcError(f"{what} {self} failed: {stderr.strip()}")
        return stdout

    @staticmethod
    def _tail(length: int | None) -> str:
        return 'tail -c +"$1" -- "$2"' + ('' if length is None else ' | head -c "$3"')

    def stat(self) -> tuple[str, int] | None:
        found = self._run("stat", f"exec {self._STAT}")
        return None if found is None else _identity_of(found)

    def read(self, start: int, length: int | None = None) -> bytes:
        found = self._run("reading", self._tail(length), start, length)
        if found is None:
            raise FileNotFoundError(str(self))
        return found

    def stat_and_read(self, start: int, length: int | None = None) -> tuple[str, int, bytes] | None:
        """One SSH command: the stat line, then the bytes."""
        found = self._run("reading", f"{self._STAT} || exit 1; {self._tail(length)}", start, length)
        if found is None:
            return None
        line, _, data = found.partition(b"\n")
        return (*_identity_of(line), data)

    def sibling(self, name: str) -> "SshByteSource":
        return SshByteSource(self.filesystem, posixpath.join(posixpath.dirname(self.path), name))

    def __str__(self) -> str:
        return f"{self.filesystem.executor.host}:{self.path}"


class SshByteSourceBatch(events.RemoteByteSourceBatch):
    """Files on the host `filesystem` reaches, read together: one SSH
    command stats and reads every file asked for (`read_together`), so a
    reader following many files polls with one command, not one per file;
    what was not fetched, each file's `SshByteSource` reads."""

    #: Per file (`$1` the 1-based start, `$2` the length or empty, `$3` the
    #: file): a line `M` when it does not exist, else `F <identity> <size>
    #: <its bytes in base64>` (any bytes, on one line).
    _READ_TOGETHER = f'''
while [ $# -ge 3 ]; do
  s=$1; n=$2; f=$3; shift 3
  if ! st=$(stat -c "{_STAT_FORMAT}" -- "$f" 2>/dev/null); then echo M; continue; fi
  if [ -n "$n" ]; then d=$(tail -c +"$s" -- "$f" | head -c "$n" | base64 | tr -d '\\n')
  else d=$(tail -c +"$s" -- "$f" | base64 | tr -d '\\n'); fi
  printf 'F %s %s\\n' "$st" "$d"
done
'''

    def __init__(self, filesystem: SshFilesystem):
        super().__init__(filesystem.byte_source)
        self.filesystem = filesystem

    def read_together(self, reads: list[events.FileRead]) -> list[events.FetchedFile]:
        import base64

        argv = ["sh", "-c", self._READ_TOGETHER, "sh"]
        for read in reads:
            argv += [str(read.start + 1), "" if read.length is None else str(read.length), read.path]
        status, stdout, stderr = self.filesystem.executor.run_bytes(argv)
        lines = stdout.decode().splitlines()
        if status != 0 or len(lines) != len(reads):
            raise HpcError(f"reading {len(reads)} files on {self.filesystem.executor.host} failed: "
                           f"{stderr.strip() or f'{len(lines)} answers'}")
        found = []
        for read, line in zip(reads, lines):
            if line == "M":
                found.append(events.FetchedFile(read, None))
                continue
            _, identity, size, *data = line.split(" ")
            found.append(events.FetchedFile(read, *_identity_of(f"{identity} {size}".encode()),
                                            base64.b64decode("".join(data))))
        return found


_TRANSFERRED = re.compile(r"Total transferred file size: ([\d,]+) bytes")


#: rsync `--info=progress2` line: bytes done, percent, rate, time left.
_PROGRESS = re.compile(r"\A\s*([\d,]+)\s+(\d+)%\s+(\S+)\s+(\d+:\d{2}:\d{2})")
_TAIL = 1 << 16
_FILES = re.compile(r"Number of files: [\d,]+ \(reg: ([\d,]+)")
_FILES_SENT = re.compile(r"Number of regular files transferred: ([\d,]+)")


_RATE = re.compile(r"\A([\d.]+)([kMGT]?)B/s\Z")
_RATE_UNITS = {"": 1, "k": 1024, "M": 1024 ** 2, "G": 1024 ** 3, "T": 1024 ** 4}


def _bytes_per_second(rate: str) -> float | None:
    """rsync's rate (`2.36MB/s`, powers of 1024) in bytes per second."""
    match = _RATE.match(rate)
    return float(match.group(1)) * _RATE_UNITS[match.group(2)] if match else None


def _follow(process, on_chunk, on_progress) -> str:
    """Read `process`'s merged output as it arrives (`read1`: `read` would
    wait for 4096 bytes, ~70 progress lines): each chunk to `on_chunk`, each
    new `--info=progress2` line's match to `on_progress`; return its tail."""
    tail, pending = bytearray(), ""
    for chunk in iter(lambda: process.stdout.read1(4096), b""):
        tail += chunk
        del tail[:-_TAIL]
        on_chunk(chunk)
        pieces = re.split(r"[\r\n]", pending + chunk.decode(errors="replace"))
        pending = pieces.pop()
        latest = None
        for piece in pieces:
            if match := _PROGRESS.match(piece):
                latest = match
        if latest is not None:          # nothing new: a piece of a line, or other output
            on_progress(latest)
    return bytes(tail).decode(errors="replace")


def _count(pattern: re.Pattern, output: str) -> int | None:
    match = pattern.search(output)
    return int(match.group(1).replace(",", "")) if match else None


#: A directory upload in several streams is split into this many parts per
#: stream, so a stream done early takes the next (parts' sizes are not known).
PARTS_PER_STREAM = 4
#: How many directory levels a split looks into (never the whole tree).
PART_DEPTH = 3


def upload_parts(local: str, wanted: int) -> list[list[str]]:
    """The entries of directory `local` (paths relative to it) in at most
    `wanted` parts, for uploading in parallel: its entries, or, while they
    are fewer than `wanted`, its subdirectories' (up to `PART_DEPTH` levels),
    dealt in turn so each part has some of every directory."""
    def entries(relative: str) -> list[tuple[str, bool]]:
        with os.scandir(os.path.join(local, relative)) as listed:
            return sorted((os.path.join(relative, entry.name), entry.is_dir(follow_symlinks=False))
                          for entry in listed)

    found = entries("")
    for _ in range(PART_DEPTH - 1):
        if len(found) >= wanted or not any(is_dir for _, is_dir in found):
            break
        expanded = []
        for relative, is_dir in found:
            inside = entries(relative) if is_dir else []
            expanded.extend(inside or [(relative, is_dir)])
        found = expanded
    names = [relative for relative, _ in found]
    count = min(wanted, len(names))
    return [names[index::count] for index in range(count)]


#: How often a running transfer looks at how far it is, and whether it was cancelled.
_TICK_SECONDS = 0.1
CANCEL_CHECK_SECONDS = _TICK_SECONDS
#: Seconds of silence from rsync before an upload says it is checking what
#: the host has (a quick transfer never says it).
_CHECKING_AFTER = 1.0


class _Reader:
    """`read()` on a thread of its own; `done(timeout)` waits for it,
    `result()` is what it returned (or raises what it raised)."""

    def __init__(self, read):
        self._result, self._error = None, None

        def run():
            try:
                self._result = read()
            except BaseException as error:      # handed to the caller
                self._error = error

        self._thread = threading.Thread(target=run, daemon=True)
        self._thread.start()

    def done(self, timeout: float | None) -> bool:
        self._thread.join(timeout)
        return not self._thread.is_alive()

    def result(self):
        if self._error is not None:
            raise self._error
        return self._result


def _human(size: int) -> str:
    value = float(size)
    for unit in ("B", "KiB", "MiB", "GiB"):
        if value < 1024:
            return f"{int(value)} B" if unit == "B" else f"{value:.1f} {unit}"
        value /= 1024
    return f"{value:.1f} TiB"


#: `-a` without owner and group: copies belong to the user on the receiving
#: side. Preserving them made a root receiver chown every file to the
#: sender's numeric IDs (cluster account IDs mean nothing on a workstation,
#: and some filesystems or containers reject them: "chown ... Invalid
#: argument"); timestamps and permissions are still kept, which is what lets
#: a later run skip files already copied.
RSYNC_ARCHIVE = ("-a", "--no-owner", "--no-group")

#: What rsync's copies here take that an older rsync does not: arguments passed
#: whole, spaces and all (rsync 3.0), and one progress line for a whole copy
#: (rsync 3.1). macOS's own rsync (2.6.9, or openrsync) takes neither.
RSYNC_NEEDS = ("--protect-args", "--info=progress2")


def rsync_refuses(rsync: str = "rsync") -> str | None:
    """The option of RSYNC_NEEDS that `rsync` refuses, as it names it when
    asked with `--version` (which copies nothing); None when it takes them
    all, or when its answer names none of them (its copies then say what
    is wrong)."""
    try:
        result = subprocess.run([rsync, *RSYNC_NEEDS, "--version"], stdin=subprocess.DEVNULL,
                                capture_output=True, timeout=CONNECT_TIMEOUT, check=False)
    except (OSError, subprocess.TimeoutExpired):
        return None
    said = (result.stderr + result.stdout).decode(errors="replace")
    return None if result.returncode == 0 else next(
        (option for option in RSYNC_NEEDS if option.split("=")[0] in said), None)


class RsyncTransfer:
    """Resumable one-way sync over SSH (`--partial`).

    `show_progress` passes rsync's live progress through to stderr (for a
    terminal); `report` instead receives a progress line at most every
    `report_interval` seconds and when the transfer ends (for logs and IDE
    consoles, where an upload of hours would otherwise print nothing);
    `amounts` receives how far it is (`TransferProgress`) at most every
    `amount_interval` seconds and when it ends (for a progress bar).
    `raise_if_cancelled` is called about every `CANCEL_CHECK_SECONDS` while
    rsync runs: what it raises ends the rsyncs and is raised on (an upload
    of hours can be cancelled; it resumes where it stopped).

    With `upload_streams` > 1, a directory is uploaded in up to that many
    rsync streams at once, each over a shared connection of its own
    (`ssh_options_for_long_commands`: one stream's speed is capped by the
    round trip, not the link), in parts (`upload_parts`); in one stream, and
    saying why, when only one connection can be had. Every rsync runs over
    connections kept for long commands, so the short ones (a page reading
    the mission's files) are never queued behind a transfer."""

    def __init__(self, host: str, ssh: tuple[str, ...] = ("ssh",), rsync: str = "rsync",
                 show_progress: bool = False, report=None, report_interval: float = 30.0,
                 amounts=None, amount_interval: float = 1.0, clock=time.monotonic,
                 upload_streams: int = 1, raise_if_cancelled=None):
        _require_destination(host)
        if isinstance(upload_streams, bool) or not isinstance(upload_streams, int) or upload_streams < 1:
            raise ValueError(f"upload_streams must be an integer >= 1, not {upload_streams!r}")
        self.host = host
        self.ssh = tuple(ssh)
        self.rsync = rsync
        self.show_progress = show_progress
        self.report = report
        self.report_interval = report_interval
        self.amounts = amounts
        self.amount_interval = amount_interval
        self.clock = clock
        self.upload_streams = upload_streams
        self.raise_if_cancelled = raise_if_cancelled
        self._told_one_stream = False

    def sync(self, local: str, remote: str, *, size: int | None = None) -> int:
        if self.upload_streams > 1 and os.path.isdir(local):
            parts = upload_parts(local, self.upload_streams * PARTS_PER_STREAM)
            if len(parts) > 1:
                connections = ssh_options_for_long_commands(self.ssh, self.host,
                                                            min(self.upload_streams, len(parts)))
                if len(connections) > 1:
                    return self._sync_parts(local, remote, parts, size, connections)
                if not self._told_one_stream:
                    self._told_one_stream = True
                    self._note(f"uploading in one stream: only one SSH connection to {self.host} could be "
                               "opened (a new one needs a login prompt, or ~/.ssh/config keeps its own "
                               "ControlPath)")
        is_dir = os.path.isdir(local)
        source = local.rstrip("/") + "/" if is_dir else local
        target = remote.rstrip("/") + "/" if is_dir else remote
        parent = remote.rstrip("/") if is_dir else posixpath.dirname(remote)
        command = [
            self.rsync, *RSYNC_ARCHIVE, "--partial", "--protect-args", "--stats",
            "-e", shlex.join([*self.ssh, *self._long_command_options()]),
            "--rsync-path", f"mkdir -p {shlex.quote(parent)} && rsync",
            source, f"{self.host}:{target}",
        ]
        if (self.show_progress or self.report is not None or self.amounts is not None
                or self.raise_if_cancelled is not None):
            command.insert(1, "--info=progress2")
            stdout = self._stream(command, f"upload to {self.host}:{remote}", remote, size)
            returncode, stderr = self._returncode, self._stderr
        else:
            result = subprocess.run(command, capture_output=True, text=True, check=False)
            stdout, returncode, stderr = result.stdout, result.returncode, result.stderr
        if returncode != 0:
            raise HpcError(f"rsync to {self.host}:{remote} failed: {stderr.strip()}")
        match = _TRANSFERRED.search(stdout)
        return int(match.group(1).replace(",", "")) if match else 0

    def pull_tree(self, remote_dir: str, local_dir: str) -> int:
        """Copy a remote directory into `local_dir` (created if needed),
        updating files that changed and never deleting anything here;
        returns the number of files copied."""
        os.makedirs(local_dir, exist_ok=True)
        command = [
            self.rsync, *RSYNC_ARCHIVE, "--protect-args", "--stats",
            "-e", shlex.join([*self.ssh, *self._long_command_options()]),
            f"{self.host}:{remote_dir.rstrip('/')}/", local_dir.rstrip("/") + "/",
        ]
        result = subprocess.run(command, capture_output=True, text=True, check=False)
        if result.returncode != 0:
            raise HpcError(f"rsync from {self.host}:{remote_dir} failed: {result.stderr.strip()}")
        sent = _FILES_SENT.search(result.stdout)
        return int(sent.group(1).replace(",", "")) if sent else 0

    def fetch(self, remote_root: str, paths: list[str], local_root: str, *,
              size: int | None = None) -> FetchSummary:
        if not paths:
            return FetchSummary(0, 0, 0)
        import tempfile

        os.makedirs(local_root, exist_ok=True)
        with tempfile.NamedTemporaryFile("w", suffix=".files", delete=False) as listing:
            listing.write("".join(f"{path}\n" for path in paths))
        try:
            command = [
                self.rsync, *RSYNC_ARCHIVE, "--partial", "--protect-args", "--stats",
                f"--files-from={listing.name}",
                "-e", shlex.join([*self.ssh, *self._long_command_options()]),
                f"{self.host}:{remote_root.rstrip('/')}/", local_root.rstrip("/") + "/",
            ]
            where = f"download from {self.host}:{remote_root}"
            if self.show_progress or self.report is not None:
                command.insert(1, "--info=progress2")
                stdout = self._stream(command, where, local_root, size, download=True)
                returncode, stderr = self._returncode, self._stderr
            else:
                result = subprocess.run(command, capture_output=True, text=True, check=False)
                stdout, returncode, stderr = result.stdout, result.returncode, result.stderr
        finally:
            os.unlink(listing.name)
        if returncode != 0:
            raise HpcError(f"rsync from {self.host}:{remote_root} failed: {stderr.strip()}")
        sent = _FILES_SENT.search(stdout)
        size = _TRANSFERRED.search(stdout)
        return FetchSummary(
            len(paths),
            int(sent.group(1).replace(",", "")) if sent else 0,
            int(size.group(1).replace(",", "")) if size else 0,
        )

    def _stream(self, command: list[str], destination: str, remote: str | None = None,
                size: int | None = None, download: bool = False) -> str:
        """Run rsync, passing its progress on (see the class; `amounts` only
        for a copy into `remote`: an upload's place on the host, or a
        download's folder here; of `size` when known); return the tail of
        its output (the --stats summary is at the end)."""
        import sys

        started = self.clock()
        amounts = self.amounts if remote is not None else None

        def progress(match, finished: bool = False) -> TransferProgress:
            done = int(match.group(1).replace(",", "")) if match else 0
            if finished and size is not None:
                done = size                   # all of it is in place once rsync ends well
            return TransferProgress(remote, done, size, _bytes_per_second(match.group(3)) if match else None,
                                    self.clock() - started, finished, checking=match is None and not finished,
                                    download=download)

        def passed_on(chunk: bytes) -> None:
            if self.show_progress:
                sys.stderr.write(chunk.decode(errors="replace"))
                sys.stderr.flush()

        latest, last_report, last_amount = None, None, None
        told: "queue.SimpleQueue" = queue.SimpleQueue()

        def tell_progress() -> None:
            """Each new progress line, in order, as rsync wrote them."""
            nonlocal latest, last_report, last_amount
            while True:
                try:
                    latest = told.get_nowait()
                except queue.Empty:
                    return
                now = self.clock()
                if self.report is not None and (last_report is None or now - last_report >= self.report_interval):
                    self.report(self._progress_line(destination, latest))
                    last_report = now
                if amounts is not None and (last_amount is None or now - last_amount >= self.amount_interval):
                    amounts(progress(latest))
                    last_amount = now

        # rsync's output is read on a thread of its own, so this one tells
        # how far it is, and stops it when cancelled, also while rsync says
        # nothing (listing, or checking a large tree on the host: then, after
        # `_CHECKING_AFTER` seconds, it says it is checking).
        silent_since, said_checking = time.monotonic(), None
        with subprocess.Popen(command, stdout=subprocess.PIPE, stderr=subprocess.STDOUT) as process:
            reader = _Reader(lambda: _follow(process, passed_on, told.put))
            try:
                while not reader.done(timeout=_TICK_SECONDS):
                    self._check_cancelled()
                    tell_progress()
                    quiet = time.monotonic()
                    if (amounts is not None and latest is None and quiet - silent_since >= _CHECKING_AFTER
                            and (said_checking is None or quiet - said_checking >= self.amount_interval)):
                        amounts(progress(None))
                        said_checking = quiet
                tell_progress()
            except BaseException:
                process.terminate()
                reader.done(timeout=None)
                raise
            output = reader.result()
            self._returncode = process.wait()
        if self.show_progress:
            sys.stderr.write("\n")
        self._stderr = output[-2000:]
        if self._returncode == 0:
            if self.report is not None:
                self.report(self._finished_line(destination, latest, output))
            if amounts is not None:
                amounts(progress(latest, finished=True))
        return output

    def _long_command_options(self) -> tuple[str, ...]:
        """One rsync's SSH options: a connection other than short commands'."""
        return ssh_options_for_long_commands(self.ssh, self.host, 1)[0]

    def _check_cancelled(self) -> None:
        if self.raise_if_cancelled is not None:
            self.raise_if_cancelled()

    def _note(self, text: str) -> None:
        import sys

        if self.report is not None:
            self.report(text)
        elif self.show_progress:
            print(text, file=sys.stderr, flush=True)

    def _sync_parts(self, local: str, remote: str, parts: list[list[str]], size: int | None,
                    connections: list[tuple[str, ...]]) -> int:
        """Upload directory `local` to `remote` as `parts` (`upload_parts`),
        one rsync at a time over each of `connections` (SSH options);
        tells how far all of it is (summed). One part failing stops the rest."""
        import sys

        destination = f"upload to {self.host}:{remote}"
        streams = len(connections)
        lock = threading.Lock()
        in_place, rates, counted = [0] * len(parts), [None] * len(parts), [False] * len(parts)
        outputs: list[str | None] = [None] * len(parts)
        failures: list[str] = []
        running: set[subprocess.Popen] = set()
        stop = threading.Event()
        waiting: "queue.Queue[int]" = queue.Queue()
        for index in range(len(parts)):
            waiting.put(index)
        started = self.clock()

        def summed(finished: bool = False) -> TransferProgress:
            with lock:
                done = sum(in_place)
                rate = sum(value for value in rates if value) or None
                checking = not any(counted) and not finished
            if finished and size is not None:
                done = size                       # all of it is in place once every part ended well
            return TransferProgress(remote, done, size, None if finished else rate,
                                    self.clock() - started, finished, checking=checking)

        def upload(index: int, listings: str, options: tuple[str, ...]) -> None:
            listing = os.path.join(listings, f"part-{index}")
            with open(listing, "w") as file:
                file.write("".join(f"{name}\n" for name in parts[index]))
            command = [
                self.rsync, "--info=progress2", *RSYNC_ARCHIVE, "-r", "--partial", "--protect-args",
                "--stats", f"--files-from={listing}",
                "-e", shlex.join([*self.ssh, *options]),
                "--rsync-path", f"mkdir -p {shlex.quote(remote.rstrip('/'))} && rsync",
                local.rstrip("/") + "/", f"{self.host}:{remote.rstrip('/')}/",
            ]

            def told(match) -> None:
                with lock:
                    in_place[index] = int(match.group(1).replace(",", ""))
                    rates[index] = _bytes_per_second(match.group(3))
                    counted[index] = True

            with subprocess.Popen(command, stdout=subprocess.PIPE, stderr=subprocess.STDOUT) as process:
                with lock:
                    running.add(process)
                output = _follow(process, lambda chunk: None, told)
                returncode = process.wait()
                with lock:
                    running.discard(process)
            with lock:
                rates[index], outputs[index] = None, output
                if returncode != 0 and not stop.is_set():
                    failures.append(output[-2000:].strip())
                    stop.set()

        def stream(listings: str, options: tuple[str, ...]) -> None:
            while not stop.is_set():
                try:
                    index = waiting.get_nowait()
                except queue.Empty:
                    return
                upload(index, listings, options)

        def tell(last: list) -> None:
            now = self.clock()
            progress = summed()
            if self.report is not None and (last[0] is None or now - last[0] >= self.report_interval):
                self.report(self._parts_line(destination, progress, parts, outputs, streams))
                last[0] = now
            if self.amounts is not None and (last[1] is None or now - last[1] >= self.amount_interval):
                self.amounts(progress)
                last[1] = now
            if self.show_progress:
                sys.stderr.write("\r\033[K" + self._parts_line(destination, progress, parts, outputs, streams))
                sys.stderr.flush()

        with tempfile.TemporaryDirectory(prefix="naavik-upload-") as listings:
            workers = [threading.Thread(target=stream, args=(listings, options), daemon=True)
                       for options in connections]
            for worker in workers:
                worker.start()
            last: list = [None, None]
            try:
                while any(worker.is_alive() for worker in workers):
                    next(worker for worker in workers if worker.is_alive()).join(timeout=_TICK_SECONDS)
                    self._check_cancelled()
                    tell(last)
            except BaseException:                 # Ctrl-C, or the operation stopping: end every stream
                stop.set()
                with lock:
                    for process in running:
                        process.terminate()
                for worker in workers:
                    worker.join()
                raise
        if self.show_progress:
            sys.stderr.write("\n")
        if failures:
            raise HpcError(f"rsync to {self.host}:{remote} failed: {failures[0]}")
        done = [output for output in outputs if output is not None]
        if self.report is not None:
            files = sum(_count(_FILES, output) or 0 for output in done)
            sent = sum(_count(_FILES_SENT, output) or 0 for output in done)
            self.report(f"{destination} finished: {_human(summed(finished=True).bytes_in_place)} in place in "
                        f"{streams} streams; {sent:,} of {files:,} files sent now, "
                        f"{files - sent:,} were already there")
        if self.amounts is not None:
            self.amounts(summed(finished=True))
        return sum(_count(_TRANSFERRED, output) or 0 for output in done)

    @staticmethod
    def _parts_line(destination: str, progress: TransferProgress, parts, outputs, streams: int) -> str:
        of = "" if progress.size is None else f" of {_human(progress.size)}"
        rate = "" if not progress.bytes_per_second else f", {_human(int(progress.bytes_per_second))}/s"
        ended = sum(output is not None for output in outputs)
        where = (f"checking which files are there already{of and f' ({of.strip()})'}" if progress.checking
                 else f"{_human(progress.bytes_in_place)}{of} in place")
        return f"{destination}: {where} ({ended} of {len(parts)} parts done, {streams} streams){rate}"

    @staticmethod
    def _finished_line(destination: str, latest, output: str) -> str:
        line = f"{destination} finished"
        if latest is not None:
            line += f": {_human(int(latest.group(1).replace(',', '')))} in place"
        files, sent = _FILES.search(output), _FILES_SENT.search(output)
        if files and sent:
            total, now = (int(match.group(1).replace(",", "")) for match in (files, sent))
            # Says whether an interrupted upload really resumed.
            moved = "fetched" if destination.startswith("download") else "sent"
            line += f"; {now:,} of {total:,} files {moved} now, {total - now:,} were already there"
        return line

    @staticmethod
    def _progress_line(destination: str, match) -> str:
        done, percent, rate, left = match.groups()
        # rsync lists large trees incrementally, so early percentages are of
        # the files listed so far.
        return (f"{destination}: {_human(int(done.replace(',', '')))} in place "
                f"({percent}% of the files listed so far), {rate}, about {left} left")
