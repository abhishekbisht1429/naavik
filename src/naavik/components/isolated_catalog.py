"""The component catalog of a repository's code, read in a separate
process, so a project's code is never imported into the caller's
(`read_catalog`; the control room's bridge uses it).

`read_catalog` runs this module as `python -m
naavik.components.isolated_catalog INPUT OUTPUT` in the repository, with
the caller's naavik first on its path. INPUT is JSON `{"session_type",
"components_package"}`; the process imports the package, reads the
catalog (`naavik.components.catalog`), and writes OUTPUT: `{"catalog":
{"components", "roles", "events"}}`, each entry as its `as_json` writes it,
or `{"error": message}` when the package cannot be imported. The answer
goes to a file, so what the project's imports print cannot corrupt it.

A catalog is kept until the repository's code changes (its HEAD, or any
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
from dataclasses import dataclass
from pathlib import Path

from naavik.components.catalog import ComponentEntry, EventTypeEntry, RoleEntry
from naavik.session.config import TRAINING_SESSION_TYPE

#: Seconds the catalog's process may take (importing a project's code).
DEFAULT_TIMEOUT = 60


class CatalogError(Exception):
    """The catalog of the repository's code could not be read: its package
    cannot be imported, or its process failed."""


class CatalogTimeout(CatalogError):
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
    repository = Path(repository).resolve()
    key = (repository, session_type, components_package)
    state = _code_state(repository)
    with _lock:
        kept = _latest.get(key)
    if kept is not None and state is not None and kept[0] == state:
        return kept[1]
    catalog = _read_in_process(repository, session_type, components_package, timeout)
    if state is not None:
        with _lock:
            _latest[key] = (state, catalog)
    return catalog


#: (repository, session type, package) -> (code state, catalog) of the last read.
_latest: dict[tuple, tuple[str, Catalog]] = {}
_lock = threading.Lock()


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


def _read_in_process(repository: Path, session_type: str, components_package: str | None,
                     timeout: float) -> Catalog:
    import naavik

    framework = os.path.dirname(os.path.dirname(naavik.__file__))
    # It reads the repository and writes nothing there (no `__pycache__`).
    environment = {**os.environ, "PYTHONDONTWRITEBYTECODE": "1", "PYTHONPATH": os.pathsep.join(
        filter(None, [framework, os.environ.get("PYTHONPATH")]))}
    with tempfile.TemporaryDirectory(prefix="naavik-catalog-") as folder:
        given, answer = Path(folder) / "input.json", Path(folder) / "output.json"
        given.write_text(json.dumps({"session_type": session_type,
                                     "components_package": components_package}))
        try:
            result = subprocess.run([sys.executable, "-m", __name__, str(given), str(answer)],
                                    cwd=repository, env=environment, capture_output=True,
                                    text=True, timeout=timeout, check=False)
        except subprocess.TimeoutExpired:
            raise CatalogTimeout(f"reading the catalog of {repository} took over {timeout:g} s "
                                 "(importing its code)") from None
        if result.returncode != 0 or not answer.exists():
            output = (result.stderr.strip().splitlines() or [f"exit status {result.returncode}"])[-1]
            raise CatalogError(f"the catalog's process failed: {output}")
        written = json.loads(answer.read_text())
    if "error" in written:
        raise CatalogError(written["error"])
    found = written["catalog"]
    return Catalog(session_type,
                   tuple(ComponentEntry.from_json(item) for item in found["components"]),
                   tuple(RoleEntry.from_json(item) for item in found["roles"]),
                   tuple(EventTypeEntry.from_json(item) for item in found["events"]))


def _answer(session_type: str, components_package: str | None) -> dict:
    """What the process writes: the catalog, or why it cannot be read."""
    from naavik.components.catalog import component_catalog, event_catalog, role_catalog

    if components_package:
        from naavik.util import import_all_modules

        try:
            import_all_modules(components_package)
        except ImportError as error:
            return {"error": f"cannot import the components package {components_package}: {error}"}
    return {"catalog": {
        "components": [entry.as_json() for entry in component_catalog(session_type)],
        "roles": [entry.as_json() for entry in role_catalog(session_type)],
        "events": [entry.as_json() for entry in event_catalog()],
    }}


def main(argv: list[str]) -> int:
    given, answer = argv
    request = json.loads(Path(given).read_text())
    written = _answer(request["session_type"], request["components_package"])
    Path(answer).write_text(json.dumps(written))
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
