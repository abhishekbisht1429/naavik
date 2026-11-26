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
