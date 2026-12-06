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

    def options(self, ssh: tuple[str, ...], host: str) -> tuple[str, ...]:
        """The options a command to `host` adds to `SSH_OPTIONS`: the
        timeouts the configuration lacks, and the shared connection's, once
        it is open (opening it first when it is not)."""
        with self._lock:
            shared = self._hosts.get((ssh, host))
            if shared is None:
                shared = self._hosts[(ssh, host)] = _SharedHost(self, ssh, host, self._socket(ssh, host))
        return shared.options()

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

    def _socket(self, ssh: tuple[str, ...], host: str) -> str | None:
        path = os.path.join(self._folder(), _socket_name(ssh, host))
        return path if len(path) <= self._MAX_SOCKET_PATH else None


def record_path() -> Path:
    """Where a process records its connections folder for other naavik
    processes (`SharedConnections.share_with_other_processes`)."""
    from naavik.paths import app_dir

    return app_dir("state") / "ssh" / "connections.json"


def _socket_name(ssh: tuple[str, ...], host: str) -> str:
    """A connection's socket name: the same in every process for the same
    ssh command and host, so one process finds another's."""
    return hashlib.sha256(repr((ssh, host)).encode()).hexdigest()[:16]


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


def _recorded_socket(ssh: tuple[str, ...], host: str) -> str | None:
    """The socket of the recorded process's connection to `host` (same ssh
    command), when this process may use it: the record is from this machine
    and boot, by another live process; its folder is a private folder of
    this user's; the socket is there and its connection answers."""
    record = _read_record()
    if (record is None or record.get("pid") == os.getpid() or not _process_alive(record.get("pid"))
            or record.get("machine") != socket.gethostname() or record.get("boot") != _boot_id()):
        return None
    folder = record.get("folder")
    if not isinstance(folder, str) or not _private_folder(folder):
        return None
    path = os.path.join(folder, _socket_name(ssh, host))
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

    def __init__(self, owner: SharedConnections, ssh: tuple[str, ...], host: str, socket: str | None):
        self.ssh, self.host, self.socket = ssh, host, socket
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
                    self._borrowed = _recorded_socket(self.ssh, self.host)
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


def ssh_options(ssh: tuple[str, ...], host: str) -> tuple[str, ...]:
    """Every option a command to `host` runs with."""
    return (*SSH_OPTIONS, *shared_connections.options(ssh, host))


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

    def stat(self, path: str) -> Stat | None:
        status, stdout, _ = self.executor.run_bytes(["stat", "-c", "%s %F", path])
        if status != 0:
            return None
        size, kind = stdout.decode().strip().split(" ", 1)
        return Stat(int(size), kind == "directory")

    def byte_source(self, path: str) -> "SshByteSource":
        return SshByteSource(self, path)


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
    _STAT = 'stat -c "%d:%i %s" -- "$2"'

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

    @staticmethod
    def _identity(line: bytes) -> tuple[str, int]:
        identity, size = line.decode().split()
        # The file's own identity, as its writer there records it in the
        # summary (`LocalByteSource`'s format): where it is read from is not
        # part of it.
        return f"file:{identity}", int(size)

    def stat(self) -> tuple[str, int] | None:
        found = self._run("stat", f"exec {self._STAT}")
        return None if found is None else self._identity(found)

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
        return (*self._identity(line), data)

    def sibling(self, name: str) -> "SshByteSource":
        return SshByteSource(self.filesystem, posixpath.join(posixpath.dirname(self.path), name))

    def __str__(self) -> str:
        return f"{self.filesystem.executor.host}:{self.path}"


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


class RsyncTransfer:
    """Resumable one-way sync over SSH (`--partial`).

    `show_progress` passes rsync's live progress through to stderr (for a
    terminal); `report` instead receives a progress line at most every
    `report_interval` seconds and when the transfer ends (for logs and IDE
    consoles, where an upload of hours would otherwise print nothing);
    `amounts` receives how far it is (`TransferProgress`) at most every
    `amount_interval` seconds and when it ends (for a progress bar)."""

    def __init__(self, host: str, ssh: tuple[str, ...] = ("ssh",), rsync: str = "rsync",
                 show_progress: bool = False, report=None, report_interval: float = 30.0,
                 amounts=None, amount_interval: float = 1.0, clock=time.monotonic):
        _require_destination(host)
        self.host = host
        self.ssh = tuple(ssh)
        self.rsync = rsync
        self.show_progress = show_progress
        self.report = report
        self.report_interval = report_interval
        self.amounts = amounts
        self.amount_interval = amount_interval
        self.clock = clock

    def sync(self, local: str, remote: str, *, size: int | None = None) -> int:
        is_dir = os.path.isdir(local)
        source = local.rstrip("/") + "/" if is_dir else local
        target = remote.rstrip("/") + "/" if is_dir else remote
        parent = remote.rstrip("/") if is_dir else posixpath.dirname(remote)
        command = [
            self.rsync, *RSYNC_ARCHIVE, "--partial", "--protect-args", "--stats",
            "-e", shlex.join([*self.ssh, *ssh_options(self.ssh, self.host)]),
            "--rsync-path", f"mkdir -p {shlex.quote(parent)} && rsync",
            source, f"{self.host}:{target}",
        ]
        if self.show_progress or self.report is not None or self.amounts is not None:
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
            "-e", shlex.join([*self.ssh, *ssh_options(self.ssh, self.host)]),
            f"{self.host}:{remote_dir.rstrip('/')}/", local_dir.rstrip("/") + "/",
        ]
        result = subprocess.run(command, capture_output=True, text=True, check=False)
        if result.returncode != 0:
            raise HpcError(f"rsync from {self.host}:{remote_dir} failed: {result.stderr.strip()}")
        sent = _FILES_SENT.search(result.stdout)
        return int(sent.group(1).replace(",", "")) if sent else 0

    def fetch(self, remote_root: str, paths: list[str], local_root: str) -> FetchSummary:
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
                "-e", shlex.join([*self.ssh, *ssh_options(self.ssh, self.host)]),
                f"{self.host}:{remote_root.rstrip('/')}/", local_root.rstrip("/") + "/",
            ]
            where = f"download from {self.host}:{remote_root}"
            if self.show_progress or self.report is not None:
                command.insert(1, "--info=progress2")
                stdout = self._stream(command, where)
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
                size: int | None = None) -> str:
        """Run rsync, passing its progress on (see the class; `amounts` only
        for an upload to `remote`, of `size` when known); return the tail of
        its output (the --stats summary is at the end)."""
        import sys

        started = self.clock()
        amounts = self.amounts if remote is not None else None

        def progress(match, finished: bool = False) -> TransferProgress:
            done = int(match.group(1).replace(",", "")) if match else 0
            if finished and size is not None:
                done = size                   # all of it is in place once rsync ends well
            return TransferProgress(remote, done, size, _bytes_per_second(match.group(3)) if match else None,
                                    self.clock() - started, finished)

        # One merged pipe: reading two pipes in turn could deadlock.
        # The context manager closes the pipe and reaps the process, also
        # when reading is interrupted (Ctrl-C).
        with subprocess.Popen(command, stdout=subprocess.PIPE, stderr=subprocess.STDOUT) as process:
            tail = bytearray()
            pending, latest, last_report, last_amount = "", None, None, None
            # read1: what is there now (read would wait for 4096 bytes, ~70 progress lines).
            for chunk in iter(lambda: process.stdout.read1(4096), b""):
                tail += chunk
                del tail[:-_TAIL]
                if self.show_progress:
                    sys.stderr.write(chunk.decode(errors="replace"))
                    sys.stderr.flush()
                if self.report is None and amounts is None:
                    continue
                pieces = re.split(r"[\r\n]", pending + chunk.decode(errors="replace"))
                pending = pieces.pop()
                fresh = False
                for piece in pieces:
                    if match := _PROGRESS.match(piece):
                        latest, fresh = match, True
                if not fresh:                 # nothing new to tell (a piece of a line, or other output)
                    continue
                now = self.clock()
                if self.report is not None and (last_report is None
                                                or now - last_report >= self.report_interval):
                    self.report(self._progress_line(destination, latest))
                    last_report = now
                if amounts is not None and (last_amount is None
                                            or now - last_amount >= self.amount_interval):
                    amounts(progress(latest))
                    last_amount = now
            self._returncode = process.wait()
        if self.show_progress:
            sys.stderr.write("\n")
        output = bytes(tail).decode(errors="replace")
        self._stderr = output[-2000:]
        if self._returncode == 0:
            if self.report is not None:
                self.report(self._finished_line(destination, latest, output))
            if amounts is not None:
                amounts(progress(latest, finished=True))
        return output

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
