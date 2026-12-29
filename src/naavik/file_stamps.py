"""Whether files changed since they were looked at: a file's stamp
(`stamp`), and whether any of some stamped files is no longer as stamped
(`changed`). Used to keep what was read from files until one changes
(component processes, the config file graph), and to parse a file again
only when it changed (`parsed`: the sessions discovery finds). A folder's
stamp (`tree_stamp`) changes when any file under it does (what was made
from a launch's runs is kept until then)."""

from __future__ import annotations

import hashlib
import os
import pickle
import threading
from collections import OrderedDict
from collections.abc import Callable, Mapping
from typing import Any

#: How many bytes of parsed files `parsed` keeps (the least recently asked are forgotten first).
KEPT_BYTES = 256 * 2 ** 20

_kept: OrderedDict[tuple[str, Callable], tuple[list[int], bytes]] = OrderedDict()
_kept_bytes = 0
_keeping = threading.Lock()


def stamp(path: str) -> list[int] | None:
    """What changes when `path` is written, replaced or removed (None: it
    does not exist)."""
    try:
        status = os.stat(path)
    except OSError:
        return None
    return [status.st_mtime_ns, status.st_size, status.st_ino]


def tree_stamp(root: str | os.PathLike, *, closed: tuple[str, ...] = ()) -> str | None:
    """What changes when a file or folder under `root` is written, added, replaced or removed (None: `root` is
    not a folder). A folder named one of `closed` is stamped by itself alone, not by what is in it: it changes
    when something is added to it or taken from it (a run's `checkpoints`: many files nothing reads)."""
    if not os.path.isdir(root):
        return None
    digest = hashlib.sha1()
    pending = [os.fspath(root)]
    while pending:
        folder = pending.pop()
        try:
            entries = sorted(os.scandir(folder), key=lambda entry: entry.name)
        except OSError:
            digest.update(f"{folder}\0unreadable\0".encode())
            continue
        for entry in entries:
            try:
                status = entry.stat(follow_symlinks=False)
            except OSError:
                continue
            digest.update(f"{entry.path}\0{status.st_mtime_ns}\0{status.st_size}\0{status.st_ino}\0".encode())
            if entry.is_dir(follow_symlinks=False) and entry.name not in closed:
                pending.append(entry.path)
    return digest.hexdigest()


def changed(files: Mapping[str, list[int] | None]) -> bool:
    """Whether any of `files` (path -> stamp) is no longer as stamped."""
    return any(stamp(path) != list(given) if given is not None else stamp(path) is not None
               for path, given in files.items())


def parsed(path: str, parse: Callable[[str], Any]) -> Any:
    """`parse` of the text of the file at `path`, parsed again only when the
    file changed (its stamp) since it was last parsed with `parse`; each call
    gives its own copy, so changing it changes nothing kept. Raises what
    reading the file (OSError, UnicodeDecodeError) or `parse` raises; nothing
    is kept then, nor when the file changed while it was read."""
    global _kept_bytes
    key = (os.path.abspath(path), parse)
    before = stamp(path)
    with _keeping:
        found = _kept.get(key)
        if found is not None and before is not None and found[0] == before:
            _kept.move_to_end(key)
            return pickle.loads(found[1])
    with open(path, encoding="utf-8") as handle:
        text = handle.read()
    value = parse(text)
    if before is not None and stamp(path) == before:
        kept = pickle.dumps(value, pickle.HIGHEST_PROTOCOL)
        with _keeping:
            if (old := _kept.pop(key, None)) is not None:
                _kept_bytes -= len(old[1])
            if len(kept) <= KEPT_BYTES:
                _kept[key] = (before, kept)
                _kept_bytes += len(kept)
            while _kept_bytes > KEPT_BYTES:
                _, (_, forgotten) = _kept.popitem(last=False)
                _kept_bytes -= len(forgotten)
    return value


__all__ = ["KEPT_BYTES", "changed", "parsed", "stamp", "tree_stamp"]
