"""Changing settings of the hosts file and the project file for a client:
only entries listed here as safe, every other entry read-only, with what to
do to change it by hand.

An entry is safe when it cannot name a command, a program, a machine or a
place to write: a client that may change settings must not thereby store
something a later launch runs. The lists are allow-lists: an entry not in
them (a key added to the file's format later) is changed by hand only.

A change is planned (`plan_*`: the file's text before and after, nothing
written), then made (`SettingsPlan.save`) if the file is still the one that
was read. The comments and text of everything else in the file are kept, the
whole file is checked by its own parser, and it must read back as what was
there with only the asked changes."""

from __future__ import annotations

import difflib
import hashlib
import os
from collections.abc import Callable, Mapping, Sequence
import dataclasses
from dataclasses import dataclass
from pathlib import Path
from typing import Any

import yaml

from naavik.launcher.actions.hosts import HostSelection, hosts_file_path
from naavik.launcher.actions.reporting import Reporter
from naavik.launcher.config.hosts_file import read_hosts_file
from naavik.launcher.config.names import hosts_file_from_earlier, project_file_from_earlier
from naavik.launcher.config.schema import (
    CHECKPOINT_COPIES_FOLDER,
    DEFAULT_SETUP_RESOURCES,
    DEFAULT_UPLOAD_STREAMS,
    HOST_KEYS,
    PROJECT_FILE,
    PROJECT_KEYS,
    current_environment,
    parse_profiles,
    parse_project,
)
from naavik.launcher.config.editable import ByHand, ByHandValues, Safe
from naavik.launcher.config.torch_builds import TORCH_BUILD
from naavik.launcher.errors import HpcError, Location, NotFound, PlanError, Problem, ProblemKind, Problems
from naavik.launcher.names import check_name

# What may be changed ---------------------------------------------------------------


_VENV, _CONDA = ("python_environment", "venv"), ("python_environment", "conda")
_COMPUTE_NODE = {"compute_node": DEFAULT_SETUP_RESOURCES}

#: The Python environments changed here, each kind with the keys it may have: a path that is one, or one
#: naavik builds (a venv with uv's Python; conda) in a directory of its own (each build is a subdirectory it
#: names). Other forms (interpreters named on the host, commands before a build, conda run) are by hand.
_ENVIRONMENT_FORMS = {"existing": {"path"}, "venv": {"directory", "base_python", "build_on", TORCH_BUILD},
                      "conda": {"directory", "conda_executable", "build_on", TORCH_BUILD}}


def _environment_by_hand(value: Any) -> bool:
    """Whether a `python_environment` is one changed by hand only (not one of `_ENVIRONMENT_FORMS`)."""
    if not isinstance(value, dict) or len(value) != 1:
        return True
    (kind, options), = value.items()
    if kind not in _ENVIRONMENT_FORMS or not isinstance(options, dict) or not set(options) <= _ENVIRONMENT_FORMS[kind]:
        return True
    return kind == "venv" and options.get("base_python") != "uv"


def _datasets_by_hand(value: Any) -> bool:
    """Whether a host's `datasets` say what is changed by hand only: a dataset that is delivered (copied,
    downloaded, prepared) writes where its entry says; only those already on the host are changed here."""
    if not isinstance(value, dict):
        return True
    return any(not (isinstance(entry, dict) and set(entry) == {"already_on_host"}
                    and isinstance(entry["already_on_host"], dict) and set(entry["already_on_host"]) == {"root"})
               for entry in value.values())


#: The hosts file's own entries; each scheduler's come from its bundle
#: (`host_safe`).
HOST_SAFE = (
    Safe((*_VENV, "build_on"), _VENV, default=_COMPUTE_NODE),
    Safe((*_CONDA, "build_on"), _CONDA, default=_COMPUTE_NODE),
    Safe(("data_preparation_runs_on",), default=_COMPUTE_NODE),
    Safe(("dataset_delivery",), unset_means="declared data is not managed"),
    Safe(("confirm_uploads_over",), default="20G"),
    Safe(("upload_streams",), default=DEFAULT_UPLOAD_STREAMS),
    # Changing it only puts later copies elsewhere: one already made is made again there.
    Safe(("checkpoint_copies_directory",),
         unset_means=f"the folder {CHECKPOINT_COPIES_FOLDER} in missions_directory"),
    # A launched mission keeps the environment its plan records; the next launch uses or builds this one.
    Safe(("python_environment",), unset_means="none: the host launches nothing", by_hand=ByHandValues(
        _environment_by_hand, "This form names programs on the host or commands that run there.",
        "python_environment:\n  venv:\n    directory: /data/me/envs\n    base_python: {on_host: {interpreter: "
        "/usr/bin/python3.12}}"), command="naavik show-site-interpreter --host {host}",
        # Without one, the host launches nothing: never what a change here means.
        removable=False),
    # Experiments read them; a launched mission's plan has them filled in.
    Safe(("paths",), unset_means="none"),
    Safe(("datasets",), unset_means="none", by_hand=ByHandValues(
        _datasets_by_hand, "A dataset copied, downloaded or prepared here decides where on the host data is "
        "written.", "datasets:\n  imagenet:\n    download_on_host: {root: /data/me/datasets/imagenet}")),
)

#: The hosts file's own entries; each scheduler's come from its bundle
#: (`host_by_hand`).
HOST_BY_HAND = (
    ByHand(("connection",), "It says which machine launches go to. It is set when the host is added.",
           "connection: {ssh: my-cluster}   # or: connection: local"),
    ByHand(("missions_directory",), "Missions already launched stay in the directory they were launched in. "
           "It is set when the host is added.", "missions_directory: /data/me/missions"),
    ByHand(("datasets_directory",), "Datasets already prepared stay where they are. It is set when the host "
           "is added.", "datasets_directory: /data/me/datasets"),
    ByHand(("scheduler",), "Which one it is decides how every job runs. It is set when the host is added.",
           "scheduler: {slurm: {max_array_size: 1001}}"),
    ByHand(("shell_commands_before",), "These commands run on the host.",
           "shell_commands_before:\n  everything: [module load python]"),
    ByHand(("local_to_host_paths",), "It decides where on the host data is written.",
           "local_to_host_paths:\n  /home/me/datasets: /data/me/datasets"),
)


def _in_scheduler_sections(entries_of) -> tuple:
    """Each scheduler's entries (`entries_of(bundle)`, keyed from its own
    section), keyed from the settings' top and shown for that scheduler only."""
    from naavik.launcher.scheduler import SCHEDULERS

    found = []
    for name in SCHEDULERS:
        bundle = SCHEDULERS[name]
        section = ("scheduler", bundle.hosts_file_kind)
        found += [dataclasses.replace(entry, path=(*section, *entry.path), within=section)
                  for entry in entries_of(bundle)]
    return tuple(found)


def host_safe() -> tuple[Safe, ...]:
    """What of a host entry may be changed for you."""
    return HOST_SAFE + _in_scheduler_sections(lambda bundle: bundle.safe_settings)


def host_by_hand() -> tuple[ByHand, ...]:
    """What of a host entry is changed by hand only."""
    return HOST_BY_HAND + _in_scheduler_sections(lambda bundle: bundle.by_hand_settings)


def _clones(code_to_run: Any) -> bool:
    transfer = _value_at(code_to_run, ("commit", "transfer"))[1]
    return transfer is not None and transfer != "git_bundle"


PROJECT_SAFE = (
    Safe(("code_to_run",), default={"commit": {"ref": "HEAD", "transfer": "git_bundle"}}, by_hand=ByHandValues(
        _clones, "git_clone decides which machine a host takes the code from.",
        "code_to_run:\n  commit:\n    transfer: {git_clone: {url: \"https://example.com/me/project.git\"}}")),
)

PROJECT_BY_HAND = (
    ByHand(("code",), "It decides which code experiments import.",
           "code:\n  framework_from: installed\n  python_paths: [src]"),
    ByHand(("python_packages",), "It decides what is installed where experiments run.",
           "python_packages: {requirements_file: requirements.txt, python_version: \"3.12\"}"),
    ByHand(("data_sources",), "It can run preparation commands and copy files.",
           "data_sources: []"),
    ByHand(("dataset_preparations",), "These commands can run when a host prepares a named dataset.",
           "dataset_preparations:\n  places:\n    command: [python, -m, my_project.prepare_places, '{path}']\n"
           "    content_version: '1'"),
    ByHand(("layout",), "Changing a folder does not move the files already in it.",
           "layout: {sessions: configs, missions: missions}"),
    ByHand(("fetched_directory",), "Launches already fetched stay where they are: move them there too, or they "
           "are fetched again.", "fetched_directory: hpc-results   # from the repository's root; or /an/absolute/one, "
           "or ~/one"),
)

#: The Python environments a host can be added with: `current` (the one
#: naavik runs in, for a host that is this machine), one that naavik builds
#: (`uv`: a venv with uv's Python; `conda`), or `by_hand` (none is written).
PYTHON_ENVIRONMENTS = ("current", "uv", "conda", "by_hand")


def _new_environment(new: NewHost) -> dict | None:
    if new.python_environment == "current":
        if new.ssh is not None:
            raise PlanError([Problem("the current Python environment is this machine's; a host reached over ssh "
                                     "needs another", ProblemKind.INVALID_VALUE)])
        return {"existing": {"path": current_environment()}}
    directory = {"directory": new.directories.get("python_environments")}
    return {"uv": {"venv": {**directory, "base_python": "uv"}}, "conda": {"conda": directory},
            "by_hand": None}[new.python_environment]

# What a client sees ----------------------------------------------------------------


@dataclass(frozen=True)
class Entry:
    """An entry as it is now: its dotted path, whether the file sets it and
    to what, and, when it is changed by hand only, how."""

    path: str
    editable: bool
    is_set: bool
    value: Any
    reason: str | None = None
    example: str | None = None
    command: str | None = None
    #: What holds where the file does not set it (`Safe`).
    default: Any = None
    unset_means: str | None = None


@dataclass(frozen=True)
class Settings:
    """The entries of a host or a project, in the file with content `sha256`."""

    file: str
    sha256: str
    entries: list[Entry]
    #: Of a host: whether it is the hosts file's `default_host`.
    is_default: bool = False
    #: Why what the file says now is not accepted (it can be corrected here
    #: when the entry is editable).
    problem: str | None = None


@dataclass(frozen=True)
class Change:
    """Set the entry at `path` (dotted) to `value`, or with `remove` take it
    out of the file."""

    path: str
    value: Any = None
    remove: bool = False


@dataclass(frozen=True)
class NewHost:
    """A host to add: what it cannot be without, and its Python environment
    (a name of `PYTHON_ENVIRONMENTS`). `ssh`: None for this machine."""

    name: str
    ssh: str | None
    scheduler: str
    #: `missions`, optional legacy `datasets`, and `python_environments` (when managed).
    directories: Mapping[str, str]
    python_environment: str
    #: With `scheduler: slurm`, required: the cluster's MaxArraySize.
    max_array_size: int | None = None


@dataclass(frozen=True)
class SettingsPlan:
    """A change to a file, before it is made (`save`)."""

    file: str
    #: The content it is a change of (None: a new file).
    sha256: str | None
    before: str
    after: str

    @property
    def diff(self) -> str:
        name = os.path.basename(self.file)
        return "".join(difflib.unified_diff(self.before.splitlines(True), self.after.splitlines(True), name, name))

    @property
    def new_sha256(self) -> str:
        return hashlib.sha256(self.after.encode("utf-8")).hexdigest()

    def save(self) -> str:
        """Write it, if the file is still as it was read; the new sha256."""
        from naavik.config_files.writing import replace_file

        os.makedirs(os.path.dirname(self.file), exist_ok=True)
        return replace_file(self.file, self.after.encode("utf-8"), self.sha256)


# Reading ---------------------------------------------------------------------------


def _value_at(raw: Any, path: Sequence[str]) -> tuple[bool, Any]:
    for key in path:
        if not isinstance(raw, Mapping) or key not in raw:
            return False, None
        raw = raw[key]
    return True, raw


def _entries(raw: Any, safe: Sequence[Safe], by_hand: Sequence[ByHand], keys: frozenset[str],
             host: str | None = None) -> list[Entry]:
    entries = []
    for item in safe:
        is_set, value = _value_at(raw, item.path)
        unsafe = item.by_hand if item.by_hand is not None and is_set and item.by_hand.is_one(value) else None
        entries.append(Entry(".".join(item.path), unsafe is None, is_set, _plain(value),
                             unsafe and unsafe.reason, unsafe and unsafe.example,
                             item.command.format(host=host) if item.command and host else item.command,
                             default=_plain(item.default), unset_means=item.unset_means))
    for item in by_hand:
        is_set, value = _value_at(raw, item.path)
        entries.append(Entry(".".join(item.path), False, is_set, _plain(value), item.reason, item.example,
                             item.command.format(host=host) if item.command and host else item.command))
    known = {item.path[0] for item in (*safe, *by_hand)}
    for key in sorted(keys - known):
        is_set, value = _value_at(raw, (key,))
        entries.append(Entry(key, False, is_set, _plain(value), "It is not known to be safe to change here."))
    return entries


def _plain(value: Any) -> Any:
    """`value` of JSON's types, nothing shared between its parts."""
    if isinstance(value, Mapping):
        return {str(key): _plain(item) for key, item in value.items()}
    if isinstance(value, (list, tuple)):
        return [_plain(item) for item in value]
    return value if value is None or isinstance(value, (str, int, float, bool)) else str(value)


def _copied(value: Any) -> Any:
    """`value` with nothing shared between its parts (YAML aliases undone)."""
    if isinstance(value, Mapping):
        return {key: _copied(item) for key, item in value.items()}
    if isinstance(value, list):
        return [_copied(item) for item in value]
    return value


def _read(path: Path, value_of: Callable[[str, str], Any] = lambda text, source: yaml.safe_load(text),
          ) -> tuple[str, str, Any]:
    """(text, sha256, value) of a settings file; `value_of(text, source)`
    reads the value."""
    data = path.read_bytes()
    try:
        text = data.decode("utf-8")
        raw = value_of(text, str(path))
    except (UnicodeDecodeError, yaml.YAMLError) as error:
        raise PlanError([Problem(f"{path} is not valid YAML: {error}", ProblemKind.INVALID_VALUE,
                                 Location(str(path)))]) from None
    return text, hashlib.sha256(data).hexdigest(), raw


def _refuse_earlier_names(path: Path, renamed: Sequence[str], problems: Sequence[str]) -> None:
    if problems:
        raise PlanError(list(problems))
    if renamed:
        raise HpcError(f"{path} uses earlier names ({'; '.join(renamed)}); change them with "
                       "`naavik migrate-settings` (or by hand, old -> new), then change it here")


def _hosts_path(selection: HostSelection, report: Reporter) -> Path:
    return Path(os.path.realpath(selection.hosts_file or hosts_file_path(report)))


def _read_hosts(selection: HostSelection, report: Reporter) -> tuple[Path, str, str, dict]:
    from naavik.launcher.scheduler import SCHEDULERS

    path = _hosts_path(selection, report)
    if not path.exists():
        raise NotFound(f"no hosts file: {path} does not exist")
    text, sha256, raw = _read(path, read_hosts_file)
    _, renamed, problems = hosts_file_from_earlier(raw, str(path), tuple(SCHEDULERS))
    _refuse_earlier_names(path, renamed, problems)
    if not isinstance(raw, Mapping) or not isinstance(raw.get("hosts"), Mapping):
        raise PlanError([f"{path}: hosts must be a mapping"])
    return path, text, sha256, raw


def _host_entry(raw: Mapping, host: str, path: Path) -> Any:
    if host not in raw["hosts"]:
        raise NotFound(f"{path}: host '{host}' not found (have: {', '.join(sorted(map(str, raw['hosts'])))})")
    return raw["hosts"][host]


def _that_apply(items: Sequence[Any], entry: Any) -> list[Any]:
    """The `Safe` or `ByHand` entries that belong to the choices `entry` makes."""
    return [item for item in items if item.within is None or _value_at(entry, item.within)[0]]


def host_settings(host: str, selection: HostSelection, report: Reporter) -> Settings:
    """The entries of host `host` of the hosts file."""
    path, _, sha256, raw = _read_hosts(selection, report)
    entry = _host_entry(raw, host, path)
    try:
        parse_profiles(raw, host, str(path))
        problem = None
    except HpcError as error:
        problem = str(error)
    return Settings(str(path), sha256, _entries(entry, _that_apply(host_safe(), entry),
                                                  _that_apply(host_by_hand(), entry), HOST_KEYS, host),
                    raw.get("default_host") == host, problem)


def _project_path(root: str | os.PathLike) -> Path:
    path = Path(root) / PROJECT_FILE
    if not path.is_file():
        raise NotFound(f"no project file: {path} does not exist; `naavik init` writes one")
    real, inside = Path(os.path.realpath(path)), Path(os.path.realpath(root))
    if inside not in real.parents:
        raise HpcError(f"{path} is a link to a file outside the repository; change it by hand")
    return real


def _read_project(root: str | os.PathLike) -> tuple[Path, str, str, dict]:
    path = _project_path(root)
    text, sha256, raw = _read(path)
    _, renamed, problems = project_file_from_earlier(raw, PROJECT_FILE)
    _refuse_earlier_names(path, renamed, problems)
    if not isinstance(raw, Mapping):
        raise PlanError([f"{PROJECT_FILE} must be a mapping"])
    return path, text, sha256, raw


def project_settings(root: str | os.PathLike) -> Settings:
    """The entries of the project file of the repository at `root`."""
    path, _, sha256, raw = _read_project(root)
    try:
        _check_project(raw)
        problem = None
    except HpcError as error:
        problem = str(error)
    return Settings(str(path), sha256, _entries(raw, PROJECT_SAFE, PROJECT_BY_HAND, PROJECT_KEYS), problem=problem)


def _check_project(raw: Any) -> None:
    parse_project(raw, PROJECT_FILE)


# Planning a change -----------------------------------------------------------------


def _quoted(value: Any) -> Any:
    """`value` so that a string is read back as that string by the files'
    parser (`01:00:00` unquoted would be a number)."""
    from ruamel.yaml.scalarstring import SingleQuotedScalarString

    if isinstance(value, Mapping):
        return {key: _quoted(item) for key, item in value.items()}
    if isinstance(value, list):
        return [_quoted(item) for item in value]
    if isinstance(value, str):
        try:
            reads = yaml.safe_load(value)
        except yaml.YAMLError:
            reads = None
        return value if reads == value else SingleQuotedScalarString(value)
    return value


def _check_value(value: Any, what: str) -> None:
    """Refuse a value that is not JSON's, or a text that is not one line (a
    new line in an `#SBATCH` value would start another)."""
    if isinstance(value, Mapping):
        for key, item in value.items():
            _check_value(key, what)
            _check_value(item, what)
    elif isinstance(value, (list, tuple)):
        for item in value:
            _check_value(item, what)
    elif isinstance(value, str):
        if not value.isprintable():
            raise PlanError([Problem(f"{what} must be one line of text without control characters",
                                     ProblemKind.INVALID_VALUE)])
    elif value is not None and not isinstance(value, (bool, int, float)):
        raise PlanError([Problem(f"{what}: {value!r} is not a setting's value", ProblemKind.INVALID_VALUE)])


def _checked_changes(changes: Sequence[Change], safe: Sequence[Safe]) -> list[tuple[tuple[str, ...], Change]]:
    allowed = {".".join(item.path): item for item in safe}
    checked, seen = [], set()
    for change in changes:
        if change.path not in allowed:
            raise PlanError([Problem(f"{change.path} is not changed here; change it in the file by hand",
                                     ProblemKind.INVALID_VALUE)])
        if change.path in seen:
            raise PlanError([Problem(f"{change.path} is changed twice", ProblemKind.INVALID_VALUE)])
        seen.add(change.path)
        if change.remove and not allowed[change.path].removable:
            raise PlanError([Problem(f"{change.path} is not taken out here; change it, or take it out by hand",
                                     ProblemKind.INVALID_VALUE)])
        if not change.remove:
            if change.value is None:
                raise PlanError([Problem(f"{change.path} needs a value", ProblemKind.INVALID_VALUE)])
            _check_value(change.value, change.path)
            unsafe = allowed[change.path].by_hand
            if unsafe is not None and unsafe.is_one(change.value):
                raise PlanError([Problem(f"{change.path}: {unsafe.reason} Change it in the file by hand",
                                         ProblemKind.INVALID_VALUE)])
        checked.append((allowed[change.path].path, change))
    # One inside another (python_environment and its build_on): which value wins would depend on the order.
    for place, change in checked:
        for other, other_change in checked:
            if len(other) > len(place) and other[:len(place)] == place:
                raise PlanError([Problem(f"{other_change.path} is inside {change.path}; change it as part of "
                                         f"{change.path}, not both at once", ProblemKind.INVALID_VALUE)])
    return checked


def _expected_is(path: Path, sha256: str, expected: str) -> None:
    if sha256 != expected:
        raise PlanError([Problem(f"{path} has changed since it was read; read it again", ProblemKind.CONFLICT,
                                 Location(str(path)))])


def _set(root: dict, path: Sequence[str], value: Any) -> None:
    for key in path[:-1]:
        if not isinstance(root.get(key), dict):
            root[key] = {}
        root = root[key]
    root[path[-1]] = value


def _planned(path: Path, text: str, sha256: str | None, raw: dict,
             edits: Sequence[tuple[tuple[str, ...], Any, bool]], check: Callable[[Any], None]) -> SettingsPlan:
    """The change of `text` (reading as `raw`) that sets each (path, value),
    or removes it: checked, and reading back as exactly that."""
    from ruamel.yaml.error import YAMLError

    from naavik.config_files.writing import dumped, remove_in, round_trip, set_in

    wanted = _copied(raw)
    try:
        writer, document = round_trip(text)
        for place, value, remove in edits:
            if remove:
                if not _value_at(wanted, place)[0]:
                    continue
                node = wanted
                for key in place[:-1]:
                    node = node[key]
                del node[place[-1]]
                remove_in(document, place)
            else:
                _set(wanted, place, _quoted(value))
                set_in(document, place, wanted)
        after = dumped(writer, document).decode("utf-8") if edits else text
    except (YAMLError, LookupError, TypeError) as error:
        raise HpcError(f"{path} cannot be changed here ({type(error).__name__}: {error}); change it by hand") from None
    read_back = yaml.safe_load(after)
    if read_back != wanted:
        raise HpcError(f"{path} cannot be changed here without changing something else in it (a YAML "
                       "anchor, perhaps); change it by hand")
    check(read_back)
    return SettingsPlan(str(path), sha256, text, after)


def plan_host_change(host: str, changes: Sequence[Change], selection: HostSelection, report: Reporter, *,
                     expected_sha256: str, make_default: bool = False) -> SettingsPlan:
    """The change of host `host`'s safe entries (and of `default_host` to
    it), in the hosts file with content `expected_sha256`."""
    path, text, sha256, raw = _read_hosts(selection, report)
    _expected_is(path, sha256, expected_sha256)
    entry = _host_entry(raw, host, path)
    edits = [(("hosts", host, *place), change.value, change.remove)
             for place, change in _checked_changes(changes, _that_apply(host_safe(), entry))]
    if make_default and raw.get("default_host") != host:
        edits.append((("default_host",), host, False))
    return _planned(path, text, sha256, raw, edits, lambda new: _check_host(new, host, path))


def _check_host(raw: Any, host: str, path: Path) -> None:
    from naavik.launcher.scheduler import get_scheduler

    profile = parse_profiles(raw, host, str(path))
    problems = get_scheduler(profile.scheduler).dialect(profile.scheduler_settings).check_profile()
    if problems:
        raise PlanError([f"{path}:hosts.{host}.{problem}" for problem in problems])


def add_host(new: NewHost, selection: HostSelection, report: Reporter, *, expected_sha256: str | None) -> SettingsPlan:
    """Add the host, if the hosts file is the one the addition was planned
    in (`SettingsPlan.sha256`; None: there was none); what was written."""
    plan = plan_new_host(new, selection, report)
    if plan.sha256 != expected_sha256:
        raise PlanError([Problem(f"{plan.file} has changed since the addition was planned; plan it again",
                                 ProblemKind.CONFLICT, Location(plan.file))])
    plan.save()
    return plan


def plan_new_host(new: NewHost, selection: HostSelection, report: Reporter) -> SettingsPlan:
    """Adding a host to the hosts file (made when there is none). It is not
    made the default host."""
    if problem := check_name(new.name, "the host's name"):
        raise PlanError([Problem(problem, ProblemKind.INVALID_VALUE)])
    if new.python_environment not in PYTHON_ENVIRONMENTS:
        raise PlanError([Problem(f"the Python environment must be one of {', '.join(PYTHON_ENVIRONMENTS)}; "
                                 f"got {new.python_environment!r}", ProblemKind.INVALID_VALUE)])
    path = _hosts_path(selection, report)
    if path.exists():
        path, text, sha256, raw = _read_hosts(selection, report)
        if new.name in raw["hosts"]:
            raise PlanError([Problem(f"{path} has a host '{new.name}' already", ProblemKind.CONFLICT)])
    else:
        text, sha256, raw = "", None, {}
    if unknown := set(new.directories) - {"missions", "datasets", "python_environments"}:
        raise PlanError([Problem(f"unknown directories: {', '.join(sorted(unknown))}", ProblemKind.INVALID_VALUE)])
    settings = {} if new.max_array_size is None else {"max_array_size": new.max_array_size}
    entry: dict[str, Any] = {"connection": "local" if new.ssh is None else {"ssh": new.ssh},
                             "scheduler": {new.scheduler: settings},
                             "missions_directory": new.directories["missions"]}
    if datasets_directory := new.directories.get("datasets"):
        entry["datasets_directory"] = datasets_directory
    else:
        entry["datasets"] = {}
    if (environment := _new_environment(new)) is not None:
        entry["python_environment"] = environment
    _check_value(entry, "the host")
    return _planned(path, text, sha256, raw, [(("hosts", new.name), entry, False)],
                    lambda read: _check_host(read, new.name, path))


def plan_project_change(root: str | os.PathLike, changes: Sequence[Change], *, expected_sha256: str) -> SettingsPlan:
    """The change of the project file's safe entries, in the file with
    content `expected_sha256`."""
    path, text, sha256, raw = _read_project(root)
    _expected_is(path, sha256, expected_sha256)
    edits = [(place, change.value, change.remove) for place, change in _checked_changes(changes, PROJECT_SAFE)]
    return _planned(path, text, sha256, raw, edits, _check_project)
