"""What an experiment ran: its session as its launch's receipt recorded it
(`receipt.recorded_sessions`), and where each of its values comes from.

The compiler keeps no origins, so they are worked out after the fact, by
attribution: the mission file and the experiment's session file (with its
includes) are read at the commit the launch ran, and each value of the
recorded session is put down to the last of the compiler's layers that
wrote its place (`compile.compiler._expand`): the recipe's `vary`, then its
`from_mission` checkpoint (`into`), then its `overrides`; else the file
that sets it, when the value is still the file's; else the launch itself
(host paths, dataset roots, checkpoint references, rewrites filled in when
it was launched). Nothing is compiled again."""

from __future__ import annotations

import math
import threading
from collections import OrderedDict
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any, Iterable, Mapping

from naavik.launcher.errors import HpcError, NotFound

#: The kinds of origin (`Origin.kind`).
SESSION, INCLUDE, OVERRIDE, VARY, CHECKPOINT, LAUNCH = "session", "include", "override", "vary", "checkpoint", "launch"
#: A setting the session leaves out, its default filled in (`config.config_comparison`).
DEFAULT = "default"
ORIGIN_KINDS = (SESSION, INCLUDE, OVERRIDE, VARY, CHECKPOINT, LAUNCH, DEFAULT)

#: A place in a session: its keys and list positions from the top.
Place = tuple[str | int, ...]


class ComparisonError(HpcError):
    """What was asked cannot be compared: not an experiment's id, or not well formed."""


@dataclass(frozen=True)
class Origin:
    """Where a value comes from. `kind`: `session` (the experiment's session
    file), `include` (a file it includes), `override` (the recipe's
    `overrides`), `vary` (the recipe's `vary`: the sweep), `checkpoint` (the
    recipe's `from_mission`: the checkpoint's path), `launch` (filled in when
    launched), `default` (left out, its default filled in when compared). `file`: the file that sets it (the mission file for a
    recipe's; None for a mission `naavik run` made, or the launch);
    `at`: where in the mission file (`jobs.G.recipes[R].vary[1]`);
    `as_written`: a value filled in when launched from a placeholder
    (`${path:NAME}`, `${dataset:NAME}`), as its file writes it."""

    kind: str
    file: str | None = None
    at: str | None = None
    as_written: str | None = None

    def describe(self) -> str:
        where = " ".join(part for part in (self.file, self.at) if part)
        return f"{self.kind} ({where})" if where else self.kind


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
    filled in from it is). None when that cannot be known: its launch records
    no session file, commit or repository, or the file cannot be read then."""
    from naavik.config_files.edits import start_resolved_edit
    from naavik.config_files.loading import RepositoryFiles
    from naavik.launcher.ports.repository import GitRepository

    repositories: dict[str, Any] = {}
    made: dict[tuple, EffectiveConfig | None] = {}
    found: list[EffectiveConfig | None] = []
    for config in configs:
        key = (config.repository, config.commit, config.session_file)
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
                    session=resolved.session, origins=_written_origins(resolved, config.session_file),
                    mission_file=config.mission_file, session_file=config.session_file, commit=config.commit,
                    repository=config.repository)
        found.append(made[key])
    return tuple(found)


def _written_origins(resolved, session_file: str) -> dict[Place, Origin]:
    origins: dict[Place, Origin] = {}
    for leaf, value in _leaves(resolved.session):
        base = resolved.origins.get(leaf)
        file = base.file if base is not None and base.file else session_file
        if isinstance(value, str) and "${" in value:
            origins[leaf] = Origin(LAUNCH, file, as_written=value)
        else:
            origins[leaf] = Origin(SESSION if file == session_file else INCLUDE, file)
    return origins


class _Launch:
    """One launch's receipt, its recorded sessions and its mission file as launched, read once."""

    def __init__(self, launch: str, receipts_dir) -> None:
        from naavik.launcher.actions.receipts import load_receipt
        from naavik.launcher.services.mission_file_versions import launched_file
        from naavik.launcher.services.receipt import recorded_sessions

        self.launch = launch
        self._repository = None
        _, self.receipt = load_receipt(launch, Path(receipts_dir) if receipts_dir is not None else None)
        self.sessions = recorded_sessions(self.receipt)
        self.content = launched_file(self.receipt)
        self.problems: list[str] = []
        self.manifest = self._mission() if self.sessions is not None else None
        self._resolved: dict[str, Any] = {}
        self._configs: dict[str, EffectiveConfig] = {}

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
        origins = _attributed(session, resolved, recipe, f"jobs.{group_name}.recipes[{recipe_name}]", session_file,
                              mission)
        return EffectiveConfig(**made, session=session, origins=origins)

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


def _attributed(session: dict, resolved, recipe, at: str, session_file: str, mission: str | None
                ) -> dict[Place, Origin]:
    """Each leaf of `session` (an experiment's, as recorded) and its origin (see the module)."""
    from naavik.config_files import address as addresses

    def places(entries, field_name: str, kind: str) -> list[tuple[Place, Origin]]:
        found = []
        for index, entry in enumerate(entries):
            parsed, _ = addresses.parse_entries([entry], field_name, f"{at}.{kind}", resolved.session)
            for target, _value in parsed:
                where = addresses.concrete_path(session, target)
                if where is not None:
                    found.append((where, Origin(kind, mission, f"{at}.{'vary' if kind == VARY else 'overrides'}"
                                                              f"[{index}]")))
        return found

    # The compiler's last layer first: the first to cover a place wrote its value.
    layers = places(recipe.matrix, "values", VARY)
    if recipe.from_mission is not None:
        target, _ = addresses.parse_address(recipe.from_mission.into, f"{at}.from_mission.into")
        where = None if target is None else addresses.concrete_path(session, target)
        if where is not None:
            layers.append((where, Origin(CHECKPOINT, mission, f"{at}.from_mission ({recipe.from_mission.id})")))
    layers += places(recipe.overrides, "value", OVERRIDE)

    origins: dict[Place, Origin] = {}
    for leaf, value in _leaves(session):
        written = next((origin for where, origin in layers if leaf[:len(where)] == where), None)
        if written is None:
            base = resolved.origins.get(leaf)
            as_written = _at(resolved.session, leaf)
            if base is not None and base.kind == "base" and _same(as_written, value):
                written = Origin(SESSION if base.file == session_file else INCLUDE, base.file)
            elif base is not None and base.kind == "base" and isinstance(as_written, str) and "${" in as_written:
                written = Origin(LAUNCH, base.file, as_written=as_written)
            else:
                written = Origin(LAUNCH)
        origins[leaf] = written
    return origins


_ABSENT = object()


def _leaves(value: Any, place: Place = ()) -> Iterable[tuple[Place, Any]]:
    """The places of `value`'s scalars and empty containers, with them."""
    if isinstance(value, Mapping) and value:
        for key, item in value.items():
            yield from _leaves(item, (*place, key))
    elif isinstance(value, list) and value:
        for index, item in enumerate(value):
            yield from _leaves(item, (*place, index))
    else:
        yield place, value


def _at(value: Any, place: Place) -> Any:
    for key in place:
        if isinstance(value, Mapping) and key in value:
            value = value[key]
        elif isinstance(value, list) and isinstance(key, int) and 0 <= key < len(value):
            value = value[key]
        else:
            return _ABSENT
    return value


def _same(left: Any, right: Any) -> bool:
    """Equal and of one type (1 is not True, nor 1.0), as receipts tell values apart."""
    return type(left) is type(right) and left == right
