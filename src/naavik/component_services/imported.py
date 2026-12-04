"""What a process imported, as `naavik.component_services` uses it:

- `imported_libraries`: the third-party packages among some modules, which
  the base process learns (imports for later components processes);
- `imported_files`: the files among some modules that are under a watched
  folder (the repository; naavik's own source when it is a Git checkout),
  with the folders holding them, each with its stamp (`stamp`): a process
  is replaced once one changed (`changed`), so a change to anything else
  (session YAML, logs, data) replaces no process.
"""

from __future__ import annotations

import os
import sys
from collections.abc import Iterable, Mapping


def imported_libraries(modules: Iterable[str]) -> list[str]:
    """The top-level third-party packages among `modules` (names in
    `sys.modules`), sorted: neither the standard library's nor naavik's, and
    with no file under the repository (the working directory)."""
    repository = os.path.realpath(os.getcwd()) + os.sep
    found = set()
    for name in {module.partition(".")[0] for module in modules}:
        if name in sys.stdlib_module_names or name in sys.builtin_module_names or name in (
                "naavik", "__main__"):
            continue
        locations = _locations(sys.modules.get(name))
        if locations and not any(location.startswith(repository) for location in locations):
            found.add(name)
    return sorted(found)


def watched_folders() -> list[str]:
    """The folders whose files a process is replaced for when one it
    imported changes: the repository (the working directory), and naavik's
    own source folder when it is in a Git checkout (an editable install
    being worked on; an installed naavik changes only by reinstalling)."""
    import naavik

    folders = [os.path.realpath(os.getcwd())]
    source = os.path.realpath(os.path.dirname(naavik.__file__))
    folder = source
    while os.path.dirname(folder) != folder:
        if os.path.exists(os.path.join(folder, ".git")):
            folders.append(source)
            break
        folder = os.path.dirname(folder)
    return folders


def imported_files(modules: Iterable[str], folders: Iterable[str]) -> dict[str, list[int] | None]:
    """The files of `modules` under one of `folders`, and every folder
    holding one below that folder (a module added to a package is imported
    by the next walk of it), each with its stamp. The watched folder itself
    is not one: a folder made there (logs, results, data) changes it."""
    roots = [folder.rstrip(os.sep) for folder in folders]
    found: dict[str, list[int] | None] = {}
    for name in modules:
        for location in _locations(sys.modules.get(name)):
            root = next((root for root in roots if location == root or location.startswith(root + os.sep)),
                        None)
            if root is None:
                continue
            path = location
            while path != root and path not in found:
                found[path] = stamp(path)
                path = os.path.dirname(path)
    return found


def library_files(name: str) -> dict[str, list[int] | None]:
    """What tells that the installed library `name` changed (reinstalled,
    upgraded): its top-level file and folder, each with its stamp."""
    return {location: stamp(location) for location in _locations(sys.modules.get(name))}


def stamp(path: str) -> list[int] | None:
    """What changes when `path` is written, replaced or removed (None: it
    does not exist)."""
    try:
        status = os.stat(path)
    except OSError:
        return None
    return [status.st_mtime_ns, status.st_size, status.st_ino]


def changed(files: Mapping[str, list[int] | None]) -> bool:
    """Whether any of `files` (path -> stamp) is no longer as stamped."""
    return any(stamp(path) != list(given) if given is not None else stamp(path) is not None
               for path, given in files.items())


def _locations(module) -> list[str]:
    """The real paths of `module`'s file and package folders."""
    locations = [getattr(module, "__file__", None)]
    folders = getattr(module, "__path__", None)
    if isinstance(folders, (list, tuple)) or type(folders).__name__ == "_NamespacePath":
        locations += list(folders)      # some modules put other objects there (torch._classes)
    return [os.path.realpath(location) for location in locations if isinstance(location, str) and location]
