"""The caller's side: one components process per components package, kept
running and asked every question about that package.

`ComponentServices(repository)` answers a question (`ask`) by asking it of
the process for the package it imports (`questions.parts`), started the
first time and kept while the repository's code is the same: a process is
replaced when the code state the caller gives changes, after it answered
that its package cannot be imported (an import that failed half way may
have left part of a package registered), when it took longer than it was
allowed (it is ended), and when it ended by itself: a question a process
that had answered before ends without answering is asked once more, of a
new one (what ended it was not that question's import). Processes of different
packages answer at once; one process answers one question at a time.
`services_for(repository)` is this process's, closed at exit.
"""

from __future__ import annotations

import atexit
import json
import os
import selectors
import shutil
import subprocess
import sys
import tempfile
import threading
import time
from collections.abc import Mapping
from pathlib import Path

from naavik.component_services import questions


class ServiceFailed(Exception):
    """A components process ended without answering; `reason` is the last
    line it wrote to its standard error (or its exit status)."""

    def __init__(self, reason: str):
        self.reason = reason
        super().__init__(reason)


class ServiceTimeout(Exception):
    """A components process did not answer in the time it was allowed (it
    is ended)."""


def _environment() -> dict[str, str]:
    """This naavik first on the process's path; it reads the repository and
    writes nothing there (no `__pycache__`)."""
    import naavik

    framework = os.path.dirname(os.path.dirname(naavik.__file__))
    return {**os.environ, "PYTHONDONTWRITEBYTECODE": "1", "PYTHONPATH": os.pathsep.join(
        filter(None, [framework, os.environ.get("PYTHONPATH")]))}


class ComponentsProcess:
    """One running components process (`python -m naavik.component_services
    --package PACKAGE`, in the repository), and the code state it started
    with. Its standard error goes to a file, read when it fails."""

    def __init__(self, repository: Path, package: str | None, code_state: str):
        self.package, self.code_state = package, code_state
        self.lock = threading.Lock()
        self._folder = tempfile.mkdtemp(prefix="naavik-components-")
        self._errors = open(os.path.join(self._folder, "stderr"), "w+b")
        self._process = subprocess.Popen(
            [sys.executable, "-m", "naavik.component_services", "--package", package or ""],
            cwd=repository, env=_environment(), stdin=subprocess.PIPE, stdout=subprocess.PIPE,
            stderr=self._errors, start_new_session=True)    # Ctrl-C is for the caller; input ending ends it
        self._pending = b""
        #: How many questions it answered.
        self.answered = 0

    @property
    def running(self) -> bool:
        return self._process.poll() is None

    def ask(self, request: Mapping, timeout: float) -> dict:
        """Its answer to `request`; ServiceTimeout after `timeout` s (it is
        ended), ServiceFailed when it ends without one."""
        try:
            self._process.stdin.write(json.dumps(request, sort_keys=True).encode() + b"\n")
            self._process.stdin.flush()
        except (BrokenPipeError, OSError):
            raise ServiceFailed(self._reason()) from None
        line = self._line(timeout)
        self.answered += 1
        return json.loads(line)

    def _line(self, timeout: float) -> bytes:
        deadline = time.monotonic() + timeout
        output = self._process.stdout.fileno()
        with selectors.DefaultSelector() as selector:
            selector.register(output, selectors.EVENT_READ)
            while b"\n" not in self._pending:
                remaining = deadline - time.monotonic()
                if remaining <= 0 or not selector.select(remaining):
                    self.close()
                    raise ServiceTimeout()
                chunk = os.read(output, 1 << 16)
                if not chunk:
                    raise ServiceFailed(self._reason())
                self._pending += chunk
        line, _, self._pending = self._pending.partition(b"\n")
        return line

    def _reason(self) -> str:
        try:
            status = self._process.wait(timeout=5)
        except subprocess.TimeoutExpired:
            self.close()
            status = self._process.returncode
        self._errors.seek(0)
        lines = self._errors.read().decode(errors="replace").strip().splitlines()
        return lines[-1] if lines else f"exit status {status}"

    def close(self) -> None:
        """End it (its input ends; ended if it does not stop by itself)."""
        if self._process.poll() is None:
            try:
                self._process.stdin.close()
                self._process.wait(timeout=2)
            except (OSError, subprocess.TimeoutExpired):
                self._process.kill()
                self._process.wait()
        for stream in (self._process.stdin, self._process.stdout):
            try:
                stream.close()
            except OSError:
                pass
        self._errors.close()
        shutil.rmtree(self._folder, ignore_errors=True)


class ComponentServices:
    """The components processes answering questions about `repository`'s
    components, one per components package (see the module)."""

    def __init__(self, repository: str | os.PathLike):
        self.repository = Path(repository).resolve()
        self._lock = threading.Lock()
        self._processes: dict[str | None, ComponentsProcess] = {}

    def ask(self, request: Mapping, *, code_state: str, timeout: float) -> dict:
        """The answer to `request` (`questions.answer`'s shape) with the
        repository's code as it is in `code_state`."""
        answers = [self._ask_part(package, part, code_state, timeout)
                   for package, part in questions.parts(request)]
        return questions.joined(request, answers)

    def _ask_part(self, package: str | None, part: dict, code_state: str, timeout: float) -> dict:
        process = self._process(package, code_state)
        with process.lock:
            try:
                given = process.ask(part, timeout)
            except ServiceFailed:
                self._forget(process)
                if not process.answered:
                    raise
                # Asked once more, of a new process: one that fails too has answered nothing.
                return self._ask_part(package, part, code_state, timeout)
            except ServiceTimeout:
                self._forget(process)
                raise
        if "error" in given:            # a failed import may have left part of the package registered
            self._forget(process)
        return given

    def _process(self, package: str | None, code_state: str) -> ComponentsProcess:
        with self._lock:
            process = self._processes.get(package)
            if process is not None and (process.code_state != code_state or not process.running):
                del self._processes[package]
                process.close()
                process = None
            if process is None:
                process = self._processes[package] = ComponentsProcess(self.repository, package, code_state)
            return process

    def _forget(self, process: ComponentsProcess) -> None:
        with self._lock:
            if self._processes.get(process.package) is process:
                del self._processes[process.package]
        process.close()

    def close(self) -> None:
        """End every components process."""
        with self._lock:
            processes, self._processes = list(self._processes.values()), {}
        for process in processes:
            with process.lock:
                process.close()


_services: dict[Path, ComponentServices] = {}
_services_lock = threading.Lock()


def services_for(repository: str | os.PathLike) -> ComponentServices:
    """This process's components processes for `repository` (ended at exit)."""
    root = Path(repository).resolve()
    with _services_lock:
        if not _services:
            atexit.register(close_all)
        services = _services.get(root)
        if services is None:
            services = _services[root] = ComponentServices(root)
        return services


def close_all() -> None:
    """End every components process this process started."""
    with _services_lock:
        every, _ = list(_services.values()), _services.clear()
    for services in every:
        services.close()
