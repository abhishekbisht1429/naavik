"""Earlier names of naavik's settings, and the current ones.

The hosts file (`hosts.yaml`) was the target file and, before that, the
profile file (`hpc.yaml`); its keys were renamed so each says what it holds
(`.context/plan-naming.md`). A file written with the earlier names is still
read: `host_entry_from_earlier` turns one entry into the current names and
says what it renamed, so the caller can warn once, listing each
`old -> new` for the user to rename by hand.

Both a name and its earlier name in one place is an error: one setting has
one key.
"""

from __future__ import annotations

from collections.abc import Mapping
from typing import Any


class EarlierForm(dict):
    """A mapping made from an earlier form of it, which may hold what only
    that form can say (an allocation's left out key means no limit; a conda
    environment whose bootstrap comes from uv...): the parser reads those
    keys here and nowhere else, so such a file means what it always did."""


def scheduler_kinds() -> dict[str, str]:
    """Scheduler kinds as the hosts file names them -> the scheduler's id in
    plans and receipts (kept: missions already written name it). Hosts files
    from before named a scheduler by its id. Each scheduler's bundle says."""
    from naavik.launcher.scheduler import SCHEDULERS

    return {SCHEDULERS[name].hosts_file_kind: name for name in SCHEDULERS}


def _bundle_of_kind(kind: str):
    from naavik.launcher.scheduler import SCHEDULERS

    name = scheduler_kinds().get(kind)
    return SCHEDULERS[name] if name is not None else None

_DIRECTORIES = {"batches": "missions", "envs": "python_environments", "data": "datasets"}
_SHELL_PHASES = {"common": "everything", "setup": "environment_build",
                 "prepare": "data_preparation", "task": "experiments"}
_PYTHON_ENVIRONMENT = {"existing": "use_existing", "python_source": "interpreter_from",
                       "site_python_identity": "site_interpreter", "backend": "kind",
                       "conda_packages": "conda_packages", "conda_run": "activate_with_conda_run",
                       "bootstrap_python": "bootstrap_interpreter"}
_LOCATIONS = {"job": "compute_node", "login": "login_node"}
_CODE_FROM = {"commit": "commit", "snapshot": "working_tree"}
_DELIVERY = {"fetch": "download_on_host", "upload": "copy_from_here", "present": "already_on_host"}
#: Top-level keys that keep their meaning under a new name.
_PLAIN = {"path_map": "local_to_host_paths", "upload_limit": "confirm_uploads_over",
          "snapshot_limit": "working_tree_untracked_limit"}


class _Renaming:
    def __init__(self, where: str):
        self.where = where
        self.renamed: list[str] = []
        self.problems: list[str] = []

    def note(self, old: str, new: str) -> None:
        self.renamed.append(f"{old} -> {new}")

    def clash(self, entry: Mapping, old: str, new: str) -> bool:
        if old in entry and new in entry:
            self.problems.append(f"{self.where}: {old} and {new} are the same setting "
                                 f"({new} is its current name); keep {new}")
            return True
        return False


def _renamed_keys(value: Any, names: Mapping, renaming: _Renaming, prefix: str) -> Any:
    """`value` (a mapping) with its keys renamed by `names`; other keys kept
    (the parser reports what it does not know)."""
    if not isinstance(value, Mapping):
        return value
    result = {}
    for key, item in value.items():
        new = names.get(key, key)
        if new != key:
            if new in value:
                renaming.problems.append(f"{renaming.where}.{prefix}: {key} and {new} are the "
                                         f"same setting; keep {new}")
                continue
            renaming.note(f"{prefix}.{key}", f"{prefix}.{new}")
        result[new] = item
    return result


def _renamed_value(value: Any, values: Mapping, renaming: _Renaming, what: str) -> Any:
    if isinstance(value, str) and value in values and values[value] != value:
        renaming.note(f"{what}: {value}", f"{what}: {values[value]}")
        return values[value]
    return value


def kind_of(scheduler_id: str) -> str:
    """The hosts file's name for a scheduler (its id elsewhere)."""
    return {value: key for key, value in scheduler_kinds().items()}.get(scheduler_id, scheduler_id)


def scheduler_id(kind: str) -> str:
    """The scheduler id of a hosts file's `scheduler.kind`."""
    return scheduler_kinds().get(kind, kind)


def host_entry_from_earlier(entry: Any, where: str, schedulers=(), *,
                            nested: bool = True) -> tuple[Any, list[str], list[str]]:
    """(the entry with current names, what was renamed, problems). An entry
    already in the current names comes back unchanged. `schedulers`: the
    registered scheduler ids (their settings sections had their names).
    `nested=False`: only the names, not the forms `_nested_forms` changes."""
    if not isinstance(entry, Mapping):
        return entry, [], []
    renaming = _Renaming(where)
    entry = dict(entry)

    # How the host is reached: now one key.
    if "ssh_host" in entry and "local" in entry:
        renaming.problems.append(f"{where}: set either ssh_host or local, not both "
                                 "(both are now `connection`)")
    elif not renaming.clash(entry, "ssh_host", "connection") and "ssh_host" in entry:
        renaming.note("ssh_host", "connection: {ssh: ...}")
        entry["connection"] = {"ssh": entry.pop("ssh_host")}
    elif not renaming.clash(entry, "local", "connection") and "local" in entry:
        renaming.note("local: true", "connection: local")
        value = entry.pop("local")
        entry["connection"] = "local" if value is True else {"local": value}

    # The scheduler and its settings: now one mapping with a `kind`.
    earlier = {name: kind for kind, name in scheduler_kinds().items()}
    sections = {name for name in (*schedulers, *earlier) if name in entry}
    scheduler = entry.get("scheduler")
    if isinstance(scheduler, str):
        kind = earlier.get(scheduler, scheduler)
        renaming.note(f"scheduler: {scheduler} + {scheduler}: {{...}}",
                      f"scheduler: {{kind: {kind}, ...}}")
        settings = entry.pop(scheduler, None) if scheduler in sections else None
        merged: dict = {"kind": kind}
        if settings is not None and not isinstance(settings, Mapping):
            renaming.problems.append(f"{where}.{scheduler} must be a mapping")
        elif settings:
            merged.update(_scheduler_settings(kind, settings, renaming))
        entry["scheduler"] = merged
        sections.discard(scheduler)
    for other in sorted(sections):
        current = entry["scheduler"].get("kind") if isinstance(entry.get("scheduler"), Mapping) \
            else entry.get("scheduler")
        renaming.problems.append(f"{where}.{other}: settings for scheduler '{other}', "
                                 f"but the host uses '{current}'")
        entry.pop(other)

    for old, new, names in (("roots", "directories", _DIRECTORIES),
                            ("hooks", "shell_commands_before", _SHELL_PHASES),
                            ("env", "python_environment", _PYTHON_ENVIRONMENT)):
        if not renaming.clash(entry, old, new) and old in entry:
            renaming.note(old, new)
            entry[new] = _renamed_keys(entry.pop(old), names, renaming, new)

    # Where the environment is built and the data prepared, and with what.
    for location, step in (("setup_location", "environment_build"),
                           ("prepare_location", "data_preparation")):
        if location in entry:
            step_entry = dict(entry.get(step) or {})
            if "on" in step_entry:
                renaming.problems.append(f"{where}: {location} and {step}.on are the same "
                                         f"setting; keep {step}.on")
                continue
            renaming.note(location, f"{step}.on")
            value = entry.pop(location)
            step_entry["on"] = _LOCATIONS.get(value, value)
            entry[step] = step_entry
    if "setup_resources" in entry:
        build = dict(entry.get("environment_build") or {})
        if "allocation" in build:
            renaming.problems.append(f"{where}: setup_resources and environment_build."
                                     "allocation are the same setting; keep the second")
        else:
            allocation = entry.pop("setup_resources")
            renaming.note("setup_resources", "environment_build.allocation")
            build["allocation"] = allocation
            entry["environment_build"] = build
            # Data steps used the environment build's resources before.
            preparation = dict(entry.get("data_preparation") or {})
            preparation.setdefault("allocation", allocation)
            entry["data_preparation"] = preparation

    for old, new in _PLAIN.items():
        if not renaming.clash(entry, old, new) and old in entry:
            renaming.note(old, new)
            entry[new] = entry.pop(old)
    if not renaming.clash(entry, "worktree", "run_code_from") and "worktree" in entry:
        renaming.note("worktree", "run_code_from")
        value = entry.pop("worktree")
        entry["run_code_from"] = _CODE_FROM.get(value, value)
    if not renaming.clash(entry, "data_modes", "dataset_delivery") and "data_modes" in entry:
        renaming.note("data_modes", "dataset_delivery")
        modes = entry.pop("data_modes")
        entry["dataset_delivery"] = ({key: _DELIVERY.get(value, value) for key, value in modes.items()}
                                     if isinstance(modes, Mapping) else modes)
    if nested:
        _nested_forms(entry, renaming)
    return entry, renaming.renamed, renaming.problems


#: The keys of `python_environment` before it named one choice
#: (`existing`, `venv` or `conda`) holding its own keys.
_FLAT_PYTHON_ENVIRONMENT = frozenset({
    "kind", "interpreter_from", "site_interpreter", "use_existing", "conda_packages",
    "activate_with_conda_run", "bootstrap_interpreter"})
_PYTHON_CHOICES = ("existing", "venv", "conda")
_ALLOCATION = ("walltime", "cpus", "memory")


def _nested_forms(entry: dict, renaming: _Renaming) -> None:
    """The forms in which one key decided what its neighbours mean, as the
    current ones, where a choice holds its own options (in place)."""
    _scheduler_choice(entry, renaming)
    directories = entry.pop("directories", None)
    if directories is not None and not isinstance(directories, Mapping):
        renaming.problems.append(f"{renaming.where}.directories must be a mapping")
        directories = {}
    directories = dict(directories or {})
    for old, new in (("missions", "missions_directory"), ("datasets", "datasets_directory")):
        if old in directories:
            value = directories.pop(old)
            if new in entry:
                renaming.problems.append(f"{renaming.where}: directories.{old} and {new} are the same "
                                         f"setting; keep {new}")
                continue
            renaming.note(f"directories.{old}", new)
            entry[new] = value
    environments = directories.pop("python_environments", None)
    for key in sorted(map(str, directories)):
        renaming.problems.append(f"{renaming.where}.directories: unknown field '{key}'")
    _python_choice(entry, environments, renaming)
    if "data_preparation" in entry:
        value = entry.pop("data_preparation")
        if "data_preparation_runs_on" in entry:
            renaming.problems.append(f"{renaming.where}: data_preparation and data_preparation_runs_on are "
                                     "the same setting; keep data_preparation_runs_on")
        else:
            renaming.note("data_preparation", "data_preparation_runs_on")
            entry["data_preparation_runs_on"] = _step_choice(value, f"{renaming.where}.data_preparation", renaming)
    for key in ("run_code_from", "working_tree_untracked_limit"):
        if key in entry:
            renaming.note(key, "code_to_run in naavik-project.yaml (used where neither the mission nor "
                               "the project says it)")


def _scheduler_choice(entry: dict, renaming: _Renaming) -> None:
    scheduler = entry.get("scheduler")
    if isinstance(scheduler, Mapping) and "kind" in scheduler:
        settings = {key: value for key, value in scheduler.items() if key != "kind"}
        kind = scheduler["kind"]
        renaming.note(f"scheduler: {{kind: {kind}, ...}}", f"scheduler: {{{kind}: {{...}}}}")
        entry["scheduler"] = {kind: settings}


def _step_choice(value: Any, where: str, renaming: _Renaming) -> Any:
    """`{on, allocation}` as `login_node` or `{compute_node: {...}}`."""
    if not isinstance(value, Mapping):
        renaming.problems.append(f"{where} must be a mapping")
        return None
    for key in value:
        if key not in ("on", "allocation"):
            renaming.problems.append(f"{where}: unknown field '{key}' (allowed: allocation, on)")
    place = value.get("on", "compute_node")
    if place not in ("compute_node", "login_node"):
        renaming.problems.append(f"{where}.on must be one of compute_node, login_node; got {place!r}")
        return None
    allocation = value.get("allocation")
    if allocation is not None and not isinstance(allocation, Mapping):
        renaming.problems.append(f"{where}.allocation must be a mapping")
        return None
    if place == "login_node":
        return "login_node"
    if allocation is None:
        return {"compute_node": {}}
    whole = all(allocation.get(key) is not None for key in _ALLOCATION)
    return {"compute_node": dict(allocation) if whole else EarlierForm(allocation)}


def _python_choice(entry: dict, environments: Any, renaming: _Renaming) -> None:
    """`python_environment` as one choice, with what was said about it
    elsewhere (`directories.python_environments`, `environment_build`,
    `shell_commands_before.environment_build`) inside it."""
    where = f"{renaming.where}.python_environment"
    environment = entry.get("python_environment")
    shell = entry.get("shell_commands_before")
    satellites = (environments is not None or "environment_build" in entry
                  or (isinstance(shell, Mapping) and "environment_build" in shell))
    if environment is None and "python_environment" not in entry:
        if not satellites:
            return
        choice, held = "venv", EarlierForm()
    elif not isinstance(environment, Mapping):
        return                                                # the parser says so
    elif not environment or set(environment) & _FLAT_PYTHON_ENVIRONMENT:
        choice, held = _from_flat_environment(environment, where, renaming)
    elif len(environment) == 1 and next(iter(environment)) in _PYTHON_CHOICES:
        (choice, held), = environment.items()
        if held is not None and not isinstance(held, Mapping):
            return
        if not satellites:
            return
        held = type(held)(held) if isinstance(held, EarlierForm) else dict(held or {})
    else:
        return
    found = {}
    if environments is not None:
        found["directory"] = ("directories.python_environments", environments)
    if "environment_build" in entry:
        found["build_on"] = ("environment_build", _step_choice(
            entry.pop("environment_build"), f"{renaming.where}.environment_build", renaming))
    if isinstance(shell, Mapping) and "environment_build" in shell:
        found["shell_commands_before_build"] = ("shell_commands_before.environment_build",
                                                shell["environment_build"])
        entry["shell_commands_before"] = {key: value for key, value in shell.items()
                                          if key != "environment_build"}
    for key, (old, value) in found.items():
        if choice == "existing":
            renaming.note(old, "nothing (it does not apply to an existing environment)")
        elif key in held:
            renaming.problems.append(f"{renaming.where}: {old} and python_environment.{choice}.{key} are the "
                                     f"same setting; keep python_environment.{choice}.{key}")
        else:
            renaming.note(old, f"python_environment.{choice}.{key}")
            held[key] = value
    entry["python_environment"] = {choice: held}


def _from_flat_environment(flat: Mapping, where: str, renaming: _Renaming) -> tuple[str, EarlierForm]:
    held = EarlierForm(flat)
    kind = held.pop("kind", "venv")
    source = held.pop("interpreter_from", "site")
    for key, value, choices in (("kind", kind, ("venv", "conda")),
                                ("interpreter_from", source, ("site", "uv", "conda"))):
        if value not in choices:
            renaming.problems.append(f"{where}.{key} must be one of {', '.join(choices)}; got {value!r}")
    prefix = "python_environment"

    def drop(*keys: str) -> None:
        for key in keys:
            if key in held:
                del held[key]
                renaming.note(f"{prefix}.{key}", "nothing (it has no effect there)")

    if "use_existing" in held:
        held["path"] = held.pop("use_existing")
        renaming.note(f"{prefix}.use_existing", f"{prefix}.existing.path")
        drop("site_interpreter", "conda_packages", "bootstrap_interpreter")
        return "existing", held
    if kind == "conda":
        renaming.note(f"{prefix}: {{kind: conda, ...}}", f"{prefix}: {{conda: {{...}}}}")
        if "conda_packages" in held:
            renaming.note(f"{prefix}.conda_packages", "python_packages.conda_packages in naavik-project.yaml")
        if source != "conda":
            held["interpreter_from"] = source
        if source != "site":
            drop("site_interpreter")
        return "conda", held
    drop("conda_packages")
    renaming.note(f"{prefix}: {{interpreter_from: {source}, ...}}", f"{prefix}: {{venv: {{base_python: ...}}}}")
    identity = held.pop("site_interpreter", None)
    if source == "site":
        base = {}
        if identity is not None:
            base["identity"] = identity
        if "bootstrap_interpreter" in held:
            base["interpreter"] = held.pop("bootstrap_interpreter")
        if base:
            held["base_python"] = {"on_host": base}
    else:
        if identity is not None:
            renaming.note(f"{prefix}.site_interpreter", "nothing (it has no effect there)")
        held["base_python"] = source
    return "venv", held


def _scheduler_settings(kind: str, settings: Mapping, renaming: _Renaming) -> dict:
    """A scheduler's settings with current names, as its bundle says
    (`earlier_setting_names`, `earlier_setting_values`); other kinds: as given."""
    bundle = _bundle_of_kind(kind)
    if bundle is None:
        return dict(settings)
    names = bundle.earlier_setting_names
    settings = _renamed_keys(settings, names.get("", {}), renaming, "scheduler")
    for key, nested in names.items():
        if key and isinstance(settings.get(key), Mapping):
            settings[key] = _renamed_keys(settings[key], nested, renaming, f"scheduler.{key}")
    for key, values in bundle.earlier_setting_values.items():
        if key in settings:
            settings[key] = _renamed_value(settings[key], values, renaming, f"scheduler.{key}")
    return dict(settings)


def hosts_file_from_earlier(raw: Any, source: str, schedulers=()) -> tuple[Any, list[str], list[str]]:
    """The whole hosts file with current names: top-level keys, then every
    entry. (file, what was renamed, problems)."""
    if not isinstance(raw, Mapping):
        return raw, [], []
    renaming = _Renaming(source)
    raw = dict(raw)
    if not renaming.clash(raw, "default", "default_host") and "default" in raw:
        renaming.note("default", "default_host")
        raw["default_host"] = raw.pop("default")
    earlier = [key for key in ("targets", "profiles") if key in raw]
    if len(earlier) == 2:
        renaming.problems.append(f"{source}: has both 'targets' and 'profiles' (earlier names "
                                 "of 'hosts'); keep one, named hosts")
    elif earlier and "hosts" in raw:
        renaming.problems.append(f"{source}: has both '{earlier[0]}' and 'hosts' ('{earlier[0]}' "
                                 "is its earlier name); keep hosts")
    elif earlier:
        renaming.note(earlier[0], "hosts")
        raw["hosts"] = raw.pop(earlier[0])
    hosts = raw.get("hosts")
    if isinstance(hosts, Mapping):
        converted = {}
        for name, entry in hosts.items():
            new, renamed, problems = host_entry_from_earlier(entry, f"{source}:hosts.{name}",
                                                             schedulers)
            converted[name] = new
            renaming.renamed += [f"hosts.{name}: {item}" for item in renamed]
            renaming.problems += problems
        raw["hosts"] = converted
    return raw, renaming.renamed, renaming.problems


# Mission files and the project file -----------------------------------------
#
# The mission file was the experiment file and, before that, the manifest;
# a job was a group, a recipe an experiment. The project file shares the
# mission file's names for what both may hold.

_CODE_TRANSFER = {"strategy": "method", "ref": "commit", "url": "clone_url"}
_TRANSFER_METHODS = {"bundle": "git_bundle", "fetch": "git_clone"}
_CODE = {"framework": "framework_from", "paths": "python_paths"}
_FRAMEWORK_FROM = {"dependency": "installed", "checkout": "this_repository"}
_PYTHON_PACKAGES = {"requirements": "requirements_file", "python": "python_version"}
_BASE = {"config": "config_file", "session": "session_index"}
_JOB = {"resources": "per_experiment", "max_parallel": "max_parallel_experiments",
        "stop_grace": "stop_grace_period", "experiments": "recipes"}
_RECIPE = {"config": "config_file", "matrix": "vary"}
_SOURCE_KINDS = {"upload": "copy_from_here", "cluster": "already_on_host",
                 "prepare": "prepare_on_host"}
_SOURCE_SPEC = {"version": "content_version", "inputs": "rerun_when_changed",
                "resources": "allocation"}
_QUICK_RUN = {"resources": "per_experiment", "max_parallel": "max_parallel_experiments",
              "target": "host"}


def _section(entry: dict, old: str, new: str, names: Mapping, renaming: _Renaming) -> None:
    """Rename section `old` to `new` and its keys by `names` (in place)."""
    if renaming.clash(entry, old, new) or old not in entry:
        return
    renaming.note(old, new)
    entry[new] = _renamed_keys(entry.pop(old), names, renaming, new)


def _shared_sections(entry: dict, renaming: _Renaming) -> None:
    """What a mission file and the project file both hold (in place)."""
    _section(entry, "source", "code_transfer", _CODE_TRANSFER, renaming)
    transfer = entry.get("code_transfer")
    if isinstance(transfer, Mapping) and "method" in transfer:
        transfer["method"] = _renamed_value(transfer["method"], _TRANSFER_METHODS, renaming,
                                            "code_transfer.method")
    code = entry.get("code")
    if isinstance(code, Mapping):
        code = entry["code"] = _renamed_keys(code, _CODE, renaming, "code")
        if "framework_from" in code:
            code["framework_from"] = _renamed_value(code["framework_from"], _FRAMEWORK_FROM,
                                                    renaming, "code.framework_from")
    if "code_transfer" in entry:
        renaming.note("code_transfer", "code_to_run: {commit: {ref, transfer}}")
    _section(entry, "environment", "python_packages", _PYTHON_PACKAGES, renaming)
    if "data" in entry:
        if renaming.clash(entry, "data", "data_sources"):
            return
        data = entry.pop("data")
        renaming.note("data.sources", "data_sources")
        sources = data.get("sources", []) if isinstance(data, Mapping) else data
        if isinstance(data, Mapping) and set(data) - {"sources"}:
            renaming.problems.append(f"{renaming.where}.data: unknown key(s) "
                                     f"{', '.join(sorted(set(data) - {'sources'}))}")
        entry["data_sources"] = sources
    if isinstance(entry.get("data_sources"), list):
        entry["data_sources"] = [_data_source(item, index, renaming)
                                 for index, item in enumerate(entry["data_sources"])]


def _data_source(item: Any, index: int, renaming: _Renaming) -> Any:
    if not isinstance(item, Mapping):
        return item
    item = dict(item)
    where = f"data_sources[{index}]"
    if not renaming.clash(item, "target", "address") and "target" in item:
        renaming.note(f"{where}.target", f"{where}.address")
        item["address"] = item.pop("target")
    for old, new in _SOURCE_KINDS.items():
        if not renaming.clash(item, old, new) and old in item:
            renaming.note(f"{where}.{old}", f"{where}.{new}")
            item[new] = _renamed_keys(item.pop(old), _SOURCE_SPEC, renaming, f"{where}.{new}")
    return item


def mission_file_from_earlier(raw: Any, source: str) -> tuple[Any, list[str], list[str]]:
    """A mission file with current names: (file, what was renamed, problems)."""
    if not isinstance(raw, Mapping):
        return raw, [], []
    renaming = _Renaming(source)
    entry = dict(raw)
    for old, new in (("version", "format_version"), ("description", "note"),
                     ("project", "project_file")):
        if not renaming.clash(entry, old, new) and old in entry:
            renaming.note(old, new)
            entry[new] = entry.pop(old)
    _shared_sections(entry, renaming)
    _section(entry, "training", "base", _BASE, renaming)
    if not renaming.clash(entry, "groups", "jobs") and "groups" in entry:
        renaming.note("groups", "jobs")
        entry["jobs"] = entry.pop("groups")
    jobs = entry.get("jobs")
    if isinstance(jobs, Mapping):
        renamed_jobs = {}
        for name, job in jobs.items():
            job = _renamed_keys(job, _JOB, renaming, f"jobs.{name}")
            if isinstance(job, Mapping) and isinstance(job.get("recipes"), list):
                job["recipes"] = [_renamed_keys(recipe, _RECIPE, renaming, f"jobs.{name}.recipes")
                                  for recipe in job["recipes"]]
            renamed_jobs[name] = job
        entry["jobs"] = renamed_jobs
    return entry, renaming.renamed, renaming.problems


def project_file_from_earlier(raw: Any, source: str) -> tuple[Any, list[str], list[str]]:
    """The project file with current names: (file, what was renamed, problems)."""
    if not isinstance(raw, Mapping):
        return raw, [], []
    renaming = _Renaming(source)
    entry = dict(raw)
    _shared_sections(entry, renaming)
    _section(entry, "run_defaults", "quick_run_defaults", _QUICK_RUN, renaming)
    if "quick_run_defaults" in entry:
        renaming.note("quick_run_defaults", "nothing (a session launched on a builtin host gets its GPU pool; "
                                            "choose a host with --host or default_host)")
    for index, item in enumerate(entry.get("data_sources") or () if isinstance(entry.get("data_sources"), list) else ()):
        on_host = item.get("already_on_host") if isinstance(item, Mapping) else None
        if isinstance(on_host, Mapping) and "path" in on_host:
            renaming.note(f"data_sources[{index}].already_on_host.path", "the host's local_to_host_paths")
    return entry, renaming.renamed, renaming.problems
