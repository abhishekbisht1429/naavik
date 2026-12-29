"""What preflight found out about a launch, kept so that a later attempt need
not find it out again: preflight imports the project's components in the
launch's environment, which on a shared filesystem can take many minutes.

Kept facts only ever save work. They are used when the source checkout is
still the launch's commit, unchanged, and only to say that the host can run
it; whatever they do not settle is answered by a full preflight.
"""

from __future__ import annotations

import json
import subprocess
import threading
from concurrent.futures import Future
from typing import Callable

from naavik.launcher.errors import HpcError

#: In the launch's directory: the facts of its last full preflight that passed.
KEPT = "preflight.json"
#: The setup step's record, which has the facts when it built the environment.
SETUP_RECORD = "nodes/setup/record.json"

#: Seconds looking at the source checkout may take: a second or two, unless the
#: host's filesystem does not answer.
LOOK_SECONDS = 30

_AS_CHECKED = "as checked"
#: $1 the source checkout, $2 its commit, then paths: whether the checkout is
#: that commit with no tracked file changed or missing (else exit 4), and
#: whether each path exists.
_STILL = (
    'test "$(git -C "$1" rev-parse HEAD)" = "$2" || exit 4; '
    'changed=$(GIT_OPTIONAL_LOCKS=0 git -C "$1" status --porcelain --untracked-files=no) || exit 4; '
    'test -z "$changed" || exit 4; '
    f'echo "{_AS_CHECKED}"; shift 2; '
    'for path; do if test -e "$path"; then echo yes; else echo no; fi; done'
)


def keep(filesystem, plan: dict, facts: dict) -> None:
    """Keep the facts of a full preflight that passed. Only for an
    environment the launcher manages: another can change at any time. Not
    being able to write them fails nothing."""
    environment = plan["environment"]
    if not environment.get("managed"):
        return
    kept = {"environment_key": environment["key"], "sha": plan["sha"], "facts": facts}
    try:
        filesystem.write(f"{plan['batch_dir']}/{KEPT}",
                         (json.dumps(kept, indent=2, sort_keys=True) + "\n").encode())
    except (HpcError, OSError):
        pass


def kept(filesystem, plan: dict) -> dict | None:
    """The facts kept for the launch, of its environment and commit; None
    when there are none. The caller has checked that the environment is
    still ready (`check_marker`)."""
    environment = plan["environment"]
    if not environment.get("managed"):
        return None
    for relative in (KEPT, SETUP_RECORD):
        data = filesystem.read(f"{plan['batch_dir']}/{relative}")
        try:
            found = json.loads(data) if data is not None else None
        except ValueError:
            continue
        if (isinstance(found, dict) and isinstance(found.get("facts"), dict)
                and found.get("status") != "failed"
                and found.get("environment_key") == environment["key"]
                and found.get("sha") == plan["sha"]):
            return found["facts"]
    return None


def still_true(facts: dict, plan: dict, executor) -> dict | None:
    """`facts` with the launch's data paths looked up now; None when its
    source checkout is not as it was staged, or cannot be read in
    LOOK_SECONDS, so they may no longer hold."""
    paths = list(plan["preflight"].get("cluster_paths") or [])
    try:
        result = executor.run(["sh", "-c", _STILL, "sh", f"{plan['batch_dir']}/source", plan["sha"], *paths],
                              timeout=LOOK_SECONDS)
    except subprocess.TimeoutExpired:
        return None
    lines = result.stdout.splitlines()
    if result.status != 0 or lines[:1] != [_AS_CHECKED] or len(lines) != 1 + len(paths):
        return None
    return {**facts, "cluster_paths": {path: line == "yes" for path, line in zip(paths, lines[1:])}}


class SharedCalls:
    """Calls by key: one asked for while the same is running waits for it
    and gets its outcome (or its error), instead of running beside it."""

    def __init__(self) -> None:
        self._lock = threading.Lock()
        self._running: dict[object, Future] = {}

    def call(self, key, run: Callable):
        with self._lock:
            running = self._running.get(key)
            if running is None:
                mine = self._running[key] = Future()
        if running is not None:
            return running.result()
        try:
            outcome = run()
        except BaseException as error:
            self._forget(key)
            mine.set_exception(error)
            raise
        self._forget(key)
        mine.set_result(outcome)
        return outcome

    def _forget(self, key) -> None:
        with self._lock:
            del self._running[key]
