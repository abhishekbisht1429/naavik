"""The caller's side: one components process per components package, kept
running and asked every question about that package.

`ComponentServices(repository)` answers a question (`ask`) by asking it of
the process for the package it imports (`questions.parts`), started the
first time and kept while what it imported is the same: a process is
replaced when a file it imported from the repository changed (or a folder
holding one: a module was added or removed there; `imported`), after it answered
that its package cannot be imported (an import that failed half way may
have left part of a package registered), when it took longer than it was
allowed (it is ended), and when it ended by itself: a question a process
that had answered before ends without answering is asked once more, of a
new one (what ended it was not that question's import), and so is a question
that waited for a process ended meanwhile. Processes of different packages
answer at once; one process answers one question at a time, and is ended
only by whoever holds its lock, never while it answers.

A components process is forked from the repository's base process
(`BaseProcess`, started with the first one or by `start`), which has
naavik imported already, and replaced when it ends; where a process cannot
fork (no `os.fork`; macOS, where forking after imports is unsafe), or once
a new base failed to fork its first, each is started by itself (`python -m
naavik.component_services --package PACKAGE`). Both answer the same.

Learned libraries: the third-party packages a components process reports it
imported are imported by the base too (in the background, after the
answer), so later components processes start with them; a new base learns
again what its last one had. A library whose import registers anything or
leaves a thread running is never learned: the base and its components
processes are replaced by clean ones. One that fails to import in the base
is never tried again. When naavik's own source (in a Git checkout) or a
learned library changed, the base and its components processes are
replaced. A change to anything else (session YAML, logs, data) replaces no
process.
`services_for(repository)` is this process's, closed at exit.
"""

from __future__ import annotations

import atexit
import json
import os
import selectors
import shutil
import socket
import subprocess
import sys
import tempfile
import threading
import time
from collections.abc import Mapping
from pathlib import Path

from naavik.component_services import imported, questions
from naavik.sorted_json import sorted_json

#: Whether components processes can be forked from a base process here.
FORKS = hasattr(os, "fork") and hasattr(socket, "send_fds") and sys.platform != "darwin"

#: How long the base process may take to import naavik and fork (s).
BASE_START_TIMEOUT = 60.0

#: How long a components process may take to end once its input ended (s).
STOP_GRACE = 2.0


class ServiceFailed(Exception):
    """A components process ended without answering; `reason` is the last
    line it wrote to its standard error (or its exit status)."""

    def __init__(self, reason: str):
        self.reason = reason
        super().__init__(reason)


class ServiceTimeout(Exception):
    """A components process did not answer in the time it was allowed (it
    is ended)."""


class BaseUnavailable(Exception):
    """The base process could not fork a components process (it failed to
    start, ended, or took over BASE_START_TIMEOUT)."""


def project_environment(repository: Path) -> dict[str, str]:
    """The environment of a process reading `repository`'s code: this naavik
    first on its path, then the project's `code.python_paths` (as a launch
    puts them; the repository itself is the process's folder), then what
    was there. It reads the repository and writes nothing there (no
    `__pycache__`). An unreadable project file adds no paths: the launch
    says what is wrong with it."""
    import yaml

    import naavik
    from naavik.config_files.new_files import project_python_paths
    from naavik.launcher.errors import HpcError

    framework = os.path.dirname(os.path.dirname(naavik.__file__))
    try:
        paths = [str(path) for path in project_python_paths(repository)]
    except (OSError, yaml.YAMLError, HpcError):     # an unreadable project file: a launch reports it
        paths = []
    # Run in the repository, an inherited relative entry would name a folder there.
    inherited = [os.path.abspath(entry) for entry in os.environ.get("PYTHONPATH", "").split(os.pathsep) if entry]
    return {**os.environ, "PYTHONDONTWRITEBYTECODE": "1", "PYTHONPATH": os.pathsep.join(
        [framework, *paths, *inherited])}


class BaseProcess:
    """The repository's base process (`naavik.component_services.base`):
    started in the repository, it imports naavik, then forks components
    processes when asked. Its output goes to a file, read when it fails."""

    def __init__(self, repository: Path):
        self._folder = tempfile.mkdtemp(prefix="naavik-components-base-")
        self._output = open(os.path.join(self._folder, "output"), "w+b")
        self._control, theirs = socket.socketpair()
        self._process = subprocess.Popen(
            [sys.executable, "-m", "naavik.component_services", "--base", str(theirs.fileno())],
            cwd=repository, env=project_environment(repository), stdin=subprocess.DEVNULL, stdout=self._output,
            stderr=self._output, pass_fds=[theirs.fileno()], start_new_session=True)
        theirs.close()
        self._replies = self._control.makefile("rb")
        self._lock = threading.Lock()
        #: How many components processes it forked.
        self.forked = 0
        #: What it imported that a change to replaces it (path -> stamp).
        self.files: dict[str, list[int] | None] = {}

    @property
    def running(self) -> bool:
        return self._process.poll() is None

    def fork(self, status_path: str, questions_socket: socket.socket, errors: int) -> int:
        """A new components process answering on `questions_socket`
        (standard error: `errors`; exit status written to `status_path`):
        its pid. BaseUnavailable when the base cannot fork it."""
        reply = self._request({"fork": status_path}, [questions_socket.fileno(), errors])
        self.forked += 1
        self.files.update(reply["files"])
        return reply["pid"]

    def learn(self, libraries: list[str]) -> dict:
        """Import `libraries` in it (`base.py`'s `learn` request): its reply."""
        reply = self._request({"learn": libraries}, [])
        self.files.update(reply["files"])
        return reply

    def end(self, pid: int) -> None:
        """End its components process `pid`."""
        self._request({"end": pid}, [])

    def _request(self, request: dict, descriptors: list[int]) -> dict:
        with self._lock:
            try:
                self._control.settimeout(BASE_START_TIMEOUT)
                socket.send_fds(self._control, [json.dumps(request).encode() + b"\n"], descriptors)
                line = self._replies.readline()
            except OSError as error:        # socket.timeout too
                raise BaseUnavailable(f"the base process did not answer: {error}") from None
            if not line:
                raise BaseUnavailable(f"the base process ended: {self._last_output()}")
            return json.loads(line)

    def _last_output(self) -> str:
        try:
            status = self._process.wait(timeout=5)
        except subprocess.TimeoutExpired:
            status = None
        self._output.seek(0)
        lines = self._output.read().decode(errors="replace").strip().splitlines()
        return lines[-1] if lines else f"exit status {status}"

    def close(self) -> None:
        """End it (its socket ends; ended if it does not stop by itself).
        Its components processes are ended first by their callers."""
        with self._lock:
            for stream in (self._replies, self._control):
                try:
                    stream.close()
                except OSError:
                    pass
        try:
            self._process.wait(timeout=STOP_GRACE)
        except subprocess.TimeoutExpired:
            self._process.kill()
            self._process.wait()
        self._output.close()
        shutil.rmtree(self._folder, ignore_errors=True)


class ComponentsProcess:
    """One running components process, and the files it imported (`files`).
    Its standard error goes to a file, read when it fails. How it was
    started (`StartedComponentsProcess`, `ForkedComponentsProcess`) gives
    how it is written to, read from, and ended."""

    def __init__(self, package: str | None):
        self.package = package
        self.lock = threading.Lock()
        self._folder = tempfile.mkdtemp(prefix="naavik-components-")
        self._errors = open(os.path.join(self._folder, "stderr"), "w+b")
        self._pending = b""
        #: How many questions it answered.
        self.answered = 0
        #: The third-party libraries its last answer said it imported.
        self.libraries: list[str] = []
        #: The repository's files it imported, and folders holding them (path -> stamp).
        self.files: dict[str, list[int] | None] = {}
        #: Ended and its files removed (`close`): never asked again.
        self.retired = False

    # -- how it was started ------------------------------------------------------------------

    def _send(self, data: bytes) -> None:
        raise NotImplementedError

    def _output(self) -> int:
        """The file descriptor its answers are read from."""
        raise NotImplementedError

    def _exit_status(self, wait: float) -> int | None:
        """Its exit status, waiting up to `wait` s for it to end; None
        while it runs."""
        raise NotImplementedError

    def _stop(self) -> None:
        """End it: its input ends; ended if it does not stop by itself."""
        raise NotImplementedError

    # -- the same for each --------------------------------------------------------------------

    @property
    def running(self) -> bool:
        return self._exit_status(0) is None

    def ask(self, request: Mapping, timeout: float) -> dict:
        """Its answer to `request`; ServiceTimeout after `timeout` s (it is
        ended), ServiceFailed when it ends without one."""
        try:
            self._send(sorted_json(request).encode() + b"\n")
        except OSError:
            raise ServiceFailed(self._reason()) from None
        line = self._line(timeout)
        self.answered += 1
        given = json.loads(line)
        self.libraries = given.pop("libraries", [])
        self.files.update(given.pop("files", {}))
        return given

    def _line(self, timeout: float) -> bytes:
        deadline = time.monotonic() + timeout
        output = self._output()
        with selectors.DefaultSelector() as selector:
            selector.register(output, selectors.EVENT_READ)
            while b"\n" not in self._pending:
                remaining = deadline - time.monotonic()
                if remaining <= 0 or not selector.select(remaining):
                    self.close()
                    raise ServiceTimeout()
                try:
                    chunk = os.read(output, 1 << 16)
                except ConnectionResetError:    # it ended with our question unread
                    chunk = b""
                if not chunk:
                    raise ServiceFailed(self._reason())
                self._pending += chunk
        line, _, self._pending = self._pending.partition(b"\n")
        return line

    def _reason(self) -> str:
        status = self._exit_status(5)
        if status is None:
            self._stop()
            status = self._exit_status(5)
        self._errors.seek(0)
        lines = self._errors.read().decode(errors="replace").strip().splitlines()
        return lines[-1] if lines else f"exit status {status}"

    def close(self) -> None:
        """End it and remove its files; once only. Whoever closes one asked
        by several threads holds its `lock`, so none is asking it then."""
        if self.retired:
            return
        self.retired = True
        if self._exit_status(0) is None:
            self._stop()
        self._errors.close()
        shutil.rmtree(self._folder, ignore_errors=True)


class StartedComponentsProcess(ComponentsProcess):
    """A components process started by itself (`python -m
    naavik.component_services --package PACKAGE`, in the repository)."""

    def __init__(self, repository: Path, package: str | None):
        super().__init__(package)
        self._process = subprocess.Popen(
            [sys.executable, "-m", "naavik.component_services", "--package", package or ""],
            cwd=repository, env=project_environment(repository), stdin=subprocess.PIPE, stdout=subprocess.PIPE,
            stderr=self._errors, start_new_session=True)    # Ctrl-C is for the caller; input ending ends it

    def _send(self, data: bytes) -> None:
        self._process.stdin.write(data)
        self._process.stdin.flush()

    def _output(self) -> int:
        return self._process.stdout.fileno()

    def _exit_status(self, wait: float) -> int | None:
        try:
            return self._process.wait(timeout=wait) if wait else self._process.poll()
        except subprocess.TimeoutExpired:
            return None

    def _stop(self) -> None:
        try:
            self._process.stdin.close()
            self._process.wait(timeout=STOP_GRACE)
        except (OSError, subprocess.TimeoutExpired):
            self._process.kill()
            self._process.wait()
        for stream in (self._process.stdin, self._process.stdout):
            try:
                stream.close()
            except OSError:
                pass


class ForkedComponentsProcess(ComponentsProcess):
    """A components process forked from the base process; it answers on a
    socket, and the base writes its exit status to a file once it ends."""

    def __init__(self, base: BaseProcess, package: str | None):
        super().__init__(package)
        #: The base it was forked from.
        self.base = base
        self._status = os.path.join(self._folder, "status")
        self._socket, theirs = socket.socketpair()
        try:
            self.pid = base.fork(self._status, theirs, self._errors.fileno())
        except BaseException:
            self._socket.close()
            self._errors.close()
            shutil.rmtree(self._folder, ignore_errors=True)
            raise
        finally:
            theirs.close()

    def _send(self, data: bytes) -> None:
        self._socket.sendall(data)

    def _output(self) -> int:
        return self._socket.fileno()

    def _exit_status(self, wait: float) -> int | None:
        deadline = time.monotonic() + wait
        while True:
            try:
                return int(Path(self._status).read_text())
            except FileNotFoundError:
                if time.monotonic() >= deadline:
                    return None
                time.sleep(0.02)

    def _stop(self) -> None:
        try:
            self._socket.shutdown(socket.SHUT_WR)
        except OSError:
            pass
        if self._exit_status(STOP_GRACE) is None:
            try:
                self.base.end(self.pid)
            except BaseUnavailable:
                pass                    # the base is gone; so is the socket's other end once it ends
            self._exit_status(STOP_GRACE)
        self._socket.close()


class ComponentServices:
    """The components processes answering questions about `repository`'s
    components, one per components package (see the module)."""

    def __init__(self, repository: str | os.PathLike):
        self.repository = Path(repository).resolve()
        self._lock = threading.Lock()
        self._processes: dict[str | None, ComponentsProcess] = {}
        self._base: BaseProcess | None = None
        self._forks = FORKS
        #: Libraries the base imported, in order; and those it never will.
        self._learned: list[str] = []
        self._not_learned: set[str] = set()

    def start(self) -> None:
        """Start the base process now (it imports naavik meanwhile), so the
        first question waits less."""
        with self._lock:
            self._running_base()

    def ask(self, request: Mapping, *, timeout: float) -> dict:
        """The answer to `request` (`questions.answer`'s shape) with the
        repository's code as it is now."""
        with self._lock:
            base = self._base
        if base is not None and imported.changed(base.files):
            self._replace_base(base)
        answers = [self._ask_part(package, part, timeout) for package, part in questions.parts(request)]
        return questions.joined(request, answers)

    def imported_files(self, request: Mapping) -> dict[str, list[int] | None]:
        """What the processes answering `request` imported from the
        repository (and the folders holding it), each with its stamp, as
        their last answers said: an answer to `request` is the same while
        none of it changed (`imported.changed`) and git's view is the same."""
        with self._lock:
            processes = [self._processes.get(package) for package, _ in questions.parts(request)]
            base = self._base
        found: dict[str, list[int] | None] = dict(base.files) if base is not None else {}
        for process in processes:
            if process is not None:
                found.update(process.files)
        return found

    def _ask_part(self, package: str | None, part: dict, timeout: float) -> dict:
        process = self._process(package)
        with process.lock:
            # Ended while this question waited for it (it failed answering another, or the code
            # changed): a new process is asked; this question did not fail.
            again = process.retired
            if not again:
                try:
                    given = process.ask(part, timeout)
                except ServiceFailed:
                    self._forget(process)
                    if not process.answered:
                        raise
                    again = True    # asked once more, of a new process: one that fails too has answered nothing
                except ServiceTimeout:
                    self._forget(process)
                    raise
                else:
                    if "error" in given:    # a failed import may have left part of the package registered
                        self._forget(process)
        if again:
            return self._ask_part(package, part, timeout)
        if isinstance(process, ForkedComponentsProcess) and process.libraries:
            self._learn_later(process.base, process.libraries)
        return given

    def _learn_later(self, base: BaseProcess, libraries: list[str]) -> None:
        with self._lock:
            new = [name for name in libraries if name not in self._learned and name not in self._not_learned]
            if not new or base is not self._base:
                return
            self._learned.extend(new)       # asked once; failures move to _not_learned
        threading.Thread(target=self._learn, args=(base, new), daemon=True,
                         name="naavik-learn-libraries").start()

    def _learn(self, base: BaseProcess, libraries: list[str]) -> None:
        try:
            reply = base.learn(libraries)
        except BaseUnavailable:
            with self._lock:
                current = self._base is base
            if current:                     # it hung or died importing them: never again
                reply = {"failed": libraries, "refused": libraries[0]}
            else:
                return                      # it was replaced meanwhile: the new one learns them
        with self._lock:
            unlearned = set(reply["failed"]) | ({reply["refused"]} if "refused" in reply else set())
            self._not_learned |= unlearned
            self._learned = [name for name in self._learned if name not in unlearned]
        if "refused" in reply:
            self._replace_base(base)

    def _replace_base(self, base: BaseProcess) -> None:
        """End `base` and the components processes forked from it (the next
        question forks from a new one)."""
        with self._lock:
            if self._base is base:
                self._base = None
            forked = [process for process in self._processes.values()
                      if isinstance(process, ForkedComponentsProcess) and process.base is base]
            for process in forked:
                del self._processes[process.package]
        for process in forked:
            with process.lock:
                process.close()
        base.close()

    def _process(self, package: str | None) -> ComponentsProcess:
        with self._lock:
            process = self._processes.get(package)
            if process is not None and process.running and not imported.changed(process.files):
                return process          # kept: what it imported is the same, and it runs
            replaced = process
            process = self._processes[package] = self._new_process(package)
        if replaced is not None:
            # Closed once no other question is asking it (as `_replace_base` does).
            with replaced.lock:
                replaced.close()
        return process

    def _new_process(self, package: str | None) -> ComponentsProcess:
        while (base := self._running_base()) is not None:
            try:
                return ForkedComponentsProcess(base, package)
            except BaseUnavailable as failure:
                self._base = None
                base.close()
                if base.forked:         # it had worked: a new one is started
                    continue
                print(f"naavik.component_services: {failure}; starting each components process "
                      "by itself from now on", file=sys.stderr, flush=True)
                self._forks = False
        return StartedComponentsProcess(self.repository, package)

    def _running_base(self) -> BaseProcess | None:
        if not self._forks:
            return None
        if self._base is not None and not self._base.running:
            self._base.close()
            self._base = None
        if self._base is None:
            self._base = BaseProcess(self.repository)
            if self._learned:
                threading.Thread(target=self._learn, args=(self._base, list(self._learned)), daemon=True,
                                 name="naavik-learn-libraries").start()
        return self._base

    def _forget(self, process: ComponentsProcess) -> None:
        """Drop and close `process`; the caller holds its `lock`."""
        with self._lock:
            if self._processes.get(process.package) is process:
                del self._processes[process.package]
        process.close()

    def close(self) -> None:
        """End every components process and the base process."""
        with self._lock:
            processes, self._processes = list(self._processes.values()), {}
            base, self._base = self._base, None
        for process in processes:
            with process.lock:
                process.close()
        if base is not None:
            base.close()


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
