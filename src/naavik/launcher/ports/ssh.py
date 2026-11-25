"""Cluster adapters over the user's OpenSSH: executor, filesystem, a file's
bytes for `naavik.events` stores, and rsync transfer (Slurm-specific
adapters live in `naavik.hpc`).

SSH uses the user's own configuration, agent, host keys, and control
connections; nothing is stored and MFA is never automated (`BatchMode=yes`
fails fast instead of prompting). Remote commands are argument vectors,
each argument quoted for the remote shell.
"""

from __future__ import annotations

import os
import posixpath
import re
import shlex
import subprocess
import time
import uuid

from naavik import events
from naavik.launcher.errors import HpcError
from naavik.launcher.names import check_command_argument
from naavik.launcher.compile.plan import ExecutionContext
from naavik.launcher.ports import ExecResult, FetchSummary, Stat
from naavik.launcher.ports.shell import exec_script

SSH_OPTIONS = ("-o", "BatchMode=yes", "-T")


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
        return [*self.ssh, *SSH_OPTIONS, "--", self.host, shlex.join(remote)]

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
    Each method is one SSH command; a missing file is told apart by the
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

    def stat(self) -> tuple[str, int] | None:
        status, stdout, stderr = self.filesystem.executor.run_bytes(
            ["sh", "-c", f'test -e "$1" || exit {self._MISSING}; exec stat -c "%d:%i %s" -- "$1"',
             "sh", self.path])
        if status == self._MISSING:
            return None
        if status != 0:
            raise HpcError(f"stat {self} failed: {stderr.strip()}")
        identity, size = stdout.decode().split()
        # The file's own identity, as its writer there records it in the
        # summary (`LocalByteSource`'s format): where it is read from is not
        # part of it.
        return f"file:{identity}", int(size)

    def read(self, start: int, length: int | None = None) -> bytes:
        script = (f'test -e "$2" || exit {self._MISSING}; tail -c +"$1" -- "$2"'
                  + ('' if length is None else ' | head -c "$3"'))
        argv = ["sh", "-c", script, "sh", str(start + 1), self.path]
        if length is not None:
            argv.append(str(length))
        status, stdout, stderr = self.filesystem.executor.run_bytes(argv)
        if status == self._MISSING:
            raise FileNotFoundError(str(self))
        if status != 0:
            raise HpcError(f"reading {self} failed: {stderr.strip()}")
        return stdout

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
    consoles, where an upload of hours would otherwise print nothing)."""

    def __init__(self, host: str, ssh: tuple[str, ...] = ("ssh",), rsync: str = "rsync",
                 show_progress: bool = False, report=None, report_interval: float = 30.0,
                 clock=time.monotonic):
        _require_destination(host)
        self.host = host
        self.ssh = tuple(ssh)
        self.rsync = rsync
        self.show_progress = show_progress
        self.report = report
        self.report_interval = report_interval
        self.clock = clock

    def sync(self, local: str, remote: str) -> int:
        is_dir = os.path.isdir(local)
        source = local.rstrip("/") + "/" if is_dir else local
        target = remote.rstrip("/") + "/" if is_dir else remote
        parent = remote.rstrip("/") if is_dir else posixpath.dirname(remote)
        command = [
            self.rsync, *RSYNC_ARCHIVE, "--partial", "--protect-args", "--stats",
            "-e", shlex.join([*self.ssh, *SSH_OPTIONS]),
            "--rsync-path", f"mkdir -p {shlex.quote(parent)} && rsync",
            source, f"{self.host}:{target}",
        ]
        if self.show_progress or self.report is not None:
            command.insert(1, "--info=progress2")
            stdout = self._stream(command, f"upload to {self.host}:{remote}")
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
            "-e", shlex.join([*self.ssh, *SSH_OPTIONS]),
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
                "-e", shlex.join([*self.ssh, *SSH_OPTIONS]),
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

    def _stream(self, command: list[str], destination: str) -> str:
        """Run rsync, passing its progress on (see the class); return the
        tail of its output (the --stats summary is at the end)."""
        import sys

        # One merged pipe: reading two pipes in turn could deadlock.
        # The context manager closes the pipe and reaps the process, also
        # when reading is interrupted (Ctrl-C).
        with subprocess.Popen(command, stdout=subprocess.PIPE, stderr=subprocess.STDOUT) as process:
            tail = bytearray()
            pending, latest, last_report = "", None, None
            for chunk in iter(lambda: process.stdout.read(4096), b""):
                tail += chunk
                del tail[:-_TAIL]
                if self.show_progress:
                    sys.stderr.write(chunk.decode(errors="replace"))
                    sys.stderr.flush()
                if self.report is None:
                    continue
                pieces = re.split(r"[\r\n]", pending + chunk.decode(errors="replace"))
                pending = pieces.pop()
                for piece in pieces:
                    if match := _PROGRESS.match(piece):
                        latest = match
                now = self.clock()
                if latest is not None and (last_report is None
                                           or now - last_report >= self.report_interval):
                    self.report(self._progress_line(destination, latest))
                    last_report = now
            self._returncode = process.wait()
        if self.show_progress:
            sys.stderr.write("\n")
        output = bytes(tail).decode(errors="replace")
        self._stderr = output[-2000:]
        if self.report is not None and self._returncode == 0:
            self.report(self._finished_line(destination, latest, output))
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
