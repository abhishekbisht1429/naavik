"""Changing a YAML file the way a person would: only what changes is
rewritten; the comments, order, quoting and text of everything else are
kept (ruamel's round trip). Session files and mission files are written
with it; both are read back as session files are (`read_yaml`), so a
string that would read as something else is quoted.

A file is never overwritten blindly: an existing one is replaced only when
the caller gives the hash of the content it read (`check_target_file`)."""

from __future__ import annotations

import hashlib
import io
import os
import shutil
from collections.abc import Callable, Mapping, Sequence
from typing import Any

import yaml

from naavik.config_files.loading import read_yaml
from naavik.config_files.values import equal_by_type
from naavik.launcher.errors import Location, PlanError, Problem, ProblemKind

#: A place in a document: mapping keys and list indices.
Path = tuple[Any, ...]


def round_trip(text: str):
    """(the writer, the document) of a YAML text, its indentation guessed so
    that a rewrite keeps it; an empty text is an empty mapping."""
    from ruamel.yaml import YAML
    from ruamel.yaml.comments import CommentedMap
    from ruamel.yaml.util import load_yaml_guess_indent

    _, indent, sequence_offset = load_yaml_guess_indent(text) if text.strip() else (None, 2, 0)
    writer = YAML()
    writer.preserve_quotes = True
    writer.width = 4096
    writer.indent(mapping=max(indent - sequence_offset, 2) if sequence_offset else indent,
                  sequence=indent, offset=sequence_offset)
    document = writer.load(text) if text.strip() else None
    return writer, CommentedMap() if document is None else document


def dumped(writer, document) -> bytes:
    written = io.StringIO()
    writer.dump(document, written)
    return written.getvalue().encode("utf-8")


def check_target_file(path: str, expected_sha256: str | None) -> None:
    """Refuse (`PlanError`, a conflict) to write `path` unless it does not
    exist and none was expected, or it exists with content `expected_sha256`."""
    if not os.path.exists(path):
        if expected_sha256 is not None:
            raise PlanError([Problem(f"{path} no longer exists; it was expected with content "
                                     f"{expected_sha256[:12]}", ProblemKind.CONFLICT, Location(file=path))])
        return
    if expected_sha256 is None:
        raise PlanError([Problem(f"{path} already exists; saving never overwrites a file it "
                                 "was not given the content hash of", ProblemKind.CONFLICT,
                                 Location(file=path))])
    with open(path, "rb") as handle:
        current = hashlib.sha256(handle.read()).hexdigest()
    if current != expected_sha256:
        raise PlanError([Problem(f"{path} has changed since it was read; read it again",
                                 ProblemKind.CONFLICT, Location(file=path))])


def replace_file(path: str, data: bytes, expected_sha256: str | None) -> str:
    """Write `data` at `path` atomically, checked again just before (nothing
    changed it meanwhile); its sha256."""
    temporary = f"{path}.{os.getpid()}.tmp"
    with open(temporary, "wb") as handle:
        handle.write(data)
    if os.path.exists(path):
        shutil.copymode(path, temporary)      # a private file stays private
    try:
        check_target_file(path, expected_sha256)
    except PlanError:
        os.unlink(temporary)
        raise
    os.replace(temporary, path)
    return hashlib.sha256(data).hexdigest()


def make_folders(folder: str) -> list[str]:
    """Make `folder` and its missing parents; the folders made, innermost
    first (remove them in that order to undo)."""
    missing = []
    while folder and not os.path.exists(folder):
        missing.append(folder)
        folder = os.path.dirname(folder)
    for each in reversed(missing):
        os.mkdir(each)
    return missing


def remove_empty_folders(folders: Sequence[str]) -> None:
    """Remove each folder of `folders` (innermost first) that is empty."""
    for folder in folders:
        if os.path.isdir(folder) and not os.listdir(folder):
            os.rmdir(folder)


def replace_files(writes: Mapping[str, tuple[bytes | None, str | None]]) -> dict[str, str]:
    """Write every file of `writes` (path -> its new text and the content
    hash it is expected to have now, `check_target_file`), or none: each is
    checked, written to a temporary file beside it and checked again, and
    only when all are does each temporary replace its file. A text of None
    removes the file (it must be there, as expected), after the others are
    written. Anything that fails first writes nothing. The new contents'
    sha256 by path (a removed file has none)."""
    for path, (_, expected) in writes.items():
        check_target_file(path, expected)
    temporaries: dict[str, str] = {}
    try:
        for path, (data, _) in writes.items():
            if data is None:
                continue
            temporaries[path] = f"{path}.{os.getpid()}.tmp"
            with open(temporaries[path], "wb") as handle:
                handle.write(data)
        for path, (_, expected) in writes.items():
            check_target_file(path, expected)
    except BaseException:
        for temporary in temporaries.values():
            if os.path.exists(temporary):
                os.unlink(temporary)
        raise
    for path, temporary in temporaries.items():
        os.replace(temporary, path)
    for path, (data, _) in writes.items():
        if data is None and os.path.exists(path):
            os.remove(path)
    return {path: hashlib.sha256(data).hexdigest() for path, (data, _) in writes.items() if data is not None}


def written(value: Any) -> Any:
    """`value` for ruamel to write so `read_yaml` reads it back the
    same: a string it would read as something else is quoted."""
    from ruamel.yaml.scalarstring import SingleQuotedScalarString

    if isinstance(value, Mapping):
        return {key: written(item) for key, item in value.items()}
    if isinstance(value, list):
        return [written(item) for item in value]
    if isinstance(value, str):
        try:
            reads = read_yaml(value)
        except yaml.YAMLError:
            reads = None
        if reads != value or not value or value != value.strip():
            return SingleQuotedScalarString(value)
    return value


def _holds(node, key) -> bool:
    return (isinstance(node, Mapping) and key in node) or (
        isinstance(node, list) and isinstance(key, int) and key < len(node))


def set_in(document, path: Path, new_root: Any) -> None:
    """Set at `path` in `document` the value `new_root` has there. A mapping
    the document lacks is added empty; a list it does not hold as it is
    (absent, or another length) is written whole."""
    from ruamel.yaml.comments import CommentedMap

    node, value = document, new_root
    for depth, key in enumerate(path):
        value = value[key]
        if depth == len(path) - 1:
            node[key] = written(value)
            return
        held = _holds(node, key)
        child = node[key] if held else None
        if isinstance(child, Mapping) or (isinstance(child, list) and len(child) == len(value)):
            node = child
        elif isinstance(value, Mapping) and not held:
            node[key] = CommentedMap()
            node = node[key]
        else:
            node[key] = written(value)
            return


def remove_in(document, path: Path) -> None:
    """Remove what is at `path` in `document`; LookupError when the document
    does not hold it."""
    container = document
    for depth, key in enumerate(path):
        if not _holds(container, key):
            raise LookupError(path)
        if depth == len(path) - 1:
            del container[key]
            return
        container = container[key]


def _plain(node: Any) -> Any:
    if isinstance(node, Mapping):
        return {key: _plain(item) for key, item in node.items()}
    if isinstance(node, list):
        return [_plain(item) for item in node]
    return node


def _node_at(document, path: Path):
    node = document
    for key in path:
        node = node[key]
    return node


def _write_differences(document, old: Any, new: Any, path: Path) -> None:
    """Make `document` (holding `old` at `path`) hold `new` there, touching
    only what differs."""
    if isinstance(old, Mapping) and isinstance(new, Mapping):
        node = _node_at(document, path)
        for key in [key for key in old if key not in new]:
            del node[key]
        for key, value in new.items():
            if key not in old:
                node[key] = written(value)
            elif old[key] != value:
                _write_differences(document, old[key], value, (*path, key))
        return
    if isinstance(old, list) and isinstance(new, list) and len(old) == len(new):
        for index, (before, after) in enumerate(zip(old, new)):
            if before != after:
                _write_differences(document, before, after, (*path, index))
        return
    _node_at(document, path[:-1])[path[-1]] = written(new)


def _of_another_type(old: Any, new: Any, path: Path = ()) -> list[Path]:
    """Where `new`, equal to `old`, has a value of another type (`1.0` for `1`)."""
    if isinstance(old, Mapping):
        return [found for key in old for found in _of_another_type(old[key], new[key], (*path, key))]
    if isinstance(old, list):
        return [found for index, item in enumerate(old) for found in _of_another_type(item, new[index], (*path, index))]
    return [] if equal_by_type(old, new) else [path]


def mapping_text(new: Mapping) -> bytes:
    """`new` as the YAML `write_mapping` writes for a new file."""
    writer, document = round_trip("")
    document.update(written(dict(new)))
    return dumped(writer, document)


def write_mapping(path: str | os.PathLike, new: Mapping, *, expected_sha256: str | None,
                  check: Callable[[bytes], None] | None = None,
                  numbers_as: Callable[[Mapping], Mapping] | None = None) -> str:
    """Write the mapping `new` as the YAML file at `path`: a new file, or the
    existing one (whose content's hash is `expected_sha256`) changed only
    where it differs from `new`, its comments and the text of the rest kept.
    `check` sees the bytes to write first (raising refuses them).
    `numbers_as`: what the file would read as -> the same mapping with each
    number of the kind it is to have (`1.0`, `1`): a number that did not
    change keeps the kind the file has, whichever kind `new` has. Returns
    the written content's sha256; refused (`PlanError`, a conflict) as
    `check_target_file` says."""
    target = os.path.realpath(os.fspath(path))
    check_target_file(target, expected_sha256)
    text = open(target, encoding="utf-8").read() if os.path.exists(target) else ""
    writer, document = round_trip(text)
    if not isinstance(document, Mapping):
        raise PlanError([Problem(f"{target} does not hold a mapping; it cannot be written as one",
                                 ProblemKind.INVALID_VALUE, Location(file=target))])
    _write_differences(document, _plain(document), dict(new), ())
    data = dumped(writer, document)
    if numbers_as is not None:
        reads = read_yaml(data)
        kinds = numbers_as(reads)
        if places := _of_another_type(reads, kinds) if kinds == reads else ():
            for place in places:
                set_in(document, place, kinds)
            data = dumped(writer, document)
    if read_yaml(data) != _plain(dict(new)):
        raise PlanError([Problem(f"{target}: the file to write would not read back as given; "
                                 "nothing was written", ProblemKind.OTHER, Location(file=target))])
    if check is not None:
        check(data)
    return replace_file(target, data, expected_sha256)
