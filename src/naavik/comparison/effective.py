"""What an experiment ran: its session as its launch's receipt recorded it
(`receipt.recorded_sessions`), where each of its values comes from, its
session file as written, and what its code filled in where the session says
nothing.

A launch keeps all of that in its receipt when it is made
(`launcher.services.origins`, `receipt.recorded_defaults`), and it is read
from there: nothing of the repository or of the code as they are now is
asked. For a launch made before receipts kept it, the origins are worked out
when asked, by the same attribution (the mission file and the session file
read at the commit the launch ran, from its repository), and the defaults
are left to whoever compares (`config.LaunchDefaults`: the code as it is now)."""

from __future__ import annotations

import math
import threading
from collections import OrderedDict
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any, Iterable, Mapping

from naavik.launcher.errors import HpcError, NotFound
from naavik.launcher.services.origins import (  # noqa: F401  (theirs; kept importable from here)
    CHECKPOINT, DEFAULT, INCLUDE, LAUNCH, ORIGIN_KINDS, OVERRIDE, SESSION, VARY, Origin, Place, attributed,
    recorded_origins, written_origins)

class ComparisonError(HpcError):
    """What was asked cannot be compared: not an experiment's id, or not well formed."""


@dataclass(frozen=True)
class EffectiveConfig:
    """An experiment's session as it ran (`session`; None when its receipt
    records none, see `problems`) and each value's origin (`origins`, by
    place; a place with none: not known, see `problems`)."""

    #: Its graph id (`experiment:<launch>/<name>`).
    experiment: str
    launch: str
    #: Its name in its launch (`group/recipe/NNN`).
    name: str
    session: dict | None
    origins: Mapping[Place, Origin] = field(default_factory=dict)
    #: The file it was launched from (a mission file; a session file `naavik run` launched).
    mission_file: str | None = None
    #: Its session file, from the repository's root.
    session_file: str | None = None
    #: The commit its launch ran.
    commit: str | None = None
    #: The repository it was launched from (its root on this machine).
    repository: str | None = None
    problems: tuple[str, ...] = ()
    #: Its session file as written when it was launched, as its receipt keeps it (an `EffectiveConfig` as
    #: `written_session_files` gives one); None: its receipt keeps none (read from its repository when asked).
    as_written: "EffectiveConfig | None" = field(default=None, repr=False)
    #: What its code filled in where its session says nothing, as its receipt keeps it (`{"session_config":
    #: {setting: default}, "components": {implementation: {setting: default}}}`); None: its receipt keeps none.
    defaults: Mapping[str, Any] | None = field(default=None, repr=False)

    def origin_of(self, place: Iterable[str | int]) -> Origin | None:
        """The origin of the value at `place`: its own, the nearest value's
        holding it, or (a list or mapping) the one its values all have;
        None: not known, or its values come from more than one place."""
        place = tuple(place)
        for depth in range(len(place), 0, -1):
            if (found := self.origins.get(place[:depth])) is not None:
                return found
        within = {origin for leaf, origin in self.origins.items() if leaf[:len(place)] == place}
        return within.pop() if len(within) == 1 else None


def parts_of(experiment: str) -> tuple[str, str]:
    """(launch, name) of an experiment's graph id (`experiment:<launch>/<group>/<recipe>/<number>`)."""
    from naavik.graphs import joined_id_parts

    try:
        namespace, rest = joined_id_parts(experiment)
    except ValueError:
        namespace, rest = None, ""
    launch, _, name = rest.partition("/")
    if namespace != "experiment" or not launch or name.count("/") != 2:
        raise ComparisonError(f"{experiment!r} is not an experiment's id "
                              f"(experiment:<launch id>/<group>/<recipe>/<number>)")
    return launch, name


def effective_config(experiment: str, *, receipts_dir: str | Path | None = None) -> EffectiveConfig:
    """What the experiment `experiment` (its graph id) ran, and where each value comes from."""
    (config,) = effective_configs([experiment], receipts_dir=receipts_dir)
    return config


def effective_configs(experiments: Iterable[str], *, receipts_dir: str | Path | None = None
                      ) -> tuple[EffectiveConfig, ...]:
    """`effective_config` of each of `experiments`, each launch's receipt and files read once (and kept while
    its receipt stays as it is: read, never changed, by whoever asks).
    NotFound for a launch with no receipt here, or an experiment its receipt does not have."""
    launches: dict[str, _Launch] = {}
    found = []
    for experiment in experiments:
        launch, name = parts_of(experiment)
        if launch not in launches:
            launches[launch] = _launch(launch, receipts_dir)
        found.append(launches[launch].config(experiment, name))
    return tuple(found)


def launch_experiments(launch: str, *, receipts_dir: str | Path | None = None) -> tuple[str, ...]:
    """The names of the experiments whose sessions the receipt of `launch` records (none: it records none).
    NotFound for a launch with no receipt here."""
    return tuple(_launch(launch, receipts_dir).sessions or ())


def is_analysis(config: EffectiveConfig) -> bool:
    """Whether `config` runs an analysis session (`session_type: analysis`)."""
    session = config.session if isinstance(config.session, dict) else {}
    sessions = session.get("sessions")
    entry = sessions[0] if isinstance(sessions, list) and sessions and isinstance(sessions[0], dict) else session
    return str(entry.get("session_type", "training")).strip() == "analysis"


#: How many launches are kept as read (the least recently asked forgotten first), and session files as written.
KEPT_LAUNCHES = 64
KEPT_FILES = 256
#: A launch as read, by its receipt's path and how that file stands: what a launch ran is in its receipt and in
#: its repository at the commit it ran, so nothing kept is stale while the receipt is as it was.
_kept_launches: OrderedDict[tuple[str, int, int], "_Launch"] = OrderedDict()
#: A session file as written, by its repository, commit and path: a commit's files never change.
_kept_files: OrderedDict[tuple[str, str, str], Any] = OrderedDict()
_keeping = threading.Lock()


def _kept(store: OrderedDict, key, limit: int, make):
    with _keeping:
        if key in store:
            store.move_to_end(key)
            return store[key]
    made = make()
    with _keeping:
        store[key] = made
        while len(store) > limit:
            store.popitem(last=False)
    return made


def _launch(launch: str, receipts_dir) -> "_Launch":
    """The launch `launch` as read (`_Launch`), kept while its receipt stays as it is."""
    from naavik.launcher.services.receipt import default_receipts_dir

    path = Path(launch)
    if not path.is_file():
        path = Path(receipts_dir or default_receipts_dir()) / f"{launch}.json"
    try:
        stands = path.stat()
    except OSError:
        return _Launch(launch, receipts_dir)            # no receipt: said as reading it says it
    return _kept(_kept_launches, (str(path.resolve()), stands.st_mtime_ns, stands.st_size), KEPT_LAUNCHES,
                 lambda: _Launch(launch, receipts_dir))


def written_session_files(configs: Iterable[EffectiveConfig]) -> tuple[EffectiveConfig | None, ...]:
    """The session file of each of `configs` as written at the commit its
    launch ran, with its includes (one object per file and commit): an
    `EffectiveConfig` whose `experiment` is `<session file>@<commit>` and
    `name` empty, each value's origin the file that sets it (`session`,
    `include`; a placeholder `launch`, as written, as an experiment's value
    filled in from it is). As its receipt keeps it (`EffectiveConfig.as_written`);
    else read from its repository. None when that cannot be known: its launch records
    no session file, commit or repository, or the file cannot be read then."""
    from naavik.config_files.edits import start_resolved_edit
    from naavik.config_files.loading import RepositoryFiles
    from naavik.launcher.ports.repository import GitRepository

    repositories: dict[str, Any] = {}
    made: dict[tuple, EffectiveConfig | None] = {}
    found: list[EffectiveConfig | None] = []
    for config in configs:
        key = (config.repository, config.commit, config.session_file)
        if config.as_written is not None:
            found.append(made.setdefault(key, config.as_written))
            continue
        if None in key:
            found.append(None)
            continue
        if key not in made:
            made[key] = None

            def read(config=config):
                if config.repository not in repositories:
                    repositories[config.repository] = GitRepository(Path(config.repository))
                repository = repositories[config.repository]
                return start_resolved_edit(config.session_file, reader=RepositoryFiles(
                    lambda path: repository.read(config.commit, path)))[1]

            try:
                resolved = _kept(_kept_files, key, KEPT_FILES, read)
            except (HpcError, ValueError, OSError):
                pass
            else:
                made[key] = EffectiveConfig(
                    experiment=f"{config.session_file}@{config.commit}", launch=config.launch, name="",
                    session=resolved.session, origins=written_origins(resolved, config.session_file),
                    mission_file=config.mission_file, session_file=config.session_file, commit=config.commit,
                    repository=config.repository)
        found.append(made[key])
    return tuple(found)


def session_file_now(root: str | Path, path: str) -> EffectiveConfig:
    """The session file at `path` (from the repository's root `root`) as it is written now in the working tree,
    with its includes: as `written_session_files` gives a launch's, its `experiment` `<path>@` (no commit), for
    `structure.configuration_graph`'s `files`. ComparisonError when it does not read as a session."""
    from naavik.config_files.edits import start_resolved_edit
    from naavik.config_files.loading import RepositoryFiles

    base = Path(root)

    def read(relative: str) -> bytes | None:
        try:
            return (base / relative).read_bytes()
        except (FileNotFoundError, IsADirectoryError, NotADirectoryError):
            return None

    try:
        resolved = start_resolved_edit(path, reader=RepositoryFiles(read))[1]
    except (HpcError, ValueError, OSError) as error:
        raise ComparisonError(f"{path} does not read as a session file: {error}") from error
    if not isinstance(resolved.session, dict):
        raise ComparisonError(f"{path} does not read as a session file")
    return EffectiveConfig(experiment=f"{path}@", launch="", name="", session=resolved.session,
                           origins=written_origins(resolved, path), session_file=path, repository=str(base))


_UNREAD = object()


class _Launch:
    """One launch's receipt, its recorded sessions and its mission file as launched, read once."""

    def __init__(self, launch: str, receipts_dir) -> None:
        from naavik.launcher.actions.receipts import load_receipt
        from naavik.launcher.services.mission_file_versions import launched_file
        from naavik.launcher.services.receipt import recorded_defaults, recorded_sessions

        self.launch = launch
        self._repository = None
        _, self.receipt = load_receipt(launch, Path(receipts_dir) if receipts_dir is not None else None)
        self.sessions = recorded_sessions(self.receipt)
        self.content = launched_file(self.receipt)
        self.problems: list[str] = []
        #: What the receipt keeps of what ran (None: made before receipts kept it).
        self.recorded = recorded_origins(self.receipt)
        self.defaults = recorded_defaults(self.receipt) or {}
        self._manifest: Any = _UNREAD
        self._resolved: dict[str, Any] = {}
        self._written: dict[str, EffectiveConfig] = {}
        self._configs: dict[str, EffectiveConfig] = {}

    @property
    def manifest(self):
        """The mission file as launched, parsed when first asked (a launch whose receipt keeps its origins never
        asks); None: it cannot be read (a problem said), or the receipt records no sessions."""
        if self._manifest is _UNREAD:
            self._manifest = self._mission() if self.sessions is not None else None
        return self._manifest

    def _mission(self):
        """The mission file as launched, parsed; None (a problem said) when it cannot be read."""
        content = self.content
        text = content.generated_mission_file if content.generated_from else content.text
        if text is None:
            self.problems.append(f"where its values come from is not known: the mission file as launched cannot "
                                 f"be read ({content.problem or 'its receipt keeps no mission file'})")
            return None
        try:
            return _parsed_mission(text, content.path or "mission.yaml", self._read)
        except (HpcError, ValueError) as error:
            self.problems.append(f"where its values come from is not known: the mission file as launched does not "
                                 f"parse ({error})")
            return None

    def _read(self, path: str) -> bytes | None:
        """`path` at the commit the launch ran, from its repository."""
        from naavik.launcher.ports.repository import GitRepository

        root, commit = self.receipt.get("repository"), self.content.commit
        if not isinstance(root, str) or not root or not commit:
            raise ValueError("its receipt does not record its repository and commit")
        if self._repository is None:
            self._repository = GitRepository(Path(root))
        return self._repository.read(commit, path)

    def config(self, experiment: str, name: str) -> EffectiveConfig:
        """The experiment `name` as it ran, made once."""
        if name not in self._configs:
            self._configs[name] = self._config(experiment, name)
        return self._configs[name]

    def _config(self, experiment: str, name: str) -> EffectiveConfig:
        made = {"experiment": experiment, "launch": self.launch, "name": name,
                "mission_file": self.content.path, "commit": self.content.commit,
                "repository": self.receipt.get("repository") if isinstance(self.receipt.get("repository"), str) else None}
        if self.sessions is None:
            return EffectiveConfig(**made, session=None, problems=(
                "its launch was made before receipts recorded each experiment's session",))
        if name not in self.sessions:
            raise NotFound(f"{self.launch} has no experiment {name} (it has: {', '.join(self.sessions)})")
        session = self.sessions[name]
        made["defaults"] = self.defaults.get(name)
        if self.recorded is not None and name in self.recorded.origins and name in self.recorded.session_files:
            session_file = self.recorded.session_files[name]
            return EffectiveConfig(**made, session=session, origins=self.recorded.origins[name],
                                   session_file=session_file, as_written=self._as_written(session_file, made))
        if self.manifest is None:
            return EffectiveConfig(**made, session=session, problems=tuple(self.problems))
        group_name, recipe_name, number = name.split("/")
        recipe = next((recipe for group in self.manifest.groups if group.name == group_name
                       for recipe in group.experiments if recipe.name == recipe_name), None)
        if recipe is None or not number.isdigit():
            return EffectiveConfig(**made, session=session, problems=(
                f"where its values come from is not known: the mission file as launched has no recipe "
                f"{recipe_name} in the job {group_name}",))
        files = recipe.configs or (recipe.config or self.manifest.training_config,)
        combinations = math.prod(len(entry.get("values") or ()) for entry in recipe.matrix) if recipe.matrix else 1
        session_file = files[(int(number) // max(combinations, 1)) % len(files)]
        made["session_file"] = session_file
        try:
            resolved = self._resolved_file(session_file)
        except (HpcError, ValueError) as error:
            return EffectiveConfig(**made, session=session, problems=(
                f"where its values come from is not known: {session_file} cannot be read as launched ({error})",))
        mission = None if self.content.generated_from else self.content.path
        origins = attributed(session, resolved, recipe, f"jobs.{group_name}.recipes[{recipe_name}]", session_file,
                              mission)
        return EffectiveConfig(**made, session=session, origins=origins)

    def _as_written(self, session_file: str, made: Mapping) -> EffectiveConfig | None:
        """The session file `session_file` as the receipt keeps it, one object per file."""
        if session_file not in self._written:
            if session_file not in self.recorded.written:
                return None
            session, origins = self.recorded.written[session_file]
            self._written[session_file] = EffectiveConfig(
                experiment=f"{session_file}@{made['commit']}", launch=self.launch, name="", session=session,
                origins=origins, mission_file=made["mission_file"], session_file=session_file,
                commit=made["commit"], repository=made["repository"])
        return self._written[session_file]

    def _resolved_file(self, path: str):
        """A session file and its includes at the launch's commit: the session and each value's file."""
        from naavik.config_files.edits import start_resolved_edit
        from naavik.config_files.loading import RepositoryFiles

        if path not in self._resolved:
            self._resolved[path] = start_resolved_edit(path, reader=RepositoryFiles(self._read))[1]
        return self._resolved[path]


def _parsed_mission(text: str, path: str, read):
    """A mission file's text parsed as compiling it does (earlier names, its project file read by `read`)."""
    from naavik.config_files.loading import read_yaml
    from naavik.launcher.config.names import mission_file_from_earlier
    from naavik.launcher.config.schema import parse_mission_file, parse_project, with_project

    raw = read_yaml(text.encode())
    raw, _, problems = mission_file_from_earlier(raw, path)
    if problems:
        raise ValueError("; ".join(problems))
    if isinstance(raw, Mapping) and isinstance(project_path := raw.get("project_file"), str):
        data = read(project_path)
        if data is None:
            raise ValueError(f"its project file {project_path} cannot be read")
        import yaml

        raw = with_project(raw, parse_project(yaml.safe_load(data), project_path), path, project_path)
    return parse_mission_file(raw, path)
