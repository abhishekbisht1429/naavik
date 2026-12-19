"""`naavik migrate-settings`: the hosts file, this repository's project file
and its mission files, as their current forms.

Only what keeps the meaning of a file is changed by itself. What cannot be
said the same way in the current form is left as it is and listed
(`Pending`), with what each choice would change; a choice is made by its id.
The hosts file is shared by every project of its owner, so a key of it that
a project's key replaces is never removed unless chosen.

Files are written as settings are changed (`actions.settings`): comments
kept, read back, and only if the file is still the one that was read."""

from __future__ import annotations

from collections.abc import Mapping
from dataclasses import dataclass, field, replace
from pathlib import Path
from typing import Any

import yaml

from naavik.launcher.actions.settings import SettingsPlan, _copied, _planned, _read
from naavik.launcher.config.hosts_file import read_hosts_file
from naavik.launcher.config.names import (
    EarlierForm,
    host_entry_from_earlier,
    hosts_file_from_earlier,
    mission_file_from_earlier,
    project_file_from_earlier,
)
from naavik.launcher.config.schema import (
    DEFAULT_SNAPSHOT_LIMIT,
    PROJECT_FILE,
    earlier_code_transfer,
    parse_profiles,
    parse_project,
    parse_size,
)
from naavik.launcher.errors import HpcError

_ALLOCATION = ("walltime", "cpus", "memory")


@dataclass(frozen=True)
class Pending:
    """A setting left in its earlier form: `--choose ID=VALUE` settles it."""

    id: str
    why: str
    #: (value, what choosing it changes).
    choices: tuple[tuple[str, str], ...]


@dataclass
class Migration:
    plans: list[SettingsPlan] = field(default_factory=list)
    pending: list[Pending] = field(default_factory=list)
    #: What was dropped because it had no effect, and what could not be read.
    notes: list[str] = field(default_factory=list)


class _Choices:
    def __init__(self, given: Mapping[str, Any], migration: Migration) -> None:
        self.given, self.migration, self.used = dict(given), migration, set()

    def settle(self, identity: str, why: str, choices: tuple[tuple[str, str], ...], *, free: bool = False) -> Any:
        """The value chosen for `identity`; None (and it is pending) when
        none is. `free`: any value, the choices only describe it."""
        self.used.add(identity)
        if identity in self.given:
            value = self.given[identity]
            if not free and value not in [name for name, _ in choices]:
                raise HpcError(f"--choose {identity}: must be one of {', '.join(name for name, _ in choices)}; "
                               f"got {value!r}")
            return value
        self.migration.pending.append(Pending(identity, why, choices))
        return None


def plan_migration(hosts_file: Path | None, root: Path | None, choices: Mapping[str, Any]) -> Migration:
    """What migrating the hosts file and the repository at `root` (each None:
    there is none) would write, with `choices` (id -> value) made."""
    migration = Migration()
    chosen = _Choices(choices, migration)
    move: list[list[str]] = []
    hosts: dict[str, tuple[str, str]] = {}
    default_host = None
    if hosts_file is not None:
        default_host = _migrate_hosts(hosts_file, chosen, migration, move, hosts)
    if root is not None:
        _migrate_repository(root, chosen, migration, move, hosts, default_host)
    elif move:
        raise HpcError("conda_packages can only be moved inside the repository of the project they go to")
    unknown = sorted(set(chosen.given) - chosen.used)
    if unknown:
        raise HpcError(f"--choose: nothing to choose is called {', '.join(unknown)}")
    return migration


# The hosts file --------------------------------------------------------------------


def _migrate_hosts(path: Path, chosen: _Choices, migration: Migration, move: list[list[str]],
                   hosts: dict[str, tuple[str, str]]) -> str | None:
    """`hosts`: filled with how each host takes the code where nothing else
    says it, and its untracked files limit. Returns the default host."""
    from naavik.launcher.scheduler import SCHEDULERS

    text, sha256, raw = _read(path, read_hosts_file)
    schedulers = tuple(SCHEDULERS)
    current, _, problems = hosts_file_from_earlier(raw, str(path), schedulers)
    if problems:
        raise HpcError("\n".join(problems))
    if not isinstance(current, Mapping) or not isinstance(current.get("hosts"), Mapping):
        raise HpcError(f"{path}: hosts must be a mapping")
    written = {**current, "hosts": {}}
    old_hosts = raw.get("hosts") or raw.get("targets") or raw.get("profiles")
    for name, entry in current["hosts"].items():
        old = old_hosts[name]
        try:
            before = parse_profiles(raw, name, str(path))
        except HpcError as error:
            migration.notes.append(f"host '{name}' is left as it is: {error}")
            written["hosts"][name] = old
            continue
        hosts[name] = ("working_tree" if before.host_worktree == "snapshot" else "commit",
                       entry.get("working_tree_untracked_limit", DEFAULT_SNAPSHOT_LIMIT))
        asked = set(chosen.used)
        new = _migrated_host(name, old, entry, schedulers, chosen, move, path)
        # Dropped by the translation: they have no effect.
        migration.notes += [f"host '{name}': {item}" for item in before.renamed if "nothing (it" in item]
        written["hosts"][name] = new
        if not (chosen.used - asked) & set(chosen.given):
            after = parse_profiles({"hosts": {name: new}}, name, str(path))
            if _meaning(before) != _meaning(after):
                raise HpcError(f"host '{name}' of {path} would not mean the same; change it by hand")
    _plan(migration, path, text, sha256, raw, written, lambda read: [
        parse_profiles(read, name, str(path)) for name in hosts])
    return current.get("default_host")


def _meaning(profile):
    return replace(profile, renamed=(), host_worktree=None)


def _migrated_host(name: str, old: Mapping, current: Mapping, schedulers, chosen: _Choices,
                   move: list[list[str]], path: Path) -> dict:
    named = host_entry_from_earlier(old, f"{path}:hosts.{name}", schedulers, nested=False)[0]
    new = {key: value for key, value in named.items()
           if key not in ("directories", "data_preparation", "environment_build")}
    for key in ("scheduler", "missions_directory", "datasets_directory"):
        if key in current:
            new[key] = current[key]
    preparation = current.get("data_preparation_runs_on")
    if "data_preparation" in named and _partial(preparation):
        preparation = _whole(preparation, f"{name}:data_preparation_runs_on", chosen)
        if preparation is None:
            new["data_preparation"] = named["data_preparation"]
    if preparation is not None:
        new["data_preparation_runs_on"] = preparation
    environment = _migrated_environment(name, current.get("python_environment"), chosen, move)
    if environment is not None:
        new["python_environment"] = environment
        if "shell_commands_before" in current:
            new["shell_commands_before"] = current["shell_commands_before"]
            if not new["shell_commands_before"]:
                del new["shell_commands_before"]
    else:
        directories = named.get("directories") or {}
        if "python_environments" in directories:
            new["directories"] = {"python_environments": directories["python_environments"]}
        if "environment_build" in named:
            new["environment_build"] = named["environment_build"]
    _drop_code_keys(name, named, new, chosen)
    return new


def _drop_code_keys(name: str, named: Mapping, new: dict, chosen: _Choices) -> None:
    code, limit = named.get("run_code_from"), named.get("working_tree_untracked_limit")
    default = limit is None or parse_size(limit) == parse_size(DEFAULT_SNAPSHOT_LIMIT)
    if code in (None, "commit"):
        new.pop("run_code_from", None)
        if default:
            new.pop("working_tree_untracked_limit", None)
        elif chosen.settle(f"{name}:working_tree_untracked_limit",
                           f"host '{name}' lets a snapshot take untracked files up to {limit}; code_to_run "
                           "says it now", (("drop", f"--code-from working_tree takes up to {DEFAULT_SNAPSHOT_LIMIT}, "
                                            "in every project that does not say otherwise"),)):
            new.pop("working_tree_untracked_limit")
    elif chosen.settle(f"{name}:run_code_from",
                       f"host '{name}' runs the working tree (run_code_from); code_to_run in {PROJECT_FILE} says it "
                       "now, and other projects may use this host",
                       (("drop", f"projects without code_to_run go from the working tree to the commit on '{name}'"),)):
        new.pop("run_code_from")
        new.pop("working_tree_untracked_limit", None)


def _partial(step: Any) -> bool:
    return isinstance(step, Mapping) and isinstance(step.get("compute_node"), EarlierForm)


def _whole(step: Mapping, identity: str, chosen: _Choices) -> dict | None:
    """A step whose earlier allocation left some limits out (no limit)."""
    given = dict(step["compute_node"])
    missing = [key for key in _ALLOCATION if given.get(key) is None]
    value = chosen.settle(identity, f"its allocation has no {', '.join(missing)} (no limit), which the current "
                          "form cannot say", (("{walltime: \"01:00:00\", cpus: 4, memory: 16G}",
                                               f"limits {', '.join(missing)} to the values given"),), free=True)
    if value is None:
        return None
    if not isinstance(value, Mapping) or set(value) - {*_ALLOCATION, "gpus"}:
        raise HpcError(f"--choose {identity}: must be a mapping of walltime, cpus, memory (and gpus)")
    whole = {**{key: item for key, item in given.items() if item is not None}, **value}
    if any(whole.get(key) is None for key in _ALLOCATION):
        raise HpcError(f"--choose {identity}: must give {', '.join(missing)}")
    return {"compute_node": whole}


def _migrated_environment(name: str, environment: Any, chosen: _Choices, move: list[list[str]]) -> dict | None:
    """The current form; None when a choice about it is not made (it stays
    as it was) or there is none."""
    if not isinstance(environment, Mapping) or len(environment) != 1:
        return None
    ((kind, held),) = environment.items()
    if not isinstance(held, EarlierForm):
        return dict(environment)
    held, settled, identity = dict(held), True, f"{name}:python_environment"
    if kind == "existing" and held.get("path") == "current":
        path = chosen.settle(identity, f"host '{name}' uses the environment of whatever interpreter runs naavik",
                             (("/absolute/path", "that environment is used, whichever naavik launches"),), free=True)
        settled, held["path"] = path is not None, path
    if kind == "conda" and "interpreter_from" in held:
        source = held.pop("interpreter_from")
        settled &= chosen.settle(identity, f"host '{name}': a conda environment whose Python comes from {source}", ((
            "convert", "conda installs its own Python; environments are built again once"),)) is not None
    if kind == "venv" and held.get("base_python") == "conda":
        settled &= chosen.settle(identity, f"host '{name}': a venv whose Python conda installs", ((
            "uv", "uv installs its Python; environments are built again once"),)) is not None
        held["base_python"] = "uv"
    if kind == "venv" and "bootstrap_interpreter" in held:
        value = chosen.settle(identity, f"host '{name}': a venv of uv's Python with a bootstrap_interpreter", (
            ("drop", "the building itself runs with the Python naavik's setup makes"),
            ("on_host", "that interpreter becomes the environment's Python; its identity must be added "
             "(naavik show-site-interpreter)")))
        interpreter, settled = held.pop("bootstrap_interpreter"), settled and value is not None
        if value == "on_host":
            held["base_python"] = {"on_host": {"interpreter": interpreter}}
    if kind == "venv" and "activate_with_conda_run" in held and held.pop("activate_with_conda_run"):
        settled &= chosen.settle(f"{name}:activate_with_conda_run", f"host '{name}': a venv cannot be activated with "
                                 "conda run", (("drop", "launches are no longer refused for it"),)) is not None
    if "conda_packages" in held:
        packages = held.pop("conda_packages")
        if packages:
            value = chosen.settle(f"{name}:conda_packages", f"host '{name}' lists {', '.join(packages)}; what a project "
                                  f"installs is python_packages.conda_packages in {PROJECT_FILE} now, and other "
                                  "projects may use this host", (
                ("move", "this project lists them; other projects on this host no longer get them"),
                ("drop", "projects on this host no longer get them")))
            settled &= value is not None
            if value == "move":
                move.append(list(packages))
    if _partial(held.get("build_on")):
        held["build_on"] = _whole(held["build_on"], f"{name}:build_on", chosen)
        settled &= held["build_on"] is not None
    if kind != "existing" and "directory" not in held:
        value = chosen.settle(f"{name}:directory", f"host '{name}' does not say where environments are built",
                              (("/absolute/path", "they are built there"),), free=True)
        settled, held["directory"] = settled and value is not None, value
    return {kind: held} if settled else None


# The repository's files ------------------------------------------------------------


def _migrate_repository(root: Path, chosen: _Choices, migration: Migration, move: list[list[str]],
                        hosts: Mapping[str, tuple[str, str]], default_host: str | None) -> None:
    from naavik.launcher.actions.missions import mission_files

    files = [(Path(root) / PROJECT_FILE, PROJECT_FILE, project_file_from_earlier)]
    files += [(Path(root) / path, path, mission_file_from_earlier) for path in mission_files(root)]
    for path, name, from_earlier in files:
        if not path.is_file():
            if name == PROJECT_FILE and move:
                raise HpcError(f"conda_packages cannot be moved: the repository has no {PROJECT_FILE}")
            continue
        try:
            text, sha256, raw = _read(path)
        except HpcError as error:
            migration.notes.append(f"{name} is left as it is: {error}")
            continue
        new, _, problems = from_earlier(raw, name)
        if problems or not isinstance(new, Mapping):
            migration.notes.append(f"{name} is left as it is: {'; '.join(problems) or 'not a mapping'}")
            continue
        new = _copied(new)
        try:
            transfer = earlier_code_transfer(new, name) if "code_transfer" in new else None
        except HpcError as error:
            migration.notes.append(f"{name} is left as it is: {error}")
            continue
        _migrate_code(name, new, transfer, chosen, hosts)
        _migrate_packages(name, new, chosen)
        if name == PROJECT_FILE:
            _migrate_quick_run(new, chosen, default_host)
            _migrate_data_sources(new, chosen)
            if move:
                _move_packages(new, move)
        _plan(migration, path, text, sha256, raw, new,
              (lambda read: parse_project(read, PROJECT_FILE)) if name == PROJECT_FILE else (lambda read: None))


def _migrate_code(name: str, new: dict, transfer, chosen: _Choices, hosts: Mapping[str, tuple[str, str]]) -> None:
    if "code_to_run" in new:
        return
    working_tree = sorted(host for host, (code, _) in hosts.items() if code == "working_tree")
    if transfer is None and (not working_tree or name != PROJECT_FILE):
        return
    ref, url = transfer if transfer is not None else ("HEAD", None)
    commit = {"commit": {"ref": ref, "transfer": "git_bundle" if url is None else {"git_clone": {"url": url}}}}
    value = "commit"
    if working_tree:
        effects = []
        for choice in ("commit", "working_tree"):
            changes = [f"{host}: {code} -> {choice}" for host, (code, _) in sorted(hosts.items()) if code != choice]
            effects.append((choice, "; ".join(changes) or "no host changes"))
        value = chosen.settle(f"{name}:code_to_run", f"host(s) {', '.join(working_tree)} run the working tree; a "
                              "project's code_to_run holds on every host", tuple(effects))
        if value is None:
            return
    new.pop("code_transfer", None)
    limits = {hosts[host][1] for host in working_tree}
    new["code_to_run"] = commit if value == "commit" else {
        "working_tree": {"untracked_limit": limits.pop() if len(limits) == 1 else DEFAULT_SNAPSHOT_LIMIT}}


def _migrate_packages(name: str, new: dict, chosen: _Choices) -> None:
    packages = new.get("python_packages")
    if not isinstance(packages, dict):
        return
    for key in ("requirements_file", "python_version"):
        if key not in packages:
            value = chosen.settle(f"{name}:{key}", f"python_packages of {name} has no {key}, which the next release "
                                  "needs", (("VALUE", "it is used where a host builds an environment"),), free=True)
            if value is not None:
                packages[key] = str(value)


def _migrate_quick_run(new: dict, chosen: _Choices, default_host: str | None) -> None:
    quick = new.get("quick_run_defaults")
    if not isinstance(quick, dict):
        return
    quick.pop("max_parallel_experiments", None)           # a session is one experiment
    if quick.get("per_experiment"):
        if chosen.settle(f"{PROJECT_FILE}:per_experiment", "quick_run_defaults.per_experiment limits sessions launched "
                         "directly", (("drop", "a session gets the whole GPU pool of a builtin host, with no limits; on "
                                       "Slurm it needs a mission file"),)):
            quick.pop("per_experiment")
    else:
        quick.pop("per_experiment", None)
    if "host" in quick and quick["host"] == default_host:
        quick.pop("host")
    elif "host" in quick and chosen.settle(
            f"{PROJECT_FILE}:host", f"quick_run_defaults.host is {quick['host']}", (
                ("drop", "sessions are launched on --host, else the hosts file's default_host"),)):
        quick.pop("host")
    if not quick:
        del new["quick_run_defaults"]


def _migrate_data_sources(new: dict, chosen: _Choices) -> None:
    for item in new.get("data_sources") or ():
        on_host = item.get("already_on_host") if isinstance(item, dict) else None
        if isinstance(on_host, dict) and "path" in on_host and chosen.settle(
                f"{PROJECT_FILE}:data_sources.{item.get('name')}.path",
                f"{PROJECT_FILE} says where a host has '{item.get('name')}': {on_host['path']}", (
                    ("drop", "each host's local_to_host_paths says where it is"),)):
            on_host.pop("path")


def _move_packages(new: dict, move: list[list[str]]) -> None:
    packages = new.get("python_packages")
    if not isinstance(packages, dict):
        raise HpcError(f"conda_packages cannot be moved: {PROJECT_FILE} has no python_packages (a mission file's own "
                       "python_packages takes them by hand)")
    if any(item != move[0] for item in move) or packages.get("conda_packages", move[0]) != move[0]:
        raise HpcError("conda_packages cannot be moved: they are not the same list everywhere")
    packages["conda_packages"] = move[0]


# Writing -----------------------------------------------------------------------------


def _plan(migration: Migration, path: Path, text: str, sha256: str, raw: Any, new: Mapping, check) -> None:
    edits = list(_edits((), raw, _copied(new)))
    if edits:
        # What goes is taken out first, so an emptied place can be set again.
        edits.sort(key=lambda edit: not edit[2])
        migration.plans.append(_planned(path, text, sha256, raw, edits, check))


def _edits(place: tuple, old: Any, new: Any):
    for key in old:
        if key not in new:
            yield (*place, key), None, True
    for key, value in new.items():
        if key not in old:
            yield (*place, key), value, False
        elif old[key] != value:
            if isinstance(old[key], Mapping) and isinstance(value, Mapping) and value:
                yield from _edits((*place, key), old[key], value)
            else:
                yield (*place, key), value, False
