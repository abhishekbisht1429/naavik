"""Whether files changed since they were looked at: a file's stamp
(`stamp`), and whether any of some stamped files is no longer as stamped
(`changed`). Used to keep what was read from files until one changes
(component processes, the config file graph)."""

from __future__ import annotations

import os
from collections.abc import Mapping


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
