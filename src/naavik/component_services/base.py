"""The base process's side (`python -m naavik.component_services --base
FD`): it imports naavik once, then serves requests on the Unix socket `FD`,
one JSON line each, until the socket ends:

- `{"fork": STATUS_PATH}` with two file descriptors (a socket for the
  questions, a file for standard error): forks a components process that
  answers the questions on that socket (`serve`); replies `{"pid": PID}`.
  Its exit status is written to `STATUS_PATH` once it ends.
- `{"end": PID}`: ends that components process (if it is still one of its
  own); replies `{"ended": PID}`.

A components process forked from it starts with naavik imported, so its
first question imports only the components package. It imports nothing of a
repository itself, so forked processes start the same as ones started by
themselves.
"""

from __future__ import annotations

import json
import os
import selectors
import signal
import socket
import sys
import traceback

#: What the base imports before it forks: what every question imports.
PRELOADED = ("naavik.components", "naavik.components.catalog", "naavik.components.config_schema",
             "naavik.session", "naavik.util", "naavik.component_services.questions")

#: How often it reaps its ended components processes, at least (s).
REAP_INTERVAL = 0.1


def serve_forks(fd: int) -> None:
    import importlib

    for module in PRELOADED:
        importlib.import_module(module)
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
                    reply = {"pid": pid}
                else:
                    if request["end"] in children:
                        os.kill(request["end"], signal.SIGKILL)
                    reply = {"ended": request["end"]}
                control.sendall(json.dumps(reply).encode() + b"\n")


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
