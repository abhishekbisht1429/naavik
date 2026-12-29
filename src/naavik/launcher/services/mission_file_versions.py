"""A launch's mission file version: the content of the file it was launched
from (`BatchView.launched_file`, a mission file or a session file launched
as one) at the commit it ran (its receipt's `sha`; a working-tree launch's
snapshot commit), named by the ID Git gives that content. The same content
is the same version whichever commit holds it, so launches of a mission
group by the file they ran, and an edit since shows as another version.

A launch records its version in its receipt (`MISSION_FILE_VERSION`). One
launched before that is looked up in its repository (the receipt's
`repository`) at its commit; when the repository or the commit is gone,
its version is unknown (None) and that is said, never guessed. The file as
launched, and the difference between two versions (or a version and the
file as it is now), are read the same way.
"""

from __future__ import annotations

import difflib
import functools
from dataclasses import dataclass
from pathlib import Path
from typing import Mapping

from naavik.launcher.errors import HpcError

#: The receipt key a launch records its mission file version under.
MISSION_FILE_VERSION = "mission_file_version"

#: The receipt key a launch of a session file by itself records the text of
#: the mission file it generated under (its `mission.yaml`, with the launch's
#: own choices: GPUs, time limit, overrides).
GENERATED_MISSION_FILE = "generated_mission_file"


@dataclass(frozen=True)
class MissionFileContent:
    """A mission file (or a session file launched as one) as a launch ran
    it, or (`launch` None) as it is now in the working tree."""

    #: The launch that ran it; None: the file as it is now.
    launch: str | None
    #: The file, from the repository's root; None: the receipt records none.
    path: str | None
    #: The commit the launch ran; None for the file as it is now, or when
    #: the receipt records none.
    commit: str | None
    #: Its version (`MISSION_FILE_VERSION`); None: not known (see `problem`).
    version: str | None
    #: Its text; None: it cannot be read (see `problem`).
    text: str | None
    #: Why `version` or `text` is not known; None when both are.
    problem: str | None = None
    #: The session file its mission file was generated from (`path` names
    #: it, and `text`/`version` are its); None: a regular mission file.
    generated_from: str | None = None
    #: The text of the mission file the launch generated
    #: (`GENERATED_MISSION_FILE`); None for a regular mission file, the file
    #: as it is now, or a launch made before receipts kept it.
    generated_mission_file: str | None = None


@dataclass(frozen=True)
class FileDifference:
    """Two contents of a mission file, and how they differ."""

    left: MissionFileContent
    right: MissionFileContent
    #: Whether both versions are known and the same.
    same: bool
    #: The unified difference of their texts (left to right); empty when
    #: they are the same or either text is not known.
    difference: str


def recorded_version(repository, commit: str, path: str) -> str | None:
    """The version a launch of `path` at `commit` records (`RepositoryReader`
    `repository`); None when the commit has no such file."""
    return repository.object_id(commit, path)


class _NotFound(Exception):
    """Why a version cannot be looked up; raised, so it is not remembered
    (a commit fetched later, or a repository back again, is found then)."""


@functools.lru_cache(maxsize=4096)
def _object_id(repository_root: str, commit: str, path: str) -> str:
    """The version of `path` at `commit` in the repository at
    `repository_root`; a commit never changes, so it is remembered."""
    try:
        repository = _repository(repository_root)
    except (HpcError, OSError) as error:       # OSError: its folder is gone
        raise _NotFound(f"its repository cannot be read ({error})") from None
    found = repository.object_id(commit, path)
    if found is None:
        raise _NotFound(f"{path} is not in commit {commit[:12]} of {repository_root} (is the commit gone?)")
    return found


def _looked_up(repository_root: str, commit: str, path: str) -> tuple[str | None, str | None]:
    try:
        return _object_id(repository_root, commit, path), None
    except _NotFound as problem:
        return None, str(problem)


@functools.lru_cache(maxsize=64)
def _repository(root: str):
    from naavik.launcher.ports.repository import GitRepository

    return GitRepository(Path(root))


def _facts(receipt: Mapping) -> tuple[str | None, str | None, str | None]:
    """(path, commit, repository root) of a launch, as its receipt has them."""
    from naavik.config_files.campaigns import launched_file

    commit, root = receipt.get("sha"), receipt.get("repository")
    return (launched_file(receipt), commit if isinstance(commit, str) and commit else None,
            root if isinstance(root, str) and root else None)


def _missing(path: str | None, commit: str | None, root: str | None) -> str | None:
    if path is None:
        return "its receipt does not record the file it was launched from"
    if commit is None:
        return "its receipt does not record its commit"
    if root is None:
        return "its receipt does not record its repository"
    return None


def version_with_problem(receipt: Mapping) -> tuple[str | None, str | None]:
    """A launch's version and, when it is not known, why."""
    recorded = receipt.get(MISSION_FILE_VERSION)
    if isinstance(recorded, str) and recorded:
        return recorded, None
    path, commit, root = _facts(receipt)
    if problem := _missing(path, commit, root):
        return None, problem
    return _looked_up(root, commit, path)


def version_of(receipt: Mapping) -> str | None:
    """A launch's mission file version (`MISSION_FILE_VERSION`); None when
    it cannot be known."""
    return version_with_problem(receipt)[0]


def launched_file(receipt: Mapping) -> MissionFileContent:
    """The file a launch was made from, its version and its text as launched;
    for a session file launched by itself, also the mission file it
    generated, as its receipt keeps it."""
    from naavik.config_files.campaigns import generated_from

    launch = str(receipt.get("batch_id"))
    path, commit, root = _facts(receipt)
    version, problem = version_with_problem(receipt)
    problem = problem or _missing(path, commit, root)
    text = None
    if problem is None:
        try:
            data = _repository(root).read(commit, path)
        except (HpcError, OSError) as error:
            data, problem = None, f"its repository cannot be read ({error})"
        if data is None and problem is None:
            problem = f"{path} cannot be read at commit {commit[:12]} (is the commit gone?)"
        text = None if data is None else data.decode(errors="replace")
    generated = receipt.get(GENERATED_MISSION_FILE)
    return MissionFileContent(launch=launch, path=path, commit=commit, version=version, text=text, problem=problem,
                              generated_from=generated_from(receipt),
                              generated_mission_file=generated if isinstance(generated, str) else None)


def current_file(repository, path: str) -> MissionFileContent:
    """`path` as it is now in the working tree of `repository`, with the
    version a launch of it now would record."""
    data = repository.read_working_tree(path)
    if data is None:
        return MissionFileContent(launch=None, path=path, commit=None, version=None, text=None,
                                  problem=f"{path} is not in the working tree")
    return MissionFileContent(launch=None, path=path, commit=None, version=repository.content_id(data),
                              text=data.decode(errors="replace"))


def content_version(repository_root: str, data: bytes) -> str | None:
    """The version a launch of a file whose content is `data` would record,
    in the repository at `repository_root`; None when it cannot be read."""
    try:
        return _repository(repository_root).content_id(data)
    except (HpcError, OSError):
        return None


def current_file_of(receipt: Mapping) -> MissionFileContent:
    """The file a launch was made from, as it is now in its repository's
    working tree; `problem` says why when it cannot be read."""
    path, _, root = _facts(receipt)
    if path is None or root is None:
        problem = ("its receipt does not record the file it was launched from" if path is None
                   else "its receipt does not record its repository")
        return MissionFileContent(launch=None, path=path, commit=None, version=None, text=None, problem=problem)
    try:
        repository = _repository(root)
    except (HpcError, OSError) as error:
        return MissionFileContent(launch=None, path=path, commit=None, version=None, text=None,
                                  problem=f"its repository cannot be read ({error})")
    return current_file(repository, path)


def one_session_file(receipt: Mapping) -> str | None:
    """The session file every experiment of a launch ran, from its
    repository's root: the session file launched by itself, or its mission
    file's `base.config_file` when no recipe names its own (`config_file`,
    `config_files`). None when its recipes name their own (each experiment
    records its own, `compile.plan.Task.config_file`), or when the file it
    was launched from cannot be read."""
    from naavik.config_files.campaigns import generated_from

    session = generated_from(receipt)
    if session is not None:
        return session
    path, commit, root = _facts(receipt)
    if path is None or commit is None or root is None:
        return None
    return _base_session_file(root, commit, path)


@functools.lru_cache(maxsize=256)
def _base_session_file(root: str, commit: str, path: str) -> str | None:
    """`base.config_file` of the mission file `path` at `commit`, when no
    recipe names its own; None otherwise, or when it cannot be read."""
    import yaml

    from naavik.launcher.config.names import mission_file_from_earlier

    try:
        data = _repository(root).read(commit, path)
        raw = yaml.safe_load(data) if data is not None else None
    except (HpcError, OSError, yaml.YAMLError):
        return None
    raw, _, _ = mission_file_from_earlier(raw, path)
    base = raw.get("base") if isinstance(raw, Mapping) else None
    config = base.get("config_file") if isinstance(base, Mapping) else None
    jobs = raw.get("jobs") if isinstance(raw, Mapping) else None
    if not isinstance(config, str) or not isinstance(jobs, Mapping):
        return None
    for job in jobs.values():
        recipes = job.get("recipes") if isinstance(job, Mapping) else None
        if not isinstance(recipes, list):
            return None
        if any(not isinstance(recipe, Mapping) or "config_file" in recipe or "config_files" in recipe
               for recipe in recipes):
            return None
    return config


def _label(content: MissionFileContent) -> str:
    return f"{content.path} ({content.launch or 'now'})"


def difference(left: MissionFileContent, right: MissionFileContent) -> FileDifference:
    """How `right` differs from `left`."""
    same = left.version is not None and left.version == right.version
    if same or left.text is None or right.text is None:
        return FileDifference(left=left, right=right, same=same, difference="")
    lines = difflib.unified_diff(
        left.text.splitlines(keepends=True), right.text.splitlines(keepends=True),
        fromfile=_label(left), tofile=_label(right))
    return FileDifference(left=left, right=right, same=False, difference="".join(lines))


__all__ = ["FileDifference", "MISSION_FILE_VERSION", "MissionFileContent", "content_version", "current_file", "current_file_of",
           "difference", "launched_file", "recorded_version", "version_of", "version_with_problem"]
