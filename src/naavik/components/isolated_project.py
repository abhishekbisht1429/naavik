"""Questions about a repository whose answers need its code, answered in a
separate process, so a project's code is never imported into the caller's
(the control room's bridge asks them):

- `read_catalog`: its component catalog (`naavik.components.catalog`);
- `plan_execution_graph`: the execution graph a session config would build
  (`naavik.session.plan_execution_graph`);
- `check_sessions`: what each of some sessions' checks says
  (`naavik.session.check_session_config`).

Each runs this module as `python -m naavik.components.isolated_project
INPUT OUTPUT` in the repository, with the caller's naavik first on its
path. INPUT is JSON `{"question", ...its arguments}`; the process answers in
OUTPUT (JSON): the answer, `{"error": message}` when the project's code
cannot be imported, or `{"refused": message}` when the question's own
function refuses its arguments. The answer goes to a file, so what the
project's imports print cannot corrupt it.

An answer is kept until the repository's code changes (its HEAD, or any
file `git status` lists), so asking again is cheap.
"""

from __future__ import annotations

import hashlib
import json
import os
import subprocess
import sys
import tempfile
import threading
from collections.abc import Callable, Mapping
from dataclasses import dataclass
from pathlib import Path
from typing import Any

from naavik.components.catalog import ComponentEntry, EventTypeEntry, RoleEntry
from naavik.session.config import TRAINING_SESSION_TYPE

#: Seconds a question's process may take (importing a project's code).
DEFAULT_TIMEOUT = 60


class ProjectCodeError(Exception):
    """A question about the repository's code could not be answered: its
    code cannot be imported, or the process failed."""


class ProjectCodeTimeout(ProjectCodeError):
    """Answering took longer than it was allowed."""


class CatalogError(ProjectCodeError):
    """The catalog of the repository's code could not be read: its package
    cannot be imported, or its process failed."""


class CatalogTimeout(CatalogError, ProjectCodeTimeout):
    """Reading the catalog took longer than it was allowed."""


@dataclass(frozen=True)
class Catalog:
    """Every component, role and event type of one session type."""

    session_type: str
    components: tuple[ComponentEntry, ...]
    roles: tuple[RoleEntry, ...]
    events: tuple[EventTypeEntry, ...]

    def component(self, name: str) -> ComponentEntry:
        """The entry of component `name`; NotFound when none is registered."""
        from naavik.launcher.errors import NotFound

        for entry in self.components:
            if entry.name == name:
                return entry
        raise NotFound(f"no component {name!r} is registered for {self.session_type} sessions")


def read_catalog(repository: str | os.PathLike, *, session_type: str = TRAINING_SESSION_TYPE,
                 components_package: str | None = None,
                 timeout: float = DEFAULT_TIMEOUT) -> Catalog:
    """The catalog of `repository`'s code for `session_type`, with
    `components_package` imported first, read in a separate process (or
    kept from the last read, while the code is unchanged). CatalogError
    when it cannot be read, CatalogTimeout when it took over `timeout` s."""
    def decoded(found: dict) -> Catalog:
        return Catalog(session_type,
                       tuple(ComponentEntry.from_json(item) for item in found["components"]),
                       tuple(RoleEntry.from_json(item) for item in found["roles"]),
                       tuple(EventTypeEntry.from_json(item) for item in found["events"]))

    return _asked(repository, "catalog", {"session_type": session_type,
                                          "components_package": components_package},
                  timeout, "the catalog", CatalogError, CatalogTimeout, decoded)


def plan_execution_graph(repository: str | os.PathLike, config: Mapping, *,
                         session_type: str | None = None, keep_invalid_components: bool = False,
                         timeout: float = DEFAULT_TIMEOUT):
    """`naavik.session.plan_execution_graph(config, session_type,
    keep_invalid_components=...)` with
    `repository`'s code, in a separate process (or kept, while the code is
    unchanged). PlanError when it refuses the config (its message: what
    building would raise, or why the config cannot be planned);
    ProjectCodeError when the code cannot be imported or the process fails,
    ProjectCodeTimeout when it took over `timeout` s."""
    from naavik.components.execution_graph import ExecutionGraph

    return _asked(repository, "execution_graph",
                  {"config": config, "session_type": session_type,
                   "keep_invalid_components": keep_invalid_components},
                  timeout, "the execution graph", ProjectCodeError, ProjectCodeTimeout,
                  ExecutionGraph.from_json)


def check_sessions(repository: str | os.PathLike, sessions: Mapping[str, Mapping], *,
                   timeout: float = DEFAULT_TIMEOUT) -> dict[str, tuple[str, ...]]:
    """What `naavik.session.check_session_config` says of each of
    `sessions` (name -> config) with `repository`'s code: name -> its
    problems, in a separate process (or kept, while the code is unchanged).
    ProjectCodeError when the process fails, ProjectCodeTimeout when it took
    over `timeout` s."""
    return _asked(repository, "check_sessions", {"sessions": dict(sessions)},
                  timeout, "the sessions' check", ProjectCodeError, ProjectCodeTimeout,
                  lambda found: {name: tuple(problems) for name, problems in found.items()})


def check_component(repository: str | os.PathLike, component: str, values: Mapping, *,
                    session_type: str = TRAINING_SESSION_TYPE, components_package: str | None = None,
                    timeout: float = DEFAULT_TIMEOUT) -> tuple[str, ...]:
    """What the registered `component` (`components_package` imported
    first) says of its configuration `values` with `repository`'s code, in
    a separate process: its problems (empty: it accepts them; a component
    not registered for `session_type` is one). ProjectCodeError when the
    process fails, ProjectCodeTimeout when it took over `timeout` s."""
    return _asked(repository, "check_component",
                  {"component": component, "values": dict(values), "session_type": session_type,
                   "components_package": components_package},
                  timeout, "the component's check", ProjectCodeError, ProjectCodeTimeout, tuple)


#: (repository, question and arguments) -> (code state, answer) of the last ask.
_latest: dict[tuple, tuple[str, Any]] = {}
_lock = threading.Lock()


def _asked(repository, question: str, arguments: dict, timeout: float, what: str,
           failed: type[ProjectCodeError], too_long: type[ProjectCodeTimeout],
           decoded: Callable[[Any], Any]) -> Any:
    """The answer to `question`, `decoded` (kept while the code is
    unchanged); raises `failed`, `too_long`, or PlanError for a refusal
    (neither kept)."""
    from naavik.launcher.errors import PlanError, Problem

    repository = Path(repository).resolve()
    given = json.dumps({"question": question, **arguments}, sort_keys=True)
    key = (repository, given)
    state = _code_state(repository)
    with _lock:
        kept = _latest.get(key)
    if kept is not None and state is not None and kept[0] == state:
        return kept[1]
    written = _ask_in_process(repository, given, timeout, what, failed, too_long)
    if "error" in written:
        raise failed(written["error"])
    if "refused" in written:
        raise PlanError([Problem(written["refused"])])
    answer = decoded(written["answer"])
    if state is not None:
        with _lock:
            _latest[key] = (state, answer)
    return answer


def _code_state(repository: Path) -> str | None:
    """A hash that changes when the repository's code does: its HEAD, and
    the size and modification time of every file `git status` lists. None
    outside a Git repository (nothing is kept)."""
    def git(*args: str) -> subprocess.CompletedProcess:
        return subprocess.run(["git", *args], cwd=repository, capture_output=True, check=False)

    head = git("rev-parse", "HEAD")
    listing = git("status", "--porcelain=v1", "-z", "--untracked-files=all")
    if listing.returncode != 0:
        return None
    digest = hashlib.sha256(head.stdout + b"\0" + listing.stdout)
    for entry in filter(None, listing.stdout.split(b"\0")):
        try:
            stat = os.stat(repository / os.fsdecode(entry[3:]))
        except OSError:              # deleted, or the source of a rename
            continue
        digest.update(f"{stat.st_size}:{stat.st_mtime_ns}".encode())
    return digest.hexdigest()


def _ask_in_process(repository: Path, given: str, timeout: float, what: str,
                    failed: type[ProjectCodeError], too_long: type[ProjectCodeTimeout]) -> dict:
    import naavik

    framework = os.path.dirname(os.path.dirname(naavik.__file__))
    # It reads the repository and writes nothing there (no `__pycache__`).
    environment = {**os.environ, "PYTHONDONTWRITEBYTECODE": "1", "PYTHONPATH": os.pathsep.join(
        filter(None, [framework, os.environ.get("PYTHONPATH")]))}
    with tempfile.TemporaryDirectory(prefix="naavik-project-") as folder:
        question, answer = Path(folder) / "input.json", Path(folder) / "output.json"
        question.write_text(given)
        try:
            result = subprocess.run([sys.executable, "-m", __name__, str(question), str(answer)],
                                    cwd=repository, env=environment, capture_output=True,
                                    text=True, timeout=timeout, check=False)
        except subprocess.TimeoutExpired:
            raise too_long(f"reading {what} of {repository} took over {timeout:g} s "
                           "(importing its code)") from None
        if result.returncode != 0 or not answer.exists():
            output = (result.stderr.strip().splitlines() or [f"exit status {result.returncode}"])[-1]
            raise failed(f"{what}'s process failed: {output}")
        return json.loads(answer.read_text())


# -- in the separate process ---------------------------------------------------------------


def _catalog(session_type: str, components_package: str | None) -> dict:
    from naavik.components.catalog import component_catalog, event_catalog, role_catalog

    if components_package:
        from naavik.util import import_all_modules

        try:
            import_all_modules(components_package)
        except ImportError as error:
            return {"error": f"cannot import the components package {components_package}: {error}"}
    return {"answer": {
        "components": [entry.as_json() for entry in component_catalog(session_type)],
        "roles": [entry.as_json() for entry in role_catalog(session_type)],
        "events": [entry.as_json() for entry in event_catalog()],
    }}


def _execution_graph(config: Mapping, session_type: str | None,
                     keep_invalid_components: bool = False) -> dict:
    from naavik.session import plan_execution_graph as plan
    from naavik.session.components import ImportsNotPlanned

    try:
        graph = plan(config, session_type, keep_invalid_components=keep_invalid_components)
    except ImportError as error:
        return {"error": f"cannot import the session's components package: {error}"}
    except ImportsNotPlanned as reason:
        return {"refused": f"not planned: {reason}"}
    except Exception as error:      # what building would raise
        return {"refused": str(error)}
    return {"answer": graph.as_json()}


def _check_sessions(sessions: Mapping[str, Mapping]) -> dict:
    from naavik.session import check_session_config

    return {"answer": {name: list(check_session_config(config).problems)
                       for name, config in sessions.items()}}


def _check_component(component: str, values: Mapping, session_type: str,
                     components_package: str | None) -> dict:
    from naavik.components.config_schema import parse_component_config
    from naavik.components.registry import component_registry

    if components_package:
        from naavik.util import import_all_modules

        try:
            import_all_modules(components_package)
        except ImportError as error:
            return {"error": f"cannot import the components package {components_package}: {error}"}
    registry = component_registry(session_type)
    if component not in registry:
        return {"answer": [f"no component {component!r} is registered for {session_type} sessions"]}
    try:
        parse_component_config(registry[component], values)
    except (TypeError, ValueError) as error:
        return {"answer": [str(error)]}
    return {"answer": []}


def _answer(request: Mapping) -> dict:
    """What the process writes for `request`."""
    arguments = {key: value for key, value in request.items() if key != "question"}
    return {"catalog": _catalog, "execution_graph": _execution_graph,
            "check_sessions": _check_sessions, "check_component": _check_component,
            }[request["question"]](**arguments)


def main(argv: list[str]) -> int:
    given, answer = argv
    written = _answer(json.loads(Path(given).read_text()))
    Path(answer).write_text(json.dumps(written))
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
