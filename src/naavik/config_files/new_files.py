"""New config files, where the project says (`naavik-project.yaml`'s
`layout`, `launcher.config.schema.Layout`): campaigns, and the session
and mission files of a campaign (`<layout.campaigns>/<campaign>/sessions/`,
`.../missions/`). A new file always goes in a campaign: the default one
(`campaigns.DEFAULT_CAMPAIGN`, made when first used) unless one is named.
Nothing is ever written over an existing file, and a refusal writes
nothing."""

from __future__ import annotations

import os
from collections.abc import Callable, Mapping
from dataclasses import dataclass
from pathlib import Path

from naavik.config_files import versions
from naavik.config_files.loading import ConfigSource

from naavik.launcher.config.schema import Layout


def _project(root: str | os.PathLike):
    """(the repository holding `root`, its project file read; None without
    one). Raises what reading the project file raises."""
    import yaml

    from naavik.launcher.config.schema import PROJECT_FILE, parse_project
    from naavik.launcher.ports.repository import GitRepository

    repository = Path(GitRepository(root).root)
    project_file = repository / PROJECT_FILE
    if not project_file.is_file():
        return repository, None
    return repository, parse_project(yaml.safe_load(project_file.read_text(encoding="utf-8")), PROJECT_FILE)


def project_layout(root: str | os.PathLike) -> Layout:
    """The layout of the project whose repository holds `root`: its project
    file's `layout`, the documented defaults without one (or without a
    project file). Raises what reading the project file raises."""
    _, project = _project(root)
    return Layout() if project is None else project.layout


def project_fetched_directory(root: str | os.PathLike) -> Path | None:
    """The directory the project whose repository holds `root` names for the
    launches it fetches (its project file's `fetched_directory`): as
    written when absolute, in the home directory for `~/...`, else from the
    repository's root. None when it names none (or has no project file).
    Raises what reading the project file raises."""
    repository, project = _project(root)
    named = None if project is None else project.fetched_directory
    return None if named is None else repository / Path(named).expanduser()


def project_python_paths(root: str | os.PathLike) -> tuple[Path, ...]:
    """The folders a launch puts on PYTHONPATH for the project whose
    repository holds `root` (its project file's `code.python_paths`), as
    absolute paths; none without a project file, or for paths a launch
    refuses (outside the repository). Raises what reading the project file
    raises."""
    import posixpath

    repository, project = _project(root)
    code = project.mission_file_keys.get("code") if project is not None else None
    paths = code.get("python_paths") if isinstance(code, Mapping) else None
    # Only relative paths inside the repository: a launch refuses the others, saying why.
    inside = [posixpath.normpath(path) for path in paths or () if isinstance(path, str) and path
              and not posixpath.isabs(path) and ".." not in posixpath.normpath(path).split("/")]
    return tuple(repository / path for path in inside)


def components_package_for(root: str | os.PathLike, written: str) -> str:
    """The `components_package` `written` names: a dotted name as given; a
    folder or `.py` file (written with a `/`, or ending in `.py`; relative to
    the repository) as the dotted name it is imported by, under the first of
    the project's `code.python_paths` (`project_python_paths`) holding it,
    else under the repository root (a components process runs there).
    ValueError, saying why, for a path that does not exist, lies outside
    the repository, is a folder without `__init__.py`, or is not a module
    name there (a part that is not an identifier)."""
    text = written.strip()
    if "/" not in text and os.sep not in text and not text.endswith(".py"):
        return text
    repository, _ = _project(root)
    path = Path(text) if Path(text).is_absolute() else repository / text
    path = Path(os.path.normpath(path))
    if not path.exists():
        raise ValueError(f"{written!r} is neither a dotted module name nor a folder or .py file in the repository")
    bases = [*project_python_paths(root), repository]
    base = next((base for base in bases if path == base or base in path.parents), None)
    if base is None or path == base:
        listed = ", ".join(str(base.relative_to(repository)) for base in bases[:-1]) or "none"
        raise ValueError(f"{written!r} is not a module inside the repository (code.python_paths: {listed})")
    if path.is_dir() and not (path / "__init__.py").is_file():
        raise ValueError(f"{written!r} is a folder without __init__.py, so not a package its components are "
                         f"registered from; add an __init__.py to it")
    parts = list(path.relative_to(base).with_suffix("").parts if path.suffix == ".py" else
                 path.relative_to(base).parts)
    if parts[-1] == "__init__":
        parts.pop()
    if not parts or not all(part.isidentifier() for part in parts):
        raise ValueError(f"{written!r} is not importable as a module: "
                         f"{'.'.join(parts) or '(the folder itself)'} is not a dotted name of identifiers")
    return ".".join(parts)


def new_campaign(root: str | os.PathLike, name: str, description: str = "", *,
                 may_write: Callable[[str], None] | None = None,
                 history: versions.History | None = None) -> ConfigSource:
    """Make the campaign `name`: its folder in `layout.campaigns`, with its
    campaign file holding `description`. Refused (PlanError), writing
    nothing, for a name that is not one folder name (letters, digits,
    `_ . -`) or a campaign that exists. Returns the campaign file written."""
    from naavik.config_files.campaigns import CAMPAIGN_FILE, Campaign, campaign_folder, valid_campaign_name
    from naavik.launcher.errors import PlanError, Problem
    from naavik.launcher.ports.repository import GitRepository

    if not valid_campaign_name(name):
        raise PlanError([Problem(f"a campaign's name is one folder name of letters, digits, '_', '.' "
                                 f"and '-', starting with a letter or digit; got {name!r}")])
    if not isinstance(description, str):
        raise PlanError([Problem("a campaign's description is text")])
    repository = Path(GitRepository(root).root)
    folder = repository / campaign_folder(project_layout(repository), name)
    if folder.exists():
        raise PlanError([Problem(f"the campaign {name} exists already ({folder})")])
    target = folder / CAMPAIGN_FILE
    content = Campaign(name, description, str(folder)).to_mapping()
    return _write_new(repository, versions.SESSION_CONFIGS, {target: content}, may_write, history,
                      f"new campaign {name}")[0]


def _write_new(repository: Path, kind: str, files: Mapping[Path, Mapping], may_write: Callable[[str], None] | None,
               history: versions.History | None, summary: str) -> list[ConfigSource]:
    """Write each new file (none exists), asking `may_write` for every one
    before writing any; recorded in the repository's `kind` history as
    `history` says (`versions.recording`; None: not recorded)."""
    from naavik.config_files import writing

    if may_write is not None:
        for target in files:
            may_write(str(target))
    written = []
    with versions.recording(repository, kind, [str(target) for target in files], history, summary=summary):
        for target, content in files.items():
            target.parent.mkdir(parents=True, exist_ok=True)
            written.append(ConfigSource(str(target), writing.replace_file(
                str(target), writing.mapping_text(content), None), None))
    return written


def campaign_files_to_write(repository: str | os.PathLike, campaign: str) -> dict[Path, Mapping]:
    """What must be written before a file goes in `campaign`: nothing for
    a campaign that exists, the default campaign's campaign file when it is
    not made yet. Refused (PlanError) for another campaign that does not
    exist, or one that cannot be used."""
    from naavik.config_files.campaigns import (
        CAMPAIGN_FILE,
        DEFAULT_CAMPAIGN,
        Campaign,
        campaign_folder,
        read_campaigns,
        valid_campaign_name,
    )
    from naavik.launcher.errors import PlanError, Problem

    if not valid_campaign_name(campaign):
        raise PlanError([Problem(f"{campaign!r} is not a campaign's name")])
    repository = Path(repository)
    layout = project_layout(repository)
    known = {item.name: item for item in read_campaigns(repository, layout)}
    if campaign in known:
        if known[campaign].problem is not None:
            raise PlanError([Problem(known[campaign].problem)])
        return {}
    if campaign != DEFAULT_CAMPAIGN:
        raise PlanError([Problem(f"there is no campaign {campaign} (campaigns: "
                                 f"{', '.join(sorted(known)) or 'none'}); make it first")])
    home = repository / campaign_folder(layout, campaign)
    return {home / CAMPAIGN_FILE: Campaign(
        campaign, "The default campaign: new files go here when no campaign is named.", str(home)).to_mapping()}


def _in_campaign(repository: Path, campaign: str, folder: str, name: str, what: str) -> tuple[Path, dict[Path, Mapping]]:
    """Where the new file `name` (with '/' between folders) of the campaign
    goes, in its `folder` (`sessions`, `missions`), and the campaign file to
    write first when the default campaign is not made yet. Refused for a
    name leaving the folder, a campaign that does not exist (other than the
    default) or cannot be used, or an existing file."""
    from naavik.config_files.campaigns import campaign_folder
    from naavik.launcher.errors import PlanError, Problem

    parts = name.removesuffix(".yaml").split("/") if isinstance(name, str) else []
    if not parts or any(part in ("", ".", "..") for part in parts) or name.startswith("/"):
        raise PlanError([Problem(f"a new {what}'s name is a file name inside the {folder} folder, "
                                 f"with '/' between folders (such as 'vit/base'); got {name!r}")])
    layout = project_layout(repository)
    first = campaign_files_to_write(repository, campaign)
    target = repository / campaign_folder(layout, campaign) / folder / Path(*parts[:-1], f"{parts[-1]}.yaml")
    if target.exists():
        raise PlanError([Problem(f"{target} already exists; a new {what} never replaces a file")])
    return target, first


@dataclass(frozen=True)
class NewSessionPlan:
    """What writing a new session file would do (`plan_new_session`):
    where it goes (`path`; None while the campaign or name gives no place)
    and why it would be refused, each problem on the field it is about
    (`field_problems`: `campaign`, `name`, `session_type`,
    `session_config.<field>`) or on none (`problems`). Nothing is written."""

    path: Path | None
    field_problems: Mapping[str, tuple[str, ...]]
    problems: tuple[str, ...] = ()
    #: The `session_config` the file would hold: as given, with a components
    #: package written as a path given as its dotted name (`components_package_for`).
    session_config: Mapping | None = None

    @property
    def saveable(self) -> bool:
        return not self.field_problems and not self.problems


def plan_new_session(root: str | os.PathLike, name: str, session_config: Mapping, *,
                     session_type: str | None = None, campaign: str | None = None,
                     check_package: Callable[[str, str], str | None] | None = None) -> NewSessionPlan:
    """Whether a new session file `name` of `campaign` (None: the default)
    can be written as `new_session_file` would write it, and if not, why,
    on each field. `check_package(session_type, components_package)` says
    why the project's code cannot import the components package (None: it
    can); asked only once every field typed in is valid."""
    import yaml

    from naavik.config_files.campaigns import DEFAULT_CAMPAIGN, SESSIONS_FOLDER
    from naavik.launcher.errors import HpcError, PlanError
    from naavik.launcher.ports.repository import GitRepository
    from naavik.session.config import (
        RUN_LENGTH_FIELDS,
        TRAINING_SESSION_TYPE,
        normalize_session_type,
        session_config_problems,
        unused_run_length,
    )
    from naavik.session.registry import registered_session_types, run_length_fields_for

    fields: dict[str, list[str]] = {}

    def refused(field: str, message: str) -> None:
        fields.setdefault(field, []).append(message)

    def said(error: PlanError) -> str:
        return "; ".join(str(problem) for problem in error.problems)

    try:
        kind = normalize_session_type(session_type or TRAINING_SESSION_TYPE)
    except (TypeError, ValueError) as error:
        kind = None
        refused("session_type", str(error))
    if kind is not None and kind not in registered_session_types():
        refused("session_type", f"session_type {kind!r} is not registered; registered: "
                                f"{', '.join(registered_session_types())}")
    problems: list[str] = []
    # The fields a session of its type takes its length by (an analysis: none, it runs one pass).
    run_length = (run_length_fields_for(kind) if kind is not None and kind in registered_session_types()
                  else RUN_LENGTH_FIELDS)
    # One given all the same is not written: its session would not use it.
    unused = unused_run_length(session_config, run_length)
    for problem in session_config_problems(session_config, run_length=run_length):
        if problem.fields:
            for field in problem.fields:
                refused(f"session_config.{field}", problem.message)
        else:
            problems.append(f"session_config: {problem.message}")

    repository = Path(GitRepository(root).root)
    target = None
    try:
        campaign_files_to_write(repository, campaign or DEFAULT_CAMPAIGN)
    except PlanError as error:
        refused("campaign", said(error))
    else:
        try:
            target, _ = _in_campaign(repository, campaign or DEFAULT_CAMPAIGN, SESSIONS_FOLDER, name, "session")
        except PlanError as error:
            refused("name", said(error))

    written = ({field: value for field, value in session_config.items() if field not in unused}
               if isinstance(session_config, Mapping) else None)
    package = written.get("components_package") if written is not None else None
    if isinstance(package, str) and package.strip() and "session_config.components_package" not in fields:
        try:
            package = written["components_package"] = components_package_for(repository, package)
        except (ValueError, OSError, yaml.YAMLError, HpcError) as error:   # HpcError: the project file
            refused("session_config.components_package", str(error))
    if check_package is not None and not fields and not problems and kind is not None:
        if (problem := check_package(kind, package)) is not None:
            refused("session_config.components_package", problem)
    return NewSessionPlan(target, {field: tuple(messages) for field, messages in fields.items()}, tuple(problems),
                          written)


def new_session_file(root: str | os.PathLike, name: str, session_config: Mapping, *,
                     session_type: str | None = None, campaign: str | None = None,
                     check_package: Callable[[str, str], str | None] | None = None,
                     may_write: Callable[[str], None] | None = None,
                     history: versions.History | None = None) -> ConfigSource:
    """Write a new session file in a campaign's `sessions/` folder:
    `<name>.yaml` (`name` may hold folders, `vit/base`), holding the
    `session_type` (unless training) and `session_config`. `campaign`:
    its campaign (None: the default one, made when first used). Refused
    (PlanError, each problem located at its field), writing nothing, for
    whatever `plan_new_session` finds: a name leaving the folder, a
    campaign that does not exist, an unregistered session type, a
    `session_config` the session would refuse, an existing file, or a
    components package `check_package` says cannot be imported. A
    components package written as a folder or file path is written as its
    dotted name (`components_package_for`).
    `may_write(file)` raises for a file the caller may not write (asked for
    every file before any is written). Returns the session file written,
    with its content's hash."""
    from naavik.config_files.campaigns import DEFAULT_CAMPAIGN, SESSIONS_FOLDER
    from naavik.launcher.errors import Location, PlanError, Problem, ProblemKind
    from naavik.launcher.ports.repository import GitRepository
    from naavik.session.config import TRAINING_SESSION_TYPE, normalize_session_type

    plan = plan_new_session(root, name, session_config, session_type=session_type, campaign=campaign,
                            check_package=check_package)
    if not plan.saveable:
        raise PlanError([
            *(Problem(message, ProblemKind.INVALID_VALUE, Location(path=tuple(field.split("."))))
              for field, messages in plan.field_problems.items() for message in messages),
            *(Problem(message) for message in plan.problems)])
    kind = normalize_session_type(session_type or TRAINING_SESSION_TYPE)
    repository = Path(GitRepository(root).root)
    target, first = _in_campaign(repository, campaign or DEFAULT_CAMPAIGN, SESSIONS_FOLDER, name, "session")
    content = ({} if kind == TRAINING_SESSION_TYPE else {"session_type": kind}) | {
        "session_config": dict(plan.session_config)}
    return _write_new(repository, versions.SESSION_CONFIGS, {**first, target: content}, may_write, history,
                      f"new session {target.relative_to(repository).as_posix()}")[-1]


def new_mission_file(root: str | os.PathLike, name: str, mission: Mapping, *, campaign: str | None = None,
                     may_write: Callable[[str], None] | None = None,
                     history: versions.History | None = None) -> ConfigSource:
    """Write a new mission file in a campaign's `missions/` folder:
    `<name>.yaml` (`name` may hold folders), holding `mission`, which lists
    its `jobs`. `campaign`: its campaign (None: the default one, made when
    first used). Refused (PlanError), writing nothing, for a name leaving
    the folder, a campaign that does not exist, a mapping without `jobs`, a
    session it runs from another campaign (only the campaign's own:
    `campaigns.campaign_problems`), or an existing file. `may_write` as in
    `new_session_file`. Returns the mission file written."""
    from naavik.config_files.campaigns import DEFAULT_CAMPAIGN, MISSIONS_FOLDER, campaign_of
    from naavik.config_files.graph import RUNS
    from naavik.launcher.config.config_file_kinds import MISSION_FILES, is_mission_mapping
    from naavik.launcher.errors import Location, PlanError, Problem, ProblemKind
    from naavik.launcher.ports.repository import GitRepository

    if not is_mission_mapping(mission):
        raise PlanError([Problem("a mission file lists its jobs under 'jobs'", ProblemKind.MISSING_KEY,
                                 Location(path=("jobs",)))])
    repository = Path(GitRepository(root).root)
    chosen = campaign or DEFAULT_CAMPAIGN
    target, first = _in_campaign(repository, chosen, MISSIONS_FOLDER, name, "mission")
    layout = project_layout(repository)
    path = target.relative_to(repository).as_posix()
    crossing = [named.name for named in MISSION_FILES.references(path, mission)
                if named.relation is RUNS and campaign_of(named.name, layout) != chosen]
    if crossing:
        raise PlanError([Problem(f"a mission of campaign {chosen} runs only its own campaign's sessions "
                                 f"(in {layout.campaigns}/{chosen}/); it names {', '.join(crossing)}",
                                 ProblemKind.INVALID_VALUE)])
    return _write_new(repository, versions.MISSION_FILES, {**first, target: dict(mission)}, may_write, history,
                      f"new mission {path}")[-1]


def new_shared_component(root: str | os.PathLike, entry: str, values: Mapping, *,
                         campaign: str | None = None, fragment: str | None = None,
                         check: Callable[[str, Mapping], tuple[str, ...]] | None = None,
                         may_write: Callable[[str], None] | None = None,
                         history: versions.History | None = None) -> ConfigSource:
    """Write a new shared component configuration: a file holding the one
    entry `entry` (a registered component's name, or `<name>#<instance>`)
    set to `values`, in the `shared-components/` of `campaign` (None: the
    repository's, shared by every campaign), named `fragment` (with '/'
    between folders; default `<entry>.yaml`). Sessions use it by including
    it, as a fragment `ShareComponent` made. `check(component, values)`
    gives the component's problems with the project's code
    (`isolated_project.check_component`). Refused (PlanError), writing
    nothing, for an entry that is not a component instance name, a name
    leaving the folder, a campaign that does not exist (other than the
    default, made when first used), values the component refuses, or an
    existing file. `may_write` as in `new_session_file`. Returns the file
    written."""
    from naavik.components.naming import parse_instance_name
    from naavik.config_files.campaigns import campaign_folder
    from naavik.launcher.errors import PlanError, Problem
    from naavik.launcher.ports.repository import GitRepository

    try:
        component, _ = parse_instance_name(entry)
    except (TypeError, ValueError) as error:
        raise PlanError([Problem(f"entry: {error}")]) from None
    if not isinstance(values, Mapping):
        raise PlanError([Problem(f"a component's values are a mapping; got {type(values).__name__}")])
    name = fragment or f"{entry.replace('#', '-')}.yaml"
    parts = name.split("/")
    if name.startswith("/") or any(part in ("", ".", "..") for part in parts):
        raise PlanError([Problem(f"a shared component's file name is a file name inside shared-components/, "
                                 f"with '/' between folders (such as 'optimizers/adam'); got {name!r}")])
    if not name.endswith((".yaml", ".yml")):
        name += ".yaml"
    repository = Path(GitRepository(root).root)
    layout = project_layout(repository)
    first = {} if campaign is None else campaign_files_to_write(repository, campaign)
    folder = (Path(layout.shared_components) if campaign is None
              else Path(campaign_folder(layout, campaign)) / layout.shared_components)
    target = repository / folder / Path(*name.split("/"))
    if target.exists():
        raise PlanError([Problem(f"{target} already exists; a new shared component never replaces a file")])
    problems = check(component, values) if check is not None else ()
    if problems:
        raise PlanError([Problem(f"{entry}: {problem}") for problem in problems])
    return _write_new(repository, versions.SESSION_CONFIGS, {**first, target: {entry: dict(values)}}, may_write,
                      history, f"new shared component {entry} ({target.relative_to(repository).as_posix()})")[-1]
