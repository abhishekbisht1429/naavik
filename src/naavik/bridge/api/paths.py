"""Every path the API reads or writes is resolved (symlinks, `..`) and
must be inside one of its allowed roots (security rule 7)."""

from __future__ import annotations

import os
from collections.abc import Iterable
from pathlib import Path

from naavik.bridge.api.errors import ApiError
from naavik.launcher.errors import Location, Problem, ProblemKind


def confined(path: str | os.PathLike, roots: Iterable[Path], *, what: str = "path") -> Path:
    """`path` resolved, if it is inside one of `roots` (each resolved too);
    ApiError 403 naming it otherwise. A relative path is taken from the
    first root."""
    roots = [Path(root).resolve() for root in roots]
    if not roots:
        raise ApiError(403, "path_outside", f"no {what} may be read here")
    given = Path(path)
    resolved = (given if given.is_absolute() else roots[0] / given).resolve()
    if any(resolved == root or resolved.is_relative_to(root) for root in roots):
        return resolved
    raise ApiError(403, "path_outside", f"{what} {os.fspath(path)!r} is outside the folders the "
                   "bridge may use", [Problem(f"{resolved} is outside {', '.join(map(str, roots))}",
                                              ProblemKind.INVALID_VALUE, Location(file=os.fspath(path)))])


class ConfinedFiles:
    """A config reader (`config_files.ConfigReader`) of the files inside
    `roots` only: a session file, or a file it includes, outside them is
    not read (`ConfigFileError` naming it), so an include cannot make the
    bridge read elsewhere."""

    def __init__(self, roots: Iterable[Path]):
        from naavik.config_files import LocalFiles

        self._roots = [Path(root).resolve() for root in roots]
        self._files = LocalFiles()

    def inside(self, path: str | os.PathLike) -> bool:
        resolved = Path(path).resolve()
        return any(resolved == root or resolved.is_relative_to(root) for root in self._roots)

    def read(self, path: str) -> bytes | None:
        from naavik.config_files import ConfigFileError

        if not self.inside(path):
            raise ConfigFileError(f"{path} is outside the folders the bridge may read "
                                  f"({', '.join(map(str, self._roots))})")
        return self._files.read(path)

    def resolve(self, path: str, relative_to: str | None) -> str:
        return self._files.resolve(path, relative_to)
