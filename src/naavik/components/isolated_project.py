"""Questions about a repository whose answers need its code, answered in a
separate process, so a project's code is never imported into the caller's
(the control room's bridge asks them):

- `read_catalog`: its component catalog (`naavik.components.catalog`);
- `plan_execution_graph`: the execution graph a session config would build
  (`naavik.session.plan_execution_graph`);
- `check_sessions`: what each of some sessions' checks says
  (`naavik.session.check_session_config`).

In a Git repository each is asked of the components process for the
components package it imports (`naavik.component_services`), kept running
while the repository's code is the same, so a question after the first is
answered without importing again. Outside one (no code state to tell a
change by) each runs this module as `python -m
naavik.components.isolated_project INPUT OUTPUT` in the repository, with the
caller's naavik first on its path: INPUT is the question (JSON), OUTPUT its
answer (`naavik.component_services.questions`); the answer goes to a file,
so what the project's imports print cannot corrupt it.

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

from naavik.components.catalog import ComponentEntry, EventTypeEntry, OptionalComponentEntry, RoleEntry
from naavik.session.config import TRAINING_SESSION_TYPE
from naavik.sorted_json import sorted_json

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


#: Session type -> the optional built-ins, as a process of its own read them.
_optional: dict[str, tuple[OptionalComponentEntry, ...]] = {}


def read_optional_catalog(repository: str | os.PathLike, *, session_type: str = TRAINING_SESSION_TYPE,
                          timeout: float = DEFAULT_TIMEOUT) -> tuple[OptionalComponentEntry, ...]:
    """The optional built-ins for `session_type`, each with whether its
    package imports in `repository`'s environment
    (`catalog.optional_component_catalog`), read in a process of its own
    (their packages stay out of this one and out of the components
    processes) and kept: they are naavik's own, changed only by installing
    it again. CatalogError when it cannot be read, CatalogTimeout when it
    took over `timeout` s."""
    with _lock:
        kept = _optional.get(session_type)
    if kept is not None:
        return kept
    written = _ask_in_process(Path(repository).resolve(), json.dumps({"question": "optional_catalog",
                                                                      "session_type": session_type}),
                              timeout, "the optional components", CatalogError, CatalogTimeout)
    if "error" in written:
        raise CatalogError(written["error"])
    found = tuple(OptionalComponentEntry.from_json(item) for item in written["answer"])
    with _lock:
        _optional[session_type] = found
    return found


def plan_execution_graph(repository: str | os.PathLike, config: Mapping, *,
                         session_type: str | None = None, keep_invalid_components: bool = False,
                         preview_imports: bool = False,
                         launch_checkpoints: Mapping[str, Mapping[str, str]] | None = None,
                         timeout: float = DEFAULT_TIMEOUT):
    """`naavik.session.plan_execution_graph(config, session_type,
    keep_invalid_components=...)` (`preview_imports`: with its `import_root`,
    the repository, and `launch_checkpoints`) with
    `repository`'s code, in a separate process (or kept, while the code is
    unchanged; not kept while an import's checkpoint could not be read, since
    it may be there the next time). PlanError when it refuses the config (its message: what
    building would raise, or why the config cannot be planned);
    ProjectCodeError when the code cannot be imported or the process fails,
    ProjectCodeTimeout when it took over `timeout` s."""
    from naavik.components.execution_graph import ExecutionGraph

    return _asked(repository, "execution_graph",
                  {"config": config, "session_type": session_type,
                   "keep_invalid_components": keep_invalid_components,
                   "preview_imports": preview_imports, "launch_checkpoints": launch_checkpoints},
                  timeout, "the execution graph", ProjectCodeError, ProjectCodeTimeout,
                  ExecutionGraph.from_json,
                  keeps=lambda graph: not any(preview.problem for preview in graph.import_previews))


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


@dataclass(frozen=True)
class Importable:
    """What an import may take from a checkpoint, read here; or why that is
    not known: `problem`, it cannot be read, `at_launch`, a launch gives or
    finds it (nothing wrong)."""

    #: `naavik.session.imports.ImportableComponent`s.
    components: tuple[Any, ...]
    problem: str | None = None
    at_launch: str | None = None


def read_importable_components(repository: str | os.PathLike, checkpoint: str, *,
                               launch_checkpoints: Mapping[str, Mapping[str, str]] | None = None,
                               session_type: str = TRAINING_SESSION_TYPE, components_package: str | None = None,
                               timeout: float = DEFAULT_TIMEOUT) -> Importable:
    """The components an import of `checkpoint`, written as an import writes it, may
    name (`launch_checkpoints`: as `naavik.session.plan_execution_graph`
    takes it), with `repository`'s code in a separate process. Never kept: a
    checkpoint is not the code's. ProjectCodeError when the process fails,
    ProjectCodeTimeout when it took over `timeout` s."""
    from naavik.session.imports import ImportableComponent

    def decoded(found: dict) -> Importable:
        return Importable(tuple(ImportableComponent(item["name"], tuple(item["brings"]), item["problem"])
                                for item in found["components"]), found["problem"], found["at_launch"])

    return _asked(repository, "importable_components",
                  {"checkpoint": checkpoint, "launch_checkpoints": launch_checkpoints, "session_type": session_type,
                   "components_package": components_package},
                  timeout, "the checkpoint's components", ProjectCodeError, ProjectCodeTimeout,
                  decoded, keeps=lambda answer: False)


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


#: (repository, question and arguments) -> (code state, what the processes answering it
#: imported with its stamps, answer) of the last ask.
_latest: dict[tuple, tuple[str, dict, Any]] = {}
_lock = threading.Lock()


def _asked(repository, question: str, arguments: dict, timeout: float, what: str,
           failed: type[ProjectCodeError], too_long: type[ProjectCodeTimeout],
           decoded: Callable[[Any], Any], keeps: Callable[[Any], bool] = lambda answer: True) -> Any:
    """The answer to `question`, `decoded` (kept while the code is
    unchanged: git's view of it, and every file and folder the processes
    answering it imported, so a module added where git ignores it counts;
    only an answer `keeps` accepts);
    raises `failed`, `too_long`, or PlanError for a refusal (neither kept)."""
    from naavik.component_services import services_for
    from naavik.file_stamps import changed
    from naavik.launcher.errors import PlanError, Problem

    repository = Path(repository).resolve()
    given = sorted_json({"question": question, **arguments})
    key = (repository, given)
    state = code_state(repository)
    with _lock:
        kept = _latest.get(key)
    if kept is not None and state is not None and kept[0] == state and not changed(kept[1]):
        return kept[2]
    if state is None:
        written = _ask_in_process(repository, given, timeout, what, failed, too_long)
    else:
        written = _ask_a_components_process(repository, given, timeout, what, failed, too_long)
    if "error" in written:
        raise failed(written["error"])
    if "refused" in written:
        raise PlanError([Problem(written["refused"])])
    answer = decoded(written["answer"])
    if state is not None and keeps(answer):
        imported = services_for(repository).imported_files(json.loads(given))
        with _lock:
            _latest[key] = (state, imported, answer)
    return answer


def code_state(repository: str | os.PathLike) -> str | None:
    """A hash that changes when the repository's code does: its HEAD, and
    the size and modification time of every file `git status` lists. None
    outside a Git repository (nothing is kept)."""
    repository = Path(repository)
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


def _ask_a_components_process(repository: Path, given: str, timeout: float, what: str,
                              failed: type[ProjectCodeError],
                              too_long: type[ProjectCodeTimeout]) -> dict:
    from naavik.component_services import ServiceFailed, ServiceTimeout, services_for

    try:
        return services_for(repository).ask(json.loads(given), timeout=timeout)
    except ServiceTimeout:
        raise too_long(_too_long(what, repository, timeout)) from None
    except ServiceFailed as failure:
        raise failed(f"{what}'s process failed: {failure.reason}") from None


def _too_long(what: str, repository: Path, timeout: float) -> str:
    return f"reading {what} of {repository} took over {timeout:g} s (importing its code)"


def _ask_in_process(repository: Path, given: str, timeout: float, what: str,
                    failed: type[ProjectCodeError], too_long: type[ProjectCodeTimeout]) -> dict:
    from naavik.component_services.processes import project_environment

    environment = project_environment(repository)
    with tempfile.TemporaryDirectory(prefix="naavik-project-") as folder:
        question, answer = Path(folder) / "input.json", Path(folder) / "output.json"
        question.write_text(given)
        try:
            result = subprocess.run([sys.executable, "-m", __name__, str(question), str(answer)],
                                    cwd=repository, env=environment, capture_output=True,
                                    text=True, timeout=timeout, check=False)
        except subprocess.TimeoutExpired:
            raise too_long(_too_long(what, repository, timeout)) from None
        if result.returncode != 0 or not answer.exists():
            output = (result.stderr.strip().splitlines() or [f"exit status {result.returncode}"])[-1]
            raise failed(f"{what}'s process failed: {output}")
        return json.loads(answer.read_text())


# -- in the separate process ---------------------------------------------------------------

def main(argv: list[str]) -> int:
    given, answer = argv
    from naavik.component_services import questions

    written = questions.answer(json.loads(Path(given).read_text()))
    Path(answer).write_text(json.dumps(written))
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
