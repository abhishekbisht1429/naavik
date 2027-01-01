"""Strict schemas for the site profile and the committed batch manifest.

Unknown fields are errors in both. Site concerns (SSH, roots, scheduler
placement, hooks, environment sources) live only in the profile; the
manifest holds only experiment concerns, so it runs unchanged on another
cluster.
"""

from __future__ import annotations

import posixpath
import re
import sys
from collections.abc import Mapping
from dataclasses import dataclass, field, replace
from typing import Any

from naavik.launcher.config.names import EarlierForm
from naavik.launcher.config.selection_rules import (
    EVERY_COMBINATION, SelectionRules, count_running, read_selection_rules, vary_rows)
from naavik.launcher.config.torch_builds import TORCH_BUILD, TORCH_BUILDS, name_problem
from naavik.launcher.errors import Item, Location, ProblemKind, Problems
from naavik.launcher.names import check_command_argument, check_name

_SIZE = re.compile(r"\A(\d+)([KMGT]?)\Z")
_SIZE_FACTORS = {"": 1, "K": 1024, "M": 1024**2, "G": 1024**3, "T": 1024**4}
_WALLTIME = re.compile(r"\A(?:(\d+)-)?(\d{1,2}):(\d{2}):(\d{2})\Z")
_DURATION = re.compile(r"\A(\d+)([smh])\Z")
_DURATION_FACTORS = {"s": 1, "m": 60, "h": 3600}

#: Upload streams where a host's `upload_streams` says none: several TCP
#: streams to a distant host move several times what one does.
DEFAULT_UPLOAD_STREAMS = 4

#: The keys of one host in the hosts file (`hosts.yaml`).
HOST_KEYS = frozenset({
    "connection", "scheduler", "missions_directory", "datasets_directory",
    "python_environment", "data_preparation_runs_on", "shell_commands_before",
    "local_to_host_paths", "paths", "confirm_uploads_over", "upload_streams", "dataset_delivery", "datasets",
    "checkpoint_copies_directory",
})
#: Where a host keeps checkpoint copies when its `checkpoint_copies_directory`
#: says nowhere: this folder of its `missions_directory` (listing missions
#: reads only `<missions_directory>/*/receipt.json`, so it is never taken for one).
CHECKPOINT_COPIES_FOLDER = "checkpoint-copies"
#: A host's earlier keys that are still read as they are: how the code is
#: taken where neither the mission nor the project says it.
EARLIER_HOST_KEYS = frozenset({"run_code_from", "working_tree_untracked_limit"})
#: Every key a host has had, current and earlier: a mission file refuses
#: them all (they are site settings).
PROFILE_KEYS = HOST_KEYS | EARLIER_HOST_KEYS | frozenset({
    "directories", "environment_build", "data_preparation",
    "ssh_host", "local", "roots", "slurm", "hooks", "env", "setup_location",
    "prepare_location", "path_map", "upload_limit", "setup_resources",
    "worktree", "snapshot_limit", "data_modes",
})
#: How a data requirement reaches a host (`dataset_delivery`), and the
#: name each has inside the launcher.
DATASET_DELIVERY = {"download_on_host": "fetch", "copy_from_here": "upload",
                    "already_on_host": "present"}
DATA_MODES = tuple(DATASET_DELIVERY.values())
#: `build_on` / `data_preparation_runs_on`, and the launcher's names.
STEP_LOCATIONS = {"compute_node": "job", "login_node": "login"}
#: `run_code_from`, and the launcher's names.
CODE_FROM = {"commit": "commit", "working_tree": "snapshot"}
#: `code_transfer.method` and `code.framework_from`, and the launcher's names.
TRANSFER_METHODS = {"git_bundle": "bundle", "git_clone": "fetch"}
FRAMEWORK_FROM = {"installed": "dependency", "this_repository": "checkout"}
#: How a batch takes your code: the commit you made (`commit`), or a commit
#: made of your working tree as it is (`snapshot`).
WORKTREE_MODES = ("commit", "snapshot")
DEFAULT_SNAPSHOT_LIMIT = "50M"
DEFAULT_SETUP_RESOURCES = {"walltime": "01:00:00", "cpus": 4, "memory": "16G"}
#: The keys of a mission file (`missions/*.yaml`).
MISSION_FILE_KEYS = frozenset({
    "format_version", "name", "note", "project_file", "code_to_run", "code_transfer", "code",
    "python_packages", "base", "data_sources", "jobs", "after",
})
#: `gpus` of a session launched directly on a builtin host: its whole pool.
WHOLE_POOL = "all"
#: The project file (`naavik-project.yaml`): what a project's batches share.
PROJECT_FILE = "naavik-project.yaml"
#: Keys a project file shares with mission files (a mission file naming the
#: project file may not repeat them: one setting has one place).
PROJECT_MISSION_FILE_KEYS = ("code_to_run", "code_transfer", "code", "python_packages", "data_sources")
EARLIER_PROJECT_KEYS = frozenset({"quick_run_defaults", "code_transfer"})
#: The project file's key naming where the launches it fetches go (`Project.fetched_directory`).
FETCHED_DIRECTORY = "fetched_directory"
PROJECT_KEYS = ((frozenset(PROJECT_MISSION_FILE_KEYS) | {"layout", "dataset_preparations", FETCHED_DIRECTORY})
                - EARLIER_PROJECT_KEYS)
HOOK_PHASES = ("common", "setup", "prepare", "task")
LOCATIONS = ("job", "login")


def parse_size(value: Any) -> int | None:
    match = _SIZE.match(value) if isinstance(value, str) else None
    if match is None:
        return None
    return int(match.group(1)) * _SIZE_FACTORS[match.group(2)]


def parse_walltime(value: Any) -> int | None:
    """Seconds in `[D-]HH:MM:SS`, or None."""
    match = _WALLTIME.match(value) if isinstance(value, str) else None
    if match is None:
        return None
    days, hours, minutes, seconds = (int(part or 0) for part in match.groups())
    if minutes > 59 or seconds > 59:
        return None
    total = ((days * 24 + hours) * 60 + minutes) * 60 + seconds
    return total or None


def parse_duration(value: Any) -> int | None:
    """Seconds in `<n>s|m|h`, or None."""
    match = _DURATION.match(value) if isinstance(value, str) else None
    if match is None:
        return None
    return int(match.group(1)) * _DURATION_FACTORS[match.group(2)]


def _location(where: str | Location, *segments: str | Item) -> Location | None:
    """`where`'s child as a Location, or None when `where` is plain text."""
    return _child(where, *segments) if isinstance(where, Location) else None


def _child(where: str | Location, *segments: str | Item) -> str | Location:
    """The location inside `where`: a `Location` stays one; text gets the
    same text it always had (`where.key`, `where[0]`)."""
    if isinstance(where, Location):
        for segment in segments:
            where = where / segment
        return where
    return str(Location(where, segments))


_MISSING_KEY = ProblemKind.MISSING_KEY
_INVALID = ProblemKind.INVALID_VALUE


class _Reader:
    """Reads one mapping strictly, collecting problems.

    `where` is the mapping's `Location` (its text starts every message), or
    plain text for a caller that does not know it yet: the messages are the
    same, only without a location.
    """

    def __init__(self, raw: Any, where: str | Location, problems: Problems,
                 allowed: frozenset[str] | set[str],
                 refused: Mapping[str, str] | None = None):
        self.where = where
        self.problems = problems
        if not isinstance(raw, Mapping):
            self._add(f"{where} must be a mapping", _INVALID)
            raw = {}
        self.raw = raw
        for key in raw:
            if refused and key in refused:
                self._add(f"{where}.{key}: {refused[key]}", ProblemKind.UNKNOWN_KEY, key)
            elif key not in allowed:
                self._add(
                    f"{where}: unknown field '{key}' (allowed: "
                    f"{', '.join(sorted(allowed))})",
                    ProblemKind.UNKNOWN_KEY, key,
                )

    def at(self, key: str) -> str | Location:
        """The location of `key` in this mapping, to read a nested one."""
        return _child(self.where, key)

    def _add(self, message: str, kind: ProblemKind, key: str | None = None) -> None:
        if not isinstance(self.where, Location):
            self.problems.add(message)
            return
        self.problems.add(message, kind=kind,
                          at=self.where if key is None else self.where / str(key))

    def get(self, key, default=None, *, required=False):
        if key not in self.raw:
            if required:
                self._add(f"{self.where}.{key} is required", _MISSING_KEY, key)
            return default
        return self.raw[key]

    def string(self, key, default=None, *, required=False):
        value = self.get(key, default, required=required)
        if value is not None and (not isinstance(value, str) or not value):
            self._add(f"{self.where}.{key} must be a non-empty string", _INVALID, key)
            return default
        return value

    def choice(self, key, choices, default=None, *, required=False):
        value = self.get(key, default, required=required)
        if value is not None and value not in choices:
            self._add(
                f"{self.where}.{key} must be one of {', '.join(choices)}; "
                f"got {value!r}", _INVALID, key,
            )
            return default
        return value

    def positive_int(self, key, default=None, *, required=False, minimum=1):
        value = self.get(key, default, required=required)
        if value is not None and (
                isinstance(value, bool) or not isinstance(value, int)
                or value < minimum
        ):
            self._add(
                f"{self.where}.{key} must be an integer >= {minimum}; "
                f"got {value!r}", _INVALID, key,
            )
            return default
        return value

    def boolean(self, key, default=None):
        value = self.get(key, default)
        if not isinstance(value, bool):
            self._add(f"{self.where}.{key} must be a boolean", _INVALID, key)
            return default
        return value

    def strings(self, key, default=()):
        value = self.get(key, list(default))
        if not isinstance(value, list) or not all(
                isinstance(item, str) and item for item in value
        ):
            self._add(f"{self.where}.{key} must be a list of non-empty strings", _INVALID, key)
            return tuple(default)
        return tuple(value)

    def absolute_path(self, key, default=None, *, required=False):
        value = self.string(key, default, required=required)
        if value is not None and not posixpath.isabs(value):
            self._add(f"{self.where}.{key} must be an absolute path", _INVALID, key)
            return default
        return value


# Profile ------------------------------------------------------------------

#: The earlier `python_environment.use_existing: current`: the environment of
#: the interpreter running the command, for a host on this machine.
CURRENT_ENVIRONMENT = "current"


def _existing_environment(env_reader, local: bool, where: str, problems) -> str | None:
    if env_reader.raw.get("path") != CURRENT_ENVIRONMENT or not isinstance(env_reader.raw, EarlierForm):
        return env_reader.absolute_path("path", required=True)
    if not local:
        problems.add(f"{where}.python_environment.use_existing: 'current' (this interpreter's "
                     "environment) needs a host on this machine (connection: local)")
        return None
    # Resolved now, so the plan records the path the tasks will use.
    return current_environment()


@dataclass(frozen=True)
class PythonIdentity:
    implementation: str
    version: str
    executable: str
    platform: str

    def as_json(self) -> dict:
        return {
            "implementation": self.implementation,
            "version": self.version,
            "executable": self.executable,
            "platform": self.platform,
        }


@dataclass(frozen=True)
class EnvSettings:
    backend: str = "venv"
    python_source: str = "site"
    site_python_identity: PythonIdentity | None = None
    existing: str | None = None
    conda_packages: tuple[str, ...] = ()
    conda_run: bool = False
    bootstrap_python: str | None = None
    #: The conda program (an absolute path); None: `conda`, on PATH.
    conda_executable: str | None = None
    #: The torch build this host's GPUs need (`cu126`; `config/torch_builds.py`); None: the project's default.
    torch_build: str | None = None

    @property
    def conda(self) -> str:
        return self.conda_executable or "conda"

    @property
    def build_tools(self) -> tuple[str, ...]:
        """The programs building this environment needs on the host."""
        if self.existing is not None:
            return ()
        tools = []
        if self.backend == "conda" or (self.python_source == "conda" and not self.bootstrap_python):
            tools.append(self.conda)
        if self.python_source == "uv" and not self.bootstrap_python:
            tools.append("uv")
        return tuple(tools)


@dataclass(frozen=True)
class DatasetCopy:
    """An existing workstation input with explicit placement on the launch host."""

    source: str
    cache_directory: str | None
    destination: str | None
    fetch_if_missing: bool = False


@dataclass(frozen=True)
class DatasetDownload:
    """A dataset fetched by a preparation step on the selected host."""

    root: str
    runs_on: str
    resources: "Resources | None"


@dataclass(frozen=True)
class DatasetPreparation:
    """A named project recipe placed on the selected host."""

    root: str
    recipe: str
    runs_on: str
    resources: "Resources | None"


@dataclass(frozen=True)
class Profile:
    name: str
    #: The SSH alias of the target, or None for `local: true` (this machine).
    ssh_host: str | None
    #: Where missions (`batches`), managed environments (`envs`; None: the
    #: host builds none), datasets (`data`) and checkpoint copies
    #: (`checkpoint_copies`) are on the host.
    roots: dict[str, str | None]
    scheduler: str
    #: The selected scheduler's own settings, parsed by its bundle.
    scheduler_settings: Any
    hooks: dict[str, tuple[str, ...]]
    env: EnvSettings
    setup_location: str
    prepare_location: str
    path_map: tuple[tuple[str, str], ...]
    upload_limit: int
    setup_resources: "Resources | None" = None
    #: True for a target that is this machine (`local: true`).
    local: bool = False
    #: How the code is taken where neither the mission nor the project says
    #: it: `commit` (a clean tree; batches run HEAD) or `snapshot`; with
    #: `code_from_command`, how it is taken whatever they say.
    worktree: str = "commit"
    #: `worktree` is the command's (`--code-from`).
    code_from_command: bool = False
    #: The host's own earlier `run_code_from` (the launcher's name of it);
    #: None: it says none.
    host_worktree: str | None = None
    #: Most bytes of untracked files a snapshot may take into Git.
    snapshot_limit: int = 50 * 1024 ** 2
    #: How many rsync streams (each over an SSH connection of its own) a
    #: directory is uploaded in at once (`upload_streams`).
    upload_streams: int = DEFAULT_UPLOAD_STREAMS
    #: How data requirements reach this host; None: not managed.
    data: "DataModes | None" = None
    #: Named directories of the host (name -> absolute path), which must exist.
    paths: Mapping[str, str] = field(default_factory=dict)
    #: Dataset names and their existing roots or delivery settings.
    datasets: Mapping[str, str | DatasetCopy | DatasetDownload | DatasetPreparation] = field(default_factory=dict)
    #: What a data-preparation job is given (`data_preparation.allocation`).
    preparation_resources: "Resources | None" = None
    #: Earlier names this host's settings were written with (`old -> new`),
    #: for one warning.
    renamed: tuple[str, ...] = ()

    @property
    def slurm(self):
        """Compatibility alias for the Slurm settings of a Slurm profile."""
        if self.scheduler != "slurm":
            raise AttributeError("this host does not use Slurm")
        return self.scheduler_settings


@dataclass(frozen=True)
class DataModes:
    """`dataset_delivery: {default: MODE, <requirement name>: MODE}` (the
    launcher's names for the modes: fetch, upload, present)."""

    default: str
    named: tuple[tuple[str, str], ...]

    def mode(self, name: str) -> str:
        return dict(self.named).get(name, self.default)


def _parse_data_modes(raw: Any, where: str, problems: Problems) -> DataModes | None:
    if raw is None:
        return None
    modes = ", ".join(DATASET_DELIVERY)
    if not isinstance(raw, Mapping):
        problems.add(f"{where} must be a mapping of a requirement name (or 'default') to "
                     f"one of {modes}")
        return None
    default, named = "fetch", []
    for key, written in raw.items():
        mode = DATASET_DELIVERY.get(written)
        if mode is None:
            problems.add(f"{where}.{key} must be one of {modes}; got {written!r}")
            continue
        if key == "default":
            default = mode
        elif problem := check_name(key, f"{where} (a requirement name)"):
            problems.add(problem)
        else:
            named.append((key, mode))
    return DataModes(default, tuple(sorted(named)))


def parse_profiles(raw: Any, selected: str | None, source: str) -> Profile:
    """Select a host from a hosts file: `{default_host: <name>, hosts: {<name>:
    {...}}}`; `selected` (from `--host`) wins over `default_host`. A file
    written with the earlier names (`targets:` / `profiles:`, `default`, the
    earlier keys of a host) is read too; the host says what was renamed."""
    from naavik.launcher.config.names import hosts_file_from_earlier
    from naavik.launcher.scheduler import SCHEDULERS

    problems = Problems()
    raw, renamed, renaming_problems = hosts_file_from_earlier(raw, source, tuple(SCHEDULERS))
    for problem in renaming_problems:
        problems.add(problem)
    problems.raise_if_any()
    # Locations are in the current names: a file written with earlier ones
    # gets none (they would point at keys it does not have).
    at = Location(source) if not renamed else source
    top = _Reader(raw, at, problems, {"default_host", "hosts"})
    hosts = top.get("hosts", required=True)
    if not isinstance(hosts, Mapping) or not hosts:
        if hosts is not None:
            problems.add(f"{source}.hosts must be a non-empty mapping")
        problems.raise_if_any()
    name = selected or top.string("default_host")
    if name is None:
        problems.add(f"{source}: no host selected; pass --host or set default_host")
    elif name not in hosts:
        problems.add(f"{source}: host '{name}' not found (have: {', '.join(sorted(hosts))})",
                     kind=ProblemKind.MISSING_REFERENCE, at=_location(at, "hosts"))
    problems.raise_if_any()
    host_at = (Location(source, ("hosts", name), file_separator=":") if not renamed
               else f"{source}:hosts.{name}")
    profile = _parse_profile(hosts[name], host_at, name, problems)
    problems.raise_if_any()
    mine = tuple(item for item in renamed if not item.startswith("hosts.")
                 or item.startswith(f"hosts.{name}:"))
    return replace(profile, renamed=mine)


def target_names(raw: Any) -> list[str]:
    """The names of every host in a hosts file (`hosts:`, or its earlier
    names `targets:` / `profiles:`), sorted; [] when it has none."""
    if not isinstance(raw, Mapping):
        return []
    entries = raw.get("hosts", raw.get("targets", raw.get("profiles")))
    return sorted(entries) if isinstance(entries, Mapping) else []


def _parse_profile(raw, where, name, problems) -> Profile:
    """One host, in the current names (`config/names.py` turned earlier ones
    into these)."""
    from naavik.launcher.scheduler import SCHEDULERS

    reader = _Reader(raw, where, problems, HOST_KEYS | EARLIER_HOST_KEYS)
    # How the host is reached.
    connection = reader.get("connection", required=True)
    ssh_host, local = None, False
    if connection == "local":
        local = True
    elif isinstance(connection, Mapping) and set(connection) == {"ssh"} \
            and isinstance(connection["ssh"], str) and connection["ssh"]:
        if problem := check_command_argument(connection["ssh"], f"{where}.connection.ssh"):
            problems.add(problem, kind=_INVALID, at=_location(where, "connection", "ssh"))
        else:
            ssh_host = connection["ssh"]
    elif connection is not None:
        problems.add(f"{where}.connection must be `local` (this machine) or "
                     f"{{ssh: <host or ~/.ssh/config alias>}}; got {connection!r}")

    roots = {"batches": reader.absolute_path("missions_directory", required=True),
             "data": reader.absolute_path("datasets_directory", required="datasets" not in reader.raw)}
    roots["checkpoint_copies"] = reader.absolute_path("checkpoint_copies_directory") or (
        posixpath.join(roots["batches"], CHECKPOINT_COPIES_FOLDER) if roots["batches"] else None)

    # The scheduler as written -> its id (builtin -> host).
    kinds = {_kind_name(scheduler): scheduler for scheduler in SCHEDULERS}
    scheduler = settings = None
    chosen = _choice(reader, "scheduler", tuple(sorted(kinds)), required=True)
    if chosen is not None:
        kind, raw_settings = chosen
        scheduler = kinds[kind]
        settings = SCHEDULERS[scheduler].parse_settings(
            raw_settings if raw_settings is not None else {}, _child(where, "scheduler", kind), problems, _Reader)

    shell = _Reader(reader.get("shell_commands_before", {}), _child(where, "shell_commands_before"),
                    problems, {"everything", "data_preparation", "experiments"})
    hooks = {inside: shell.strings(written) for written, inside in (
        ("everything", "common"), ("data_preparation", "prepare"), ("experiments", "task"))}

    environment = _python_environment(reader, local, where, problems)
    env, roots["envs"], hooks["setup"], setup_location, setup_resources = environment
    prepare_location, preparation_resources = _runs_on(
        reader.get("data_preparation_runs_on"), _child(where, "data_preparation_runs_on"), problems)

    path_map_raw = reader.get("local_to_host_paths", {})
    path_map = []
    if not isinstance(path_map_raw, Mapping):
        problems.add(f"{where}.local_to_host_paths must map local prefixes to prefixes on the host")
    else:
        for local_prefix, remote in path_map_raw.items():
            if not (isinstance(local_prefix, str) and posixpath.isabs(local_prefix)
                    and isinstance(remote, str) and posixpath.isabs(remote)):
                problems.add(
                    f"{where}.local_to_host_paths: '{local_prefix}' -> '{remote}' must map an "
                    "absolute local prefix to an absolute prefix on the host"
                )
                continue
            path_map.append((local_prefix.rstrip("/") or "/", remote.rstrip("/") or "/"))

    upload_limit = parse_size(reader.get("confirm_uploads_over", "20G"))
    if upload_limit is None:
        problems.add(f"{where}.confirm_uploads_over must be a size such as 20G")
    upload_streams = reader.positive_int("upload_streams", DEFAULT_UPLOAD_STREAMS)
    snapshot_limit = parse_size(reader.get("working_tree_untracked_limit", DEFAULT_SNAPSHOT_LIMIT))
    if snapshot_limit is None:
        problems.add(f"{where}.working_tree_untracked_limit must be a size such as 50M")
    code_from = reader.choice("run_code_from", tuple(CODE_FROM), "commit") or "commit"

    return Profile(
        name=name,
        ssh_host=ssh_host,
        roots=roots,
        scheduler=scheduler,
        scheduler_settings=settings,
        hooks=hooks,
        env=env,
        setup_location=setup_location,
        prepare_location=prepare_location,
        path_map=tuple(sorted(path_map)),
        upload_limit=upload_limit or 0,
        upload_streams=upload_streams,
        setup_resources=setup_resources,
        local=local,
        worktree=CODE_FROM[code_from],
        host_worktree=CODE_FROM[code_from] if "run_code_from" in reader.raw else None,
        snapshot_limit=snapshot_limit or 0,
        data=_parse_data_modes(reader.get("dataset_delivery"), _child(where, "dataset_delivery"),
                               problems),
        paths=_parse_paths(reader.get("paths", {}), _child(where, "paths"), problems),
        datasets=_parse_datasets(reader.get("datasets", {}), reader.at("datasets"), problems),
        preparation_resources=preparation_resources,
    )


def _dataset_path(entry: _Reader, key: str, *, required: bool = False) -> str | None:
    if key in entry.raw and entry.raw[key] is None:
        entry._add(f"{entry.where}.{key} must be an absolute path", _INVALID, key)
        return None
    path = entry.absolute_path(key, required=required)
    if path is not None and ("${" in path or "\\" in path):
        entry._add(f"{entry.where}.{key} cannot contain ${{ or a backslash", _INVALID, key)
        return None
    return (path.rstrip("/") or "/") if path is not None else None


def _parse_datasets(raw: Any, where: str | Location, problems: Problems) -> dict[
        str, str | DatasetCopy | DatasetDownload | DatasetPreparation]:
    if not isinstance(raw, Mapping):
        problems.add(f"{where} must map dataset names to delivery entries",
                     kind=_INVALID, at=_location(where))
        return {}
    datasets = {}
    for name, spec in raw.items():
        if problem := check_name(name, f"{where} (a dataset name)"):
            problems.add(problem)
            continue
        item = _Reader({name: spec}, where, problems, {name})
        selected = _choice(item, name, ("already_on_host", "copy_from_here", "download_on_host",
                                        "prepare_on_host"), required=True)
        if selected is None:
            continue
        mode, options = selected
        at = _child(where, name, mode)
        if mode == "already_on_host":
            entry = _Reader(options, at, problems, {"root"})
            if (root := _dataset_path(entry, "root", required=True)) is not None:
                datasets[name] = root
            continue
        if mode == "download_on_host":
            entry = _Reader(options, at, problems, {"root", "runs_on"})
            root = _dataset_path(entry, "root", required=True)
            runs_on, resources = _runs_on(entry.get("runs_on"), entry.at("runs_on"), problems)
            if root is not None:
                datasets[name] = DatasetDownload(root, runs_on, resources if runs_on == "job" else None)
            continue
        if mode == "prepare_on_host":
            entry = _Reader(options, at, problems, {"root", "recipe", "runs_on"})
            root = _dataset_path(entry, "root", required=True)
            recipe = entry.get("recipe", required=True)
            if "recipe" in entry.raw and (problem := check_name(recipe, f"{at}.recipe")):
                entry._add(problem, _INVALID, "recipe")
                continue
            runs_on, resources = _runs_on(entry.get("runs_on"), entry.at("runs_on"), problems)
            if root is not None and recipe is not None:
                datasets[name] = DatasetPreparation(root, recipe, runs_on, resources if runs_on == "job" else None)
            continue
        entry = _Reader(options, at, problems, {"source", "cache_directory", "destination", "fetch_if_missing"})
        source = _dataset_path(entry, "source", required=True)
        if len({"cache_directory", "destination"} & entry.raw.keys()) != 1:
            entry._add(f"{at} must have exactly one of cache_directory or destination", _INVALID)
            continue
        cache_directory = _dataset_path(entry, "cache_directory")
        destination = _dataset_path(entry, "destination")
        fetch_if_missing = entry.boolean("fetch_if_missing", False)
        if source is not None and (cache_directory is not None or destination is not None):
            datasets[name] = DatasetCopy(source, cache_directory, destination, fetch_if_missing)
    return datasets


def _parse_paths(raw: Any, where: str | Location, problems: Problems) -> dict[str, str]:
    """A host's named directories (`paths`)."""
    if not isinstance(raw, Mapping):
        problems.add(f"{where} must map names to absolute directories of the host")
        return {}
    paths = {}
    for name, path in raw.items():
        if problem := check_name(name, f"{where} (a path's name)"):
            problems.add(problem)
        elif not isinstance(path, str) or not posixpath.isabs(path):
            problems.add(f"{where}.{name} must be an absolute path on the host; got {path!r}",
                         kind=_INVALID, at=_location(where, name))
        elif "${" in path or "\\" in path:
            # Filled into a config, they would be read as its syntax.
            problems.add(f"{where}.{name} cannot have ${{ or a backslash; got {path!r}",
                         kind=_INVALID, at=_location(where, name))
        else:
            paths[name] = path.rstrip("/") or "/"
    return paths


def _choice(reader: _Reader, key: str, choices: tuple[str, ...], *, required: bool = False,
            plain: tuple[str, ...] = ()) -> tuple[str, Any] | None:
    """A value that is one of `choices`, its options inside it: (the choice,
    its options). `{choice: options}`, or the name alone for `plain` ones
    (None: no options). None, with the problem added, when it is neither."""
    value = reader.get(key, required=required)
    if key not in reader.raw:
        return None
    if isinstance(value, str) and value in plain:
        return value, None
    if isinstance(value, Mapping) and len(value) == 1 and next(iter(value)) in choices:
        ((name, options),) = value.items()
        return name, options
    ways = ", ".join([*plain, *(f"{{{name}: {{...}}}}" for name in choices)])
    reader._add(f"{reader.where}.{key} must be exactly one of {ways}; got {value!r}", _INVALID, key)
    return None


def _allocation(raw: Any, where, problems: Problems) -> "Resources | None":
    """What a step's job is given; a key left out has its default (in an
    earlier form: no limit)."""
    if isinstance(raw, Mapping) and not isinstance(raw, EarlierForm):
        raw = {**DEFAULT_SETUP_RESOURCES, **raw}
    return parse_resources(raw, where, problems)


def _runs_on(raw: Any, where, problems: Problems) -> tuple[str, "Resources | None"]:
    """`login_node`, or `{compute_node: {walltime, cpus, memory, gpus}}`
    (the default): (the launcher's name of it, the job's resources)."""
    if raw == "login_node":
        place, options = raw, None
    elif raw is None or raw == "compute_node":
        place, options = "compute_node", {}
    elif isinstance(raw, Mapping) and set(raw) == {"compute_node"}:
        place, options = "compute_node", raw["compute_node"]
    else:
        problems.add(f"{where} must be login_node or {{compute_node: {{walltime, cpus, memory, gpus}}}}; "
                     f"got {raw!r}", kind=_INVALID, at=_location(where))
        return "job", None
    if options is None:
        options = {}
    return STEP_LOCATIONS[place], _allocation(options, _child(where, "compute_node"), problems)


def _identity(raw: Any, where, problems: Problems) -> PythonIdentity | None:
    names = ("implementation", "version", "executable", "platform")
    reader = _Reader(raw, where, problems, set(names))
    fields = {key: reader.string(key, required=True) for key in names}
    return PythonIdentity(**fields) if all(fields.values()) else None


def _python_environment(reader: _Reader, local: bool, where, problems: Problems):
    """`python_environment`: (the environment, the directory of the ones
    naavik builds, shell lines before building, where it is built, with what
    resources). None of it: the host can be read, and launches nothing."""
    at = _child(where, "python_environment")
    chosen = _choice(reader, "python_environment", ("existing", "venv", "conda"))
    nothing = (EnvSettings(), None, (), *_runs_on(None, at, problems))
    if chosen is None:
        return nothing
    kind, raw = chosen
    at = _child(at, kind)
    earlier = isinstance(raw, EarlierForm)
    raw = raw if raw is not None else {}
    if kind == "existing":
        existing = _Reader(raw, at, problems, {"path", "activate_with_conda_run", "conda_executable"})
        conda_run = existing.boolean("activate_with_conda_run", False)
        executable = existing.absolute_path("conda_executable")
        if executable is not None and not conda_run:
            existing._add(f"{at}.conda_executable has no effect without activate_with_conda_run: true",
                          _INVALID, "conda_executable")
        return (EnvSettings(existing=_existing_environment(existing, local, where, problems),
                            conda_run=conda_run, conda_executable=executable), *nothing[1:])
    allowed = {"directory", "build_on", "shell_commands_before_build", TORCH_BUILD}
    if kind == "venv":
        allowed |= {"base_python"} | ({"bootstrap_interpreter", "activate_with_conda_run"} if earlier else set())
    else:
        allowed |= {"bootstrap_interpreter", "activate_with_conda_run", "conda_executable"}
        allowed |= {"conda_packages", "interpreter_from", "site_interpreter"} if earlier else set()
    built = _Reader(raw, at, problems, allowed)
    source, identity, bootstrap = "conda", None, built.string("bootstrap_interpreter")
    if kind == "conda":
        source = built.choice("interpreter_from", ("site", "uv", "conda"), "conda")
    else:
        source = "site"
        base = built.get("base_python")
        if base == "uv" or (earlier and base == "conda"):
            source = base
        elif isinstance(base, Mapping) and set(base) == {"on_host"}:
            on_host = _Reader(base["on_host"] if base["on_host"] is not None else {},
                              _child(at, "base_python", "on_host"), problems, {"interpreter", "identity"})
            bootstrap = on_host.string("interpreter")
            if "identity" in on_host.raw:
                identity = _identity(on_host.raw["identity"], on_host.at("identity"), problems)
        elif base is not None:
            built._add(f"{at}.base_python must be uv or {{on_host: {{interpreter, identity}}}}; got {base!r}",
                       _INVALID, "base_python")
    torch_build = built.get(TORCH_BUILD)
    if torch_build is not None and (problem := name_problem(torch_build)):
        built._add(f"{at}.{TORCH_BUILD} {problem}", _INVALID, TORCH_BUILD)
        torch_build = None
    env = EnvSettings(
        torch_build=torch_build, backend=kind, python_source=source, site_python_identity=identity,
        conda_packages=built.strings("conda_packages"),
        conda_run=built.boolean("activate_with_conda_run", False), bootstrap_python=bootstrap,
        conda_executable=built.absolute_path("conda_executable") if kind == "conda" else None)
    # Required when it is written so; a host in the earlier form without one
    # can still be read (and says so when it is launched on).
    directory = built.absolute_path("directory", required=not earlier)
    location, resources = _runs_on(built.get("build_on"), built.at("build_on"), problems)
    return env, directory, built.strings("shell_commands_before_build"), location, resources


def _kind_name(scheduler: str) -> str:
    from naavik.launcher.config.names import kind_of

    return kind_of(scheduler)


# Experiment file (a batch's experiments; was called the manifest) ----------


@dataclass(frozen=True)
class Resources:
    """What one experiment (or step) asks for. `walltime`, `cpus`, and
    `memory` may be None: no limit, the experiment uses what the machine has.
    The builtin scheduler accepts that; Slurm refuses it (its dialect's
    `check_resources`)."""

    walltime: str | None
    walltime_seconds: int | None
    #: A number, or `WHOLE_POOL` (a session launched directly).
    gpus: int | str
    cpus: int | None
    memory: str | None
    scheduler_options: dict
    #: With the whole pool: the fewest GPUs its session runs with.
    min_gpus: int = 0

    def describe_gpus(self) -> str:
        return "the host's GPU pool" if self.gpus == WHOLE_POOL else f"{self.gpus} GPU(s)"

    def describe(self) -> str:
        """`walltime 02:00:00, 1 GPU(s), 8 CPU(s), 64G` ("no limit" for
        what is not given)."""
        return (f"walltime {self.walltime or 'no limit'}, {self.describe_gpus()}, "
                f"{'no limit on' if self.cpus is None else self.cpus} CPU(s), "
                f"{'no limit on memory' if self.memory is None else self.memory}")


#: `from_mission.checkpoint`: each source experiment's newest complete
#: checkpoint, or every complete one (or a list of iterations: those; or a
#: rule, `CheckpointRule`: those it chooses).
CHECKPOINT_CHOICES = ("latest", "all")
#: `from_mission.into` when not given: where an analysis session loads a
#: trained model from (`components/builtin/model.py`).
DEFAULT_CHECKPOINT_INTO = {"component": "trained_model", "path": "model_checkpoint_path"}
FROM_MISSION_KEYS = frozenset({"id", "experiments", "checkpoint", "into"})
#: The parts of a `from_mission.checkpoint` rule (`CheckpointRule`), in the
#: order they apply.
CHECKPOINT_RULE_PARTS = ("multiple_of", "at_least", "at_most", "latest")


@dataclass(frozen=True)
class CheckpointRule:
    """`from_mission.checkpoint` as a rule: of each chosen experiment's
    complete checkpoints, those whose iteration is a multiple of
    `multiple_of` and within [`at_least`, `at_most`], then only its newest
    `latest` of them. Each part is optional (None: not asked); a rule gives
    one at least."""

    multiple_of: int | None = None
    at_least: int | None = None
    at_most: int | None = None
    latest: int | None = None

    def admits(self, iteration: int) -> bool:
        """Whether `iteration` passes the filters (`latest` is not one: it
        keeps the newest of those that pass)."""
        return ((self.multiple_of is None or iteration % self.multiple_of == 0)
                and (self.at_least is None or iteration >= self.at_least)
                and (self.at_most is None or iteration <= self.at_most))

    def iterations(self, iterations) -> tuple[int, ...]:
        """The iterations it chooses of an experiment's checkpoint
        `iterations`: each distinct one it admits, increasing, then only the
        newest `latest`."""
        admitted = sorted({iteration for iteration in iterations if self.admits(iteration)})
        return tuple(admitted if self.latest is None else admitted[-self.latest:])

    def as_json(self) -> dict:
        return {part: getattr(self, part) for part in CHECKPOINT_RULE_PARTS if getattr(self, part) is not None}


@dataclass(frozen=True)
class FromMission:
    """A recipe's `from_mission`: one experiment per chosen checkpoint of
    another mission's experiments."""

    id: str
    #: Globs over the source's experiment names; () = all of them.
    experiments: tuple[str, ...]
    #: latest | all, the iterations to take (each chosen experiment's
    #: complete checkpoint at each, in increasing order), or a rule choosing
    #: among each one's checkpoints.
    checkpoint: str | tuple[int, ...] | CheckpointRule
    #: Raw address {component?, path} the checkpoint's path is written at.
    into: dict

    def as_json(self) -> dict:
        checkpoint = self.checkpoint
        if isinstance(checkpoint, tuple):
            checkpoint = list(checkpoint)
        elif isinstance(checkpoint, CheckpointRule):
            checkpoint = checkpoint.as_json()
        return {"id": self.id, "experiments": list(self.experiments),
                "checkpoint": checkpoint, "into": dict(self.into)}


@dataclass(frozen=True)
class Experiment:
    name: str
    overrides: tuple[dict, ...]   # raw {component?, path, value}
    matrix: tuple[dict, ...]      # raw {component?, path, values}
    #: Its own training config (a repository path); None: `training.config`.
    config: str | None = None
    #: `from_mission`; None: the recipe's experiments come from the file only.
    from_mission: FromMission | None = None
    #: `config_files`: several session configs, one axis (each file with
    #: every `vary` combination); () otherwise (then `config`, or the base).
    configs: tuple[str, ...] = ()
    #: `selection_rules`: which of the `vary` combinations run.
    selection_rules: SelectionRules = EVERY_COMBINATION

    @property
    def combinations_run(self) -> int:
        """How many combinations of its `vary` values run (of each session
        config, and of each checkpoint of a `from_mission`)."""
        return count_running(vary_rows(self.matrix)[0], self.selection_rules)


@dataclass(frozen=True)
class Group:
    name: str
    resources: Resources
    max_parallel: int | None
    stop_grace_seconds: int
    experiments: tuple[Experiment, ...]


@dataclass(frozen=True)
class CodeToRun:
    """`code_to_run`: `{commit: {ref, transfer}}` or `{working_tree:
    {untracked_limit}}`."""

    #: `commit` or `snapshot` (the launcher's name of `working_tree`).
    mode: str
    ref: str = "HEAD"
    strategy: str = "bundle"
    url: str | None = None
    limit: int = 50 * 1024 ** 2

    @property
    def written(self) -> str:
        return "working_tree" if self.mode == "snapshot" else "commit"


def parse_code_to_run(file: _Reader, problems: Problems) -> CodeToRun | None:
    """The `code_to_run` of a mission or project file; None: it has none."""
    chosen = _choice(file, "code_to_run", ("commit", "working_tree"))
    if chosen is None:
        return None
    name, options = chosen
    at = _child(file.at("code_to_run"), name)
    options = options if options is not None else {}
    if name == "working_tree":
        reader = _Reader(options, at, problems, {"untracked_limit"})
        limit = parse_size(reader.get("untracked_limit", DEFAULT_SNAPSHOT_LIMIT))
        if limit is None:
            reader._add(f"{at}.untracked_limit must be a size such as 50M", _INVALID, "untracked_limit")
        return CodeToRun("snapshot", limit=limit or 0)
    reader = _Reader(options, at, problems, {"ref", "transfer"})
    ref = reader.string("ref", "HEAD")
    transfer = _choice(reader, "transfer", ("git_clone",), plain=("git_bundle",))
    if transfer is None or transfer[0] == "git_bundle":
        return CodeToRun("commit", ref)
    clone = _Reader(transfer[1] if transfer[1] is not None else {}, _child(at, "transfer", "git_clone"),
                    problems, {"url"})
    url = clone.string("url", required=True)
    if url is not None and (problem := check_command_argument(url, f"{clone.where}.url")):
        problems.add(problem, kind=_INVALID, at=_location(clone.where, "url"))
        url = None
    return CodeToRun("commit", ref, "fetch", url)


def parse_code_transfer(reader: _Reader, source: str, at, problems: Problems) -> tuple[str, str, str | None]:
    """The earlier `code_transfer` of a file: (commit, strategy, clone URL)."""
    transfer = _Reader(reader.get("code_transfer", {}), _child(at, "code_transfer"), problems,
                       {"method", "commit", "clone_url"})
    method = transfer.choice("method", tuple(TRANSFER_METHODS), "git_bundle")
    strategy = TRANSFER_METHODS[method or "git_bundle"]
    ref = transfer.string("commit", "HEAD")
    url = transfer.string("clone_url")
    if url is not None and (problem := check_command_argument(
            url, f"{source}.code_transfer.clone_url")):
        problems.add(problem, kind=_INVALID, at=_location(at, "code_transfer", "clone_url"))
        url = None
    elif strategy == "fetch" and url is None:
        problems.add(f"{source}.code_transfer.clone_url is required with method 'git_clone'")
    if strategy == "bundle" and url is not None:
        problems.add(f"{source}.code_transfer.clone_url is only used with method 'git_clone'")
    return ref, strategy, url


def earlier_code_transfer(raw: Mapping, source: str) -> tuple[str, str | None]:
    """(commit, the URL hosts clone or None) of a file's `code_transfer`;
    PlanError when it is not one."""
    problems = Problems()
    ref, _, url = parse_code_transfer(_Reader(raw, source, problems, frozenset(raw)), source, source, problems)
    problems.raise_if_any()
    return ref, url


def declared_code(*files: Any) -> CodeToRun | None:
    """The `code_to_run` the first of `files` (a mission file, then its
    project file, as written) that has one says. One that does not read is
    none: the file's own check says why."""
    for raw in files:
        if isinstance(raw, Mapping) and "code_to_run" in raw:
            problems = Problems()
            found = parse_code_to_run(_Reader(raw, "", problems, frozenset(raw)), problems)
            return None if len(problems) else found
    return None


@dataclass(frozen=True)
class CodeSource:
    """How a launch takes the code, and who says so."""

    #: `commit` or `snapshot`.
    mode: str
    #: Most bytes of untracked files a snapshot may take into Git.
    limit: int
    origin: str

    @property
    def written(self) -> str:
        return "working_tree" if self.mode == "snapshot" else "commit"

    def describe(self) -> str:
        taken = "the working tree, as a snapshot" if self.mode == "snapshot" else "the commit"
        return f"code: {taken} ({self.origin})"


def code_source(profile: Profile, declared: CodeToRun | None) -> CodeSource:
    """The command's choice, else the declared one, else the host's earlier
    `run_code_from`, else the commit."""
    if profile.code_from_command:
        mode, origin = profile.worktree, "--code-from"
    elif declared is not None:
        mode, origin = declared.mode, "code_to_run"
    elif profile.host_worktree is not None:
        mode, origin = profile.worktree, f"host '{profile.name}': run_code_from, an earlier key"
    else:
        mode, origin = profile.worktree, "the default"
    limit = declared.limit if declared is not None and declared.mode == "snapshot" else profile.snapshot_limit
    return CodeSource(mode, limit, origin)


@dataclass(frozen=True)
class MissionFile:
    version: int
    name: str
    source_strategy: str
    source_ref: str
    source_url: str | None
    code_framework: str
    code_paths: tuple[str, ...]
    #: Installed on hosts that name no torch build; ask `requirements_file` for a host's.
    requirements: str | None
    python_pin: str | None
    #: What a conda environment is created with besides Python.
    conda_packages: tuple[str, ...]
    #: `code_to_run` as declared (the mission's, or its project's); None: not.
    code_to_run: "CodeToRun | None"
    training_config: str
    #: `base.session_index` was written (it can only be 0: a config file is
    #: one session); compiling notes that it is no longer needed.
    session_index_given: bool
    engine_options: tuple[str, ...]
    data_sources: tuple[Any, ...]
    groups: tuple[Group, ...]
    raw: dict = field(repr=False)
    #: What the sections are to say from the next release on.
    advice: tuple[str, ...] = ()
    #: Free text: why this mission runs (`note`; `naavik run --note`).
    description: str | None = None
    #: Earlier names it was written with (`old -> new`), for one warning.
    renamed: tuple[str, ...] = ()
    #: `after`: the missions (ids) whose jobs this one's wait for, on the
    #: same host; () = none.
    after: tuple[str, ...] = ()
    #: Torch build -> the requirements file of the hosts that name it.
    torch_builds: Mapping[str, str] = field(default_factory=dict)

    def requirements_file(self, torch_build: str | None) -> str | None:
        """The requirements file installed on a host whose torch build is
        `torch_build` (None: it names none); None when there is none for it."""
        return self.requirements if torch_build is None else self.torch_builds.get(torch_build)


_PROFILE_KEY_MESSAGE = (
    "is a site setting: it belongs in hosts.yaml, not in the committed mission file"
)


def current_environment() -> str:
    """The environment of the interpreter running the command."""
    return sys.prefix


def parse_resources(raw, where, problems) -> Resources | None:
    """`walltime`, `gpus`, `cpus`, `memory`; each but `gpus` (default 0) may
    be left out, meaning no limit (refused by Slurm when the plan is
    compiled for a Slurm host)."""
    reader = _Reader(
        raw, where, problems,
        {"walltime", "gpus", "cpus", "memory"},
        refused={
            key: f"{_PROFILE_KEY_MESSAGE} (use scheduler_options only for "
                 "options the dialect allows)"
            for key in ("partition", "qos", "account")
        },
    )
    problems_before = len(problems)
    walltime = reader.string("walltime")
    seconds = parse_walltime(walltime) if walltime else None
    if walltime and seconds is None:
        problems.add(f"{where}.walltime must be [D-]HH:MM:SS; got {walltime!r}",
                     kind=_INVALID, at=_location(where, "walltime"))
    gpus = reader.positive_int("gpus", 0, minimum=0)
    cpus = reader.positive_int("cpus")
    memory = reader.string("memory")
    if memory and parse_size(memory) is None:
        problems.add(f"{where}.memory must be a size such as 64G; got {memory!r}",
                     kind=_INVALID, at=_location(where, "memory"))
    if len(problems) > problems_before:
        return None
    return Resources(walltime, seconds, gpus or 0, cpus, memory, {})


def _scheduler_options(raw, where, problems) -> dict:
    if raw is None:
        return {}
    if not isinstance(raw, Mapping) or not all(
            isinstance(key, str) and isinstance(value, Mapping)
            for key, value in raw.items()
    ):
        problems.add(f"{where} must map a scheduler name to its options")
        return {}
    return {key: dict(value) for key, value in raw.items()}


@dataclass(frozen=True)
class RunDefaults:
    """`quick_run_defaults` of a project file (earlier; no longer a setting):
    what a session's launch uses unless told."""

    resources: dict
    max_parallel: int | None
    target: str | None


@dataclass(frozen=True)
class Project:
    #: The mission-file keys it provides (current names).
    mission_file_keys: dict
    run_defaults: RunDefaults
    #: Earlier names it was written with (`old -> new`), for one warning.
    renamed: tuple[str, ...] = ()
    layout: Layout = field(default_factory=lambda: Layout())
    dataset_preparations: Mapping[str, "PreparationRecipe"] = field(default_factory=dict)
    #: Where the launches it fetches from other hosts go, as written: an
    #: absolute directory, one in the home directory (`~/...`), or one from
    #: the repository's root. None: not named (where they go then:
    #: `actions.experiments.fetch_destination`).
    fetched_directory: str | None = None


@dataclass(frozen=True)
class Layout:
    """Where the project's files go (folders from the repository's root):
    the project file's `layout: {sessions, missions, campaigns,
    shared_components}`. `campaigns` holds the campaigns (one folder each);
    `shared_components` is the name of the folder of shared component
    configurations, the repository's (at its root) and each campaign's (in
    the campaign's folder). `sessions` and `missions` are where files
    outside campaigns are."""

    sessions: str = "configs"
    missions: str = "missions"
    campaigns: str = "campaigns"
    shared_components: str = "shared-components"


PREPARATION_TOKEN = re.compile(r"\{\{|\}\}|\{[^{}]*\}")


@dataclass(frozen=True)
class PreparationRecipe:
    command: tuple[str, ...]
    content_version: str
    rerun_when_changed: tuple[str, ...] | None


def parse_preparation_recipe(command: Any, version: Any, inputs: Any, where: str | Location,
                             problems: Problems) -> PreparationRecipe | None:
    """Validate the command and content identity shared by both recipe forms."""
    valid = True
    if not isinstance(command, list) or not command or not all(isinstance(part, str) for part in command):
        problems.add(f"{where}.command must be a non-empty list of strings",
                     kind=_INVALID, at=_location(where, "command"))
        valid = False
    else:
        for part in command:
            for token in PREPARATION_TOKEN.findall(part):
                if token not in ("{path}", "{{", "}}"):
                    problems.add(f"{where}.command: unknown placeholder {token} (only "
                                 "{path}; write {{ and }} for literal braces)",
                                 kind=_INVALID, at=_location(where, "command"))
                    valid = False
    if not isinstance(version, str) or not version:
        problems.add(f"{where}.content_version is required (a non-empty string)",
                     kind=_INVALID, at=_location(where, "content_version"))
        valid = False
    if inputs is not None and (not isinstance(inputs, list) or not inputs or not all(
            isinstance(path, str) and path and not posixpath.isabs(path) for path in inputs)):
        problems.add(f"{where}.rerun_when_changed must be a non-empty list of repository paths",
                     kind=_INVALID, at=_location(where, "rerun_when_changed"))
        valid = False
    if not valid:
        return None
    return PreparationRecipe(tuple(command), version, tuple(inputs) if inputs is not None else None)


def _parse_dataset_preparations(raw: Any, where: str | Location, problems: Problems) -> dict[str, PreparationRecipe]:
    if not isinstance(raw, Mapping):
        problems.add(f"{where} must map recipe names to preparation recipes", kind=_INVALID, at=_location(where))
        return {}
    recipes = {}
    for name, options in raw.items():
        if problem := check_name(name, f"{where} (a recipe name)"):
            problems.add(problem)
            continue
        at = _child(where, name)
        entry = _Reader(options, at, problems, {"command", "content_version", "rerun_when_changed"})
        recipe = parse_preparation_recipe(entry.get("command"), entry.get("content_version"),
                                          entry.get("rerun_when_changed"), at, problems)
        if recipe is not None:
            recipes[name] = recipe
    return recipes


def parse_project(raw: Any, source: str) -> Project:
    """A project file: `code`, `code_to_run`, `python_packages`,
    `data_sources` (as in a mission file), `dataset_preparations`, `layout: {sessions, missions,
    campaigns, shared_components}` (`Layout`) and `fetched_directory`. Earlier names and forms are
    read too (`config/names.py`), and the earlier `quick_run_defaults:
    {per_experiment, max_parallel_experiments, host}`."""
    from naavik.launcher.config.names import project_file_from_earlier

    problems = Problems()
    raw, renamed, renaming_problems = project_file_from_earlier(raw, source)
    for problem in renaming_problems:
        problems.add(problem)
    problems.raise_if_any()
    # Locations are in the current names: a file written with earlier ones
    # gets none (they would point at keys it does not have).
    at = Location(source) if not renamed else source
    reader = _Reader(raw, at, problems, PROJECT_KEYS | EARLIER_PROJECT_KEYS)
    defaults = _Reader(reader.get("quick_run_defaults", {}), _child(at, "quick_run_defaults"),
                       problems, {"per_experiment", "max_parallel_experiments", "host"})
    resources = defaults.get("per_experiment", {})
    if not isinstance(resources, Mapping):
        problems.add(f"{source}.quick_run_defaults.per_experiment must be a mapping")
        resources = {}
    max_parallel = defaults.get("max_parallel_experiments")
    if max_parallel is not None and (isinstance(max_parallel, bool)
                                     or not isinstance(max_parallel, int) or max_parallel < 1):
        problems.add(f"{source}.quick_run_defaults.max_parallel_experiments must be a positive "
                     "integer")
    host = defaults.string("host")
    layout = _layout(_Reader(reader.get("layout", {}), _child(at, "layout"), problems,
                             {"sessions", "missions", "campaigns", "shared_components"}),
                     source, problems)
    parse_code_to_run(reader, problems)
    if {"code_to_run", "code_transfer"} <= set(reader.raw):
        problems.add(f"{source}: code_transfer is an earlier form of code_to_run; keep code_to_run")
    recipes = _parse_dataset_preparations(reader.get("dataset_preparations", {}),
                                         reader.at("dataset_preparations"), problems)
    fetched = reader.get(FETCHED_DIRECTORY)
    # `~` is the home directory of whoever runs naavik; `~name` would be read as a folder of the repository.
    if fetched is not None and (not isinstance(fetched, str) or not fetched.strip()
                                or (fetched.startswith("~") and not fetched.startswith("~/"))):
        problems.add(f"{source}.{FETCHED_DIRECTORY} must be a directory: an absolute one, one in the home "
                     f"directory ('~/...'), or one written from the repository's root (such as "
                     f"'hpc-results'); got {fetched!r}", kind=_INVALID, at=_location(at, FETCHED_DIRECTORY))
    problems.raise_if_any()
    return Project(
        mission_file_keys={key: reader.raw[key] for key in PROJECT_MISSION_FILE_KEYS
                           if key in reader.raw},
        run_defaults=RunDefaults(dict(resources), max_parallel, host),
        renamed=tuple(renamed),
        layout=layout,
        dataset_preparations=recipes,
        fetched_directory=fetched,
    )


#: The names a campaign's own folders take, which `shared_components` may not.
CAMPAIGN_FOLDERS = ("sessions", "missions")


def _layout(reader: _Reader, source: str, problems: Problems) -> Layout:
    folders = {}
    for key in ("sessions", "missions", "campaigns"):
        value = reader.get(key)
        if value is None:
            continue
        parts = value.split("/") if isinstance(value, str) else []
        if (not isinstance(value, str) or not value or value.startswith("/")
                or any(part in ("", "..") for part in parts) or parts[0] == ".git"):
            problems.add(f"{source}.layout.{key} must be a folder inside the repository (not "
                         f".git), written from its root with '/' (such as 'configs'); got {value!r}")
            continue
        folders[key] = "/".join(part for part in parts if part != ".") or "."
    # One folder name, used at the repository's root and in each campaign.
    name = reader.get("shared_components")
    if name is not None:
        if (not isinstance(name, str) or not name or "/" in name or name in (".", "..", ".git")
                or name in CAMPAIGN_FOLDERS):
            problems.add(f"{source}.layout.shared_components must be one folder name (no '/'; not "
                         f"{', '.join(CAMPAIGN_FOLDERS)}, which a campaign's own folders take); "
                         f"got {name!r}")
        else:
            folders["shared_components"] = name
    layout = Layout(**folders)
    if layout.shared_components == layout.campaigns:
        problems.add(f"{source}.layout.shared_components and layout.campaigns are both "
                     f"{layout.campaigns!r}: the repository's shared components and its "
                     "campaigns need folders of their own")
    return layout


def with_project(raw_mission: Any, project: Project, mission_source: str,
                 project_source: str) -> dict:
    """The mission file (current names) with the project file's keys added;
    a key in both is an error (one setting has one place)."""
    if not isinstance(raw_mission, Mapping):
        return raw_mission
    both = sorted(key for key in project.mission_file_keys if key in raw_mission)
    code = {"code_to_run", "code_transfer"}
    if not both and code & set(project.mission_file_keys) and code & set(raw_mission):
        both = sorted(code)
    if both:
        problems = Problems()
        problems.add(f"{mission_source} and its project file {project_source} both set "
                     f"{', '.join(both)}; keep each in one of them")
        problems.raise_if_any()
    return {**raw_mission, **project.mission_file_keys}


def parse_mission_file(raw: Any, source: str) -> MissionFile:
    """A mission file, in the current names (earlier ones are read too, and
    listed in `renamed`)."""
    from naavik.launcher.config.names import mission_file_from_earlier

    problems = Problems()
    raw, renamed, renaming_problems = mission_file_from_earlier(raw, source)
    for problem in renaming_problems:
        problems.add(problem)
    problems.raise_if_any()
    refused = {
        key: _PROFILE_KEY_MESSAGE
        for key in PROFILE_KEYS | {"profile", "account", "partition", "qos"}
    }
    # Locations are in the current names: a file written with earlier ones
    # gets none (they would point at keys it does not have).
    at = Location(source) if not renamed else source
    reader = _Reader(raw, at, problems, MISSION_FILE_KEYS, refused=refused)

    version = reader.get("format_version", required=True)
    if version is not None and version != 1:
        problems.add(f"{source}.format_version must be 1; got {version!r}",
                     kind=_INVALID, at=_location(at, "format_version"))
    name = reader.get("name", required=True)
    if name is not None and (problem := check_name(name, _child(at, "name"))):
        problems.add(problem)

    ref, strategy, url = parse_code_transfer(reader, source, at, problems)
    code_to_run = None
    if "code_to_run" in reader.raw:
        code_to_run = parse_code_to_run(reader, problems)
        if "code_transfer" in reader.raw:
            problems.add(f"{source}: code_transfer is an earlier form of code_to_run; keep code_to_run")
        if code_to_run is not None:
            ref, strategy, url = code_to_run.ref, code_to_run.strategy, code_to_run.url

    code = _Reader(reader.get("code", {}, required=True), _child(at, "code"),
                   problems, {"framework_from", "python_paths"})
    framework_from = code.choice("framework_from", tuple(FRAMEWORK_FROM), required=True)
    framework = FRAMEWORK_FROM.get(framework_from)
    paths = code.get("python_paths", required=True)
    code_paths: tuple[str, ...] = ()
    if paths is not None:
        if not isinstance(paths, list) or not paths or not all(
                isinstance(path, str) and path and not posixpath.isabs(path)
                and ".." not in posixpath.normpath(path).split("/")
                for path in paths
        ):
            problems.add(
                f"{source}.code.python_paths must be a non-empty list of relative "
                "paths inside the repository"
            )
        else:
            code_paths = tuple(posixpath.normpath(path) for path in paths)

    packages = _Reader(reader.get("python_packages", {}), _child(at, "python_packages"), problems,
                       {"requirements_file", "python_version", "conda_packages", TORCH_BUILDS})
    requirements = packages.string("requirements_file")
    torch_builds = _torch_builds(packages, requirements)
    conda_packages = packages.strings("conda_packages")
    missing = [key for key in ("requirements_file", "python_version") if key not in packages.raw]
    advice = ()
    if "python_packages" in reader.raw and missing:
        advice = (f"python_packages needs {' and '.join(missing)} from the next release on "
                  "(requirements_file and python_version are given together)",)
    python_pin = packages.get("python_version")
    if python_pin is not None:
        if isinstance(python_pin, (int, float)) and not isinstance(python_pin, bool):
            problems.add(
                f"{source}.python_packages.python_version must be a quoted string such as "
                f"\"3.13\" (YAML reads {python_pin!r} as a number)"
            )
            python_pin = None
        elif not isinstance(python_pin, str) or not re.match(
                r"\A\d+\.\d+(\.\d+)?\Z", python_pin):
            problems.add(
                f"{source}.python_packages.python_version must be X.Y or X.Y.Z; got "
                f"{python_pin!r}"
            )
            python_pin = None

    base_raw = reader.get("base", {}, required=True)
    base = _Reader(base_raw, _child(at, "base"), problems,
                   {"config_file", "session_index", "engine_options"})
    config = base.string("config_file", required=True)
    session_index_given = isinstance(base_raw, Mapping) and "session_index" in base_raw
    if base.positive_int("session_index", 0, minimum=0):
        problems.add(
            f"{source}.base.session_index: a config file is now one session, so there "
            "is no other session to pick; put that session in a file of its own and "
            "name it in base.config_file"
        )
    engine_options = base.strings("engine_options")

    sources = reader.get("data_sources", [])
    if not isinstance(sources, list):
        problems.add(f"{source}.data_sources must be a list")
        sources = []

    jobs_raw = reader.get("jobs", required=True)
    groups = list(parse_jobs(jobs_raw, source, at, problems)) if jobs_raw is not None else []

    after = _parse_after(reader.get("after"), _child(at, "after"), f"{source}.after", problems)

    problems.raise_if_any()
    return MissionFile(
        version=version,
        name=name,
        source_strategy=strategy,
        source_ref=ref,
        source_url=url,
        code_framework=framework,
        code_paths=code_paths,
        requirements=requirements,
        python_pin=python_pin,
        conda_packages=conda_packages,
        code_to_run=code_to_run,
        advice=advice,
        training_config=config,
        session_index_given=session_index_given,
        engine_options=engine_options,
        data_sources=tuple(sources),
        groups=tuple(groups),
        raw=dict(raw),
        description=reader.string("note"),
        renamed=tuple(renamed),
        after=after,
        torch_builds=torch_builds,
    )


def _torch_builds(packages: _Reader, default: str | None) -> dict[str, str]:
    """`python_packages.torch_builds`: torch build -> its requirements file."""
    raw = packages.get(TORCH_BUILDS, {})
    where = packages.at(TORCH_BUILDS)
    if not isinstance(raw, Mapping):
        packages._add(f"{where} must be a mapping of torch builds to requirements files, such as "
                      "{cu126: requirements/missions-cu126.txt}", _INVALID, TORCH_BUILDS)
        return {}
    files = _Reader(raw, where, packages.problems, set(raw))
    found: dict[str, str] = {}
    for build in raw:
        if problem := name_problem(build):
            files._add(f"{where}: each key {problem}", _INVALID, build)
            continue
        file = files.string(build, required=True)
        if file is None:
            continue
        if file == default or file in found.values():
            files._add(f"{where}.{build}: {file} is named twice; each torch build has a file of its own",
                       _INVALID, build)
            continue
        found[build] = file
    return found


def _parse_after(raw, at, where: str, problems) -> tuple[str, ...]:
    """`after`: a list of mission ids, each once."""
    from naavik.launcher.names import check_mission_id

    if raw is None:
        return ()
    if not isinstance(raw, list) or not raw:
        problems.add(f"{where} must be a non-empty list of mission ids (the missions this one runs after)",
                     kind=_INVALID, at=_location(at))
        return ()
    found = []
    for index, item in enumerate(raw):
        problem = check_mission_id(item, f"{where}[{index}]") if isinstance(item, str) else (
            f"{where}[{index}] must be a launch's ID; got {item!r}")
        if problem:
            problems.add(problem, kind=_INVALID, at=_location(at, Item(index)))
        elif item in found:
            problems.add(f"{where} names {item} twice", kind=_INVALID, at=_location(at, Item(index)))
        else:
            found.append(item)
    return tuple(found)


def parse_jobs(raw, source: str, at, problems: Problems) -> tuple[Group, ...]:
    """A mission file's `jobs` (`raw`; `at`: the file, where its problems
    are): each job's resources and recipes, as `parse_mission_file` reads
    them. By itself for what needs a mission's experiments and not the rest
    of it (a launch checked before it is compiled)."""
    if not isinstance(raw, Mapping) or not raw:
        problems.add(f"{source}.jobs must be a non-empty mapping")
        return ()
    groups = (_parse_group(name, job, _child(at, "jobs", name), problems) for name, job in raw.items())
    return tuple(group for group in groups if group is not None)


def _parse_group(name, raw, where, problems) -> Group | None:
    """One job (inside: a group) of a mission file."""
    if problem := check_name(name, f"{where} (job name)"):
        problems.add(problem)
    reader = _Reader(raw, where, problems,
                     {"per_experiment", "scheduler_options", "max_parallel_experiments",
                      "stop_grace_period", "recipes"})
    resources = parse_resources(reader.get("per_experiment", {}, required=True),
                                _child(where, "per_experiment"), problems)
    options = _scheduler_options(reader.get("scheduler_options"),
                                 _child(where, "scheduler_options"), problems)
    max_parallel = reader.positive_int("max_parallel_experiments")
    grace = reader.get("stop_grace_period", "120s")
    grace_seconds = parse_duration(grace)
    if grace_seconds is None:
        problems.add(f"{where}.stop_grace_period must be a duration such as 120s; got {grace!r}",
                     kind=_INVALID, at=_location(where, "stop_grace_period"))
    recipes_raw = reader.get("recipes", required=True)
    experiments = []
    if recipes_raw is not None:
        if not isinstance(recipes_raw, list) or not recipes_raw:
            problems.add(f"{where}.recipes must be a non-empty list",
                         kind=_INVALID, at=_location(where, "recipes"))
        else:
            seen = set()
            for index, recipe_raw in enumerate(recipes_raw):
                experiment = _parse_experiment(recipe_raw, _child(where, "recipes", Item(index)), problems)
                if experiment is None:
                    continue
                if experiment.name in seen:
                    problems.add(f"{where}: recipe name '{experiment.name}' is used twice")
                seen.add(experiment.name)
                experiments.append(experiment)
    if resources is None or grace_seconds is None:
        return None
    resources = Resources(**{**resources.__dict__, "scheduler_options": options})
    return Group(name, resources, max_parallel, grace_seconds, tuple(experiments))


def _parse_experiment(raw, where, problems) -> Experiment | None:
    """One recipe (inside: an experiment) of a job."""
    reader = _Reader(raw, where, problems,
                     {"name", "overrides", "vary", "selection_rules", "config_file", "config_files",
                      "from_mission"})
    name = reader.get("name", required=True)
    config = reader.string("config_file")
    configs = _config_files(reader.get("config_files"), _child(where, "config_files"), problems)
    if config is not None and reader.get("config_files") is not None:
        problems.add(f"{where}: config_file and config_files cannot both be given (config_file "
                     "names one session config, config_files several)")
    from_mission = None
    if reader.get("from_mission") is not None:
        from_mission = _parse_from_mission(reader.get("from_mission"), _child(where, "from_mission"), problems)
    if name is not None and (problem := check_name(name, _child(where, "name"))):
        problems.add(problem)
        name = None
    overrides = reader.get("overrides", [])
    matrix = reader.get("vary", [])
    for key, value, field_name in (
            ("overrides", overrides, "value"), ("vary", matrix, "values"),
    ):
        if not isinstance(value, list):
            problems.add(f"{where}.{key} must be a list")
            continue
        for index, item in enumerate(value):
            if not isinstance(item, Mapping):
                problems.add(f"{where}.{key}[{index}] must be a mapping")
                continue
            # An override sets a value or, with `remove: true`, removes the key
            # (with only `component`, its whole entry).
            fields = {"component", "path", field_name} | ({"remove"} if key == "overrides" else set())
            unknown = set(item) - fields
            if unknown:
                problems.add(
                    f"{where}.{key}[{index}]: unknown field(s) "
                    f"{', '.join(sorted(unknown))} (allowed: {', '.join(sorted(fields))})"
                )
            if key == "overrides" and "remove" in item:
                if item["remove"] is not True:
                    problems.add(f"{where}.{key}[{index}].remove must be true; leave it out "
                                 "to set a value")
                elif field_name in item:
                    problems.add(f"{where}.{key}[{index}]: give value or remove: true, not both")
                elif "path" not in item and "component" not in item:
                    problems.add(f"{where}.{key}[{index}]: remove needs a path, or a component "
                                 "to remove its whole entry")
            elif field_name not in item:
                problems.add(f"{where}.{key}[{index}].{field_name} is required")
            elif field_name == "values" and (
                    not isinstance(item["values"], list) or not item["values"]
            ):
                problems.add(
                    f"{where}.{key}[{index}].values must be a non-empty list"
                )
    rules = EVERY_COMBINATION
    if "selection_rules" in reader.raw:
        rules = read_selection_rules(reader.get("selection_rules"), matrix, _child(where, "selection_rules"), problems)
    if name is None or not isinstance(overrides, list) or not isinstance(matrix, list):
        return None
    return Experiment(name, tuple(overrides), tuple(matrix), config, from_mission, configs, rules)


def _config_files(raw, where, problems) -> tuple[str, ...]:
    """A recipe's `config_files`: two or more distinct repository paths."""
    if raw is None:
        return ()
    if (not isinstance(raw, list) or len(raw) < 2
            or not all(isinstance(path, str) and path for path in raw)):
        problems.add(f"{where} must be a list of two or more session config paths "
                     "(for one, use config_file)")
        return ()
    if len(set(raw)) != len(raw):
        twice = sorted({path for path in raw if raw.count(path) > 1})
        problems.add(f"{where} names {', '.join(twice)} more than once")
        return ()
    return tuple(raw)


def _iterations(raw: list, where, problems) -> tuple[int, ...] | None:
    """`from_mission.checkpoint` as a list of iterations, in increasing order."""
    at = where if isinstance(where, Location) else None
    if not raw or not all(isinstance(item, int) and not isinstance(item, bool) and item >= 0 for item in raw):
        problems.add(f"{where} must be latest, all, or a non-empty list of iterations "
                     "(whole numbers, such as [1000, 2000])", kind=_INVALID, at=at)
        return None
    if len(set(raw)) != len(raw):
        problems.add(f"{where} names an iteration twice", kind=_INVALID, at=at)
        return None
    return tuple(sorted(raw))


def _checkpoint_rule(raw: Mapping, where, problems) -> CheckpointRule | None:
    """`from_mission.checkpoint` as a rule: whole numbers, `multiple_of` and
    `latest` at least 1, `at_least` and `at_most` at least 0 and in order,
    one part at least."""
    before = len(problems)
    reader = _Reader(raw, where, problems, frozenset(CHECKPOINT_RULE_PARTS))
    parts = {part: reader.positive_int(part, minimum=0 if part.startswith("at_") else 1)
             for part in CHECKPOINT_RULE_PARTS}
    at = where if isinstance(where, Location) else None
    # A part given as null reads as not given: a rule of nulls would choose every checkpoint.
    if all(value is None for value in parts.values()):
        problems.add(f"{where} as a rule gives one of {', '.join(CHECKPOINT_RULE_PARTS)} at least "
                     "(such as {multiple_of: 1000})", kind=_INVALID, at=at)
    elif parts["at_least"] is not None and parts["at_most"] is not None and parts["at_least"] > parts["at_most"]:
        problems.add(f"{where}: at_least {parts['at_least']} is more than at_most {parts['at_most']}, "
                     "so no checkpoint could match", kind=_INVALID, at=at)
    return None if len(problems) != before else CheckpointRule(**parts)


def parse_checkpoint_rule(raw: Any, where: str = "from_mission.checkpoint") -> CheckpointRule:
    """`raw` read as a `from_mission.checkpoint` rule, exactly as a mission
    file's is; PlanError naming every problem with it."""
    problems = Problems()
    rule = _checkpoint_rule(raw, where, problems) if isinstance(raw, Mapping) else None
    if not isinstance(raw, Mapping):
        problems.add(f"{where} as a rule must map some of {', '.join(CHECKPOINT_RULE_PARTS)} "
                     "to whole numbers", kind=_INVALID)
    problems.raise_if_any()
    return rule


def _parse_from_mission(raw, where, problems) -> FromMission | None:
    """A recipe's `from_mission` (its checkpoints are listed when compiling)."""
    from naavik.launcher.names import check_mission_id

    if raw is not None and not isinstance(raw, Mapping):
        problems.add(f"{where} must be a mapping with id (and experiments, checkpoint, into)")
        return None
    reader = _Reader(raw, where, problems, FROM_MISSION_KEYS)
    mission_id = reader.get("id", required=True)
    if mission_id is not None and (problem := check_mission_id(mission_id, _child(where, "id"))):
        problems.add(problem)
        mission_id = None
    patterns = reader.get("experiments", [])
    if not isinstance(patterns, list) or not all(isinstance(p, str) and p for p in patterns):
        problems.add(f"{where}.experiments must be a list of experiment names or globs "
                     "(such as short/*); leave it out for all of them")
        patterns = None
    elif len(set(patterns)) != len(patterns):
        problems.add(f"{where}.experiments names an experiment or glob twice")
    if isinstance(reader.get("checkpoint", "latest"), list):
        checkpoint = _iterations(reader.get("checkpoint"), _child(where, "checkpoint"), problems)
    elif isinstance(reader.get("checkpoint"), Mapping):
        checkpoint = _checkpoint_rule(reader.get("checkpoint"), _child(where, "checkpoint"), problems)
    else:
        checkpoint = reader.choice("checkpoint", CHECKPOINT_CHOICES, "latest")
    into = reader.get("into", DEFAULT_CHECKPOINT_INTO)
    if not isinstance(into, Mapping):
        problems.add(f"{where}.into must be an address {{component?, path}}")
        into = None
    elif set(into) - {"component", "path"}:
        problems.add(f"{where}.into: unknown field(s) "
                     f"{', '.join(sorted(set(into) - {'component', 'path'}))} (allowed: component, path)")
        into = None
    if mission_id is None or patterns is None or checkpoint is None or into is None:
        return None
    return FromMission(mission_id, tuple(patterns), checkpoint, dict(into))


# The earlier names (the mission file was called the manifest, a word a
# checkpoint's `manifest.json` already used), kept for code that imports them.
Manifest = MissionFile
parse_manifest = parse_mission_file
MANIFEST_KEYS = MISSION_FILE_KEYS


def __getattr__(name):
    # `SlurmSettings` lives with the Slurm dialect; kept importable from here.
    if name == "SlurmSettings":
        from naavik.hpc.slurm import SlurmSettings

        return SlurmSettings
    raise AttributeError(name)
