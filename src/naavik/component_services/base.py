"""The base process's side (`python -m naavik.component_services --base
FD`): it imports naavik once, then serves requests on the Unix socket `FD`,
one JSON line each, until the socket ends:

- `{"fork": STATUS_PATH}` with two file descriptors (a socket for the
  questions, a file for standard error): forks a components process that
  answers the questions on that socket (`serve`); replies `{"pid": PID,
  "files": ...}`, `files` the stamps of what the base imported that a change
  to replaces it (`imported`: naavik's own files in a Git checkout, each
  learned library's).
  Its exit status is written to `STATUS_PATH` once it ends.
- `{"end": PID}`: ends that components process (if it is still one of its
  own); replies `{"ended": PID}`.
- `{"learn": [LIBRARY, ...]}`: imports each third-party library (learned
  from what components processes imported), so later ones start with it;
  replies `{"learned": [...], "failed": [...], "files": ...}`, and stops at a library
  whose import registered anything (a component, role, session type or event
  type) or left a thread running, adding `"refused": LIBRARY`: the base is
  then no longer clean, and is replaced.

A components process forked from it starts with naavik imported, so its
first question imports only the components package. It imports nothing of a
repository itself, so forked processes start the same as ones started by
themselves.
"""

from __future__ import annotations

import importlib
import json
import os
import selectors
import signal
import socket
import sys
import threading
import traceback

#: What the base imports before it forks: what every question imports.
PRELOADED = ("naavik.components", "naavik.components.catalog", "naavik.components.config_schema",
             "naavik.session", "naavik.util", "naavik.component_services.questions")

#: How often it reaps its ended components processes, at least (s).
REAP_INTERVAL = 0.1


def serve_forks(fd: int) -> None:
    from naavik.component_services.imported import imported_files, watched_folders

    for module in PRELOADED:
        importlib.import_module(module)
    files = imported_files(set(sys.modules), watched_folders())
    control = socket.socket(fileno=fd)
    children: dict[int, str] = {}      # pid -> where its exit status goes
    pending = b""
    with selectors.DefaultSelector() as selector:
        selector.register(control, selectors.EVENT_READ)
        while True:
            ready = selector.select(REAP_INTERVAL)
            _reap(children)
            if not ready:
                continue
            data, descriptors, _, _ = socket.recv_fds(control, 1 << 16, 2)
            if not data:
                break                   # the caller is gone (its forked processes' input ends too)
            pending += data
            while b"\n" in pending:
                line, _, pending = pending.partition(b"\n")
                request = json.loads(line)
                if "fork" in request:
                    questions, errors = descriptors
                    pid = _fork(control, questions, errors)
                    children[pid] = request["fork"]
                    reply = {"pid": pid, "files": files}
                elif "learn" in request:
                    reply = _learn(request["learn"], files)
                    reply["files"] = files
                else:
                    if request["end"] in children:
                        os.kill(request["end"], signal.SIGKILL)
                    reply = {"ended": request["end"]}
                control.sendall(json.dumps(reply).encode() + b"\n")


def _registered() -> tuple:
    """Everything registered in this process: components and roles (shared
    and per session type), session types, event types."""
    from naavik.components import registry
    event_types = importlib.import_module("naavik.events.event_types")   # the package's name is a function
    from naavik.session import registry as sessions

    def names(found: dict) -> tuple:
        return tuple(sorted((name, id(value)) for name, value in found.items()))

    return (names(registry._SHARED_COMPONENT_REGISTRY),
            tuple(sorted((kind, names(found)) for kind, found in registry._SESSION_COMPONENT_REGISTRIES.items())),
            names(registry._SHARED_ROLE_REGISTRY),
            tuple(sorted((kind, names(found)) for kind, found in registry._SESSION_ROLE_REGISTRIES.items())),
            names(sessions._SESSION_TYPE_REGISTRY), names(event_types._REGISTRY))


def _learn(libraries: list[str], files: dict) -> dict:
    """Import `libraries`; add the files telling that each learned one
    changed to `files`."""
    from naavik.component_services.imported import library_files

    learned, failed = [], []
    for library in libraries:
        if library in sys.modules:
            continue
        before = _registered()
        try:
            importlib.import_module(library)
        except Exception:                # noqa: BLE001 - not learned; a components process imports it itself
            failed.append(library)
        if _registered() != before or threading.active_count() > 1:
            return {"learned": learned, "failed": failed, "refused": library}
        if library not in failed:
            learned.append(library)
            files.update(library_files(library))
    return {"learned": learned, "failed": failed}


def _fork(control: socket.socket, questions: int, errors: int) -> int:
    sys.stdout.flush()
    sys.stderr.flush()
    pid = os.fork()
    if pid:
        os.close(questions)
        os.close(errors)
        return pid
    status = 1
    try:
        control.close()
        os.dup2(errors, 2)
        os.dup2(2, 1)                   # what the project prints: its standard error
        os.close(errors)
        from naavik.component_services.__main__ import serve

        asked = socket.socket(fileno=questions)
        serve(asked.makefile("r", encoding="utf-8"), asked.makefile("w", encoding="utf-8"))
        status = 0
    except BaseException:               # noqa: BLE001 - its last line is the reason the caller gives
        traceback.print_exc()
    finally:
        sys.stdout.flush()
        sys.stderr.flush()
        os._exit(status)


def _reap(children: dict[int, str]) -> None:
    while children:
        try:
            pid, status = os.waitpid(-1, os.WNOHANG)
        except ChildProcessError:
            return
        if pid == 0:
            return
        path = children.pop(pid, None)
        if path is not None:
            written = path + ".partial"
            try:
                with open(written, "w") as file:
                    file.write(str(os.waitstatus_to_exitcode(status)))
                os.replace(written, path)
            except OSError:             # the caller closed it and removed its folder: nobody asks
                pass
