"""The repository's session files, read and edited (`launcher.config.
edits`): listed, read as a tree of values (each scalar as written, with
where it comes from), an edit resolved (the base plus overrides), and an
edit saved as a session file.

Every path is the repository's (relative to its root) and checked inside
it (security rule 7): a config is read only there, includes too; it is
written only as a `.yaml` / `.yml` session file there, never the project
file or `.git/`, and an existing file only when it is a session file and
`expected_sha256` is its content's hash as read."""

from __future__ import annotations

import json
import threading
from pathlib import Path
from collections.abc import Callable
from typing import Annotated, Any, Literal

from fastapi import APIRouter, Depends, Request
from pydantic import ConfigDict, Field, model_validator

from naavik.bridge.api.errors import ApiError, ErrorProblem
from naavik.bridge.api.model import ApiModel
from naavik.bridge.api.paths import ConfinedFiles, confined
from naavik.bridge.api.v1.routing import FromDomain, Reading, Reported, domain_route
from naavik.config_files import edits
from naavik.engine_options import ENGINE_OPTION_DEFAULTS

#: How a launch takes the code (`naavik launch --code-from`): the commit
#: made, or the working tree as a snapshot commit on HEAD.
CodeFrom = Literal["commit", "working_tree"]

router = APIRouter(tags=["configs"])

CONFIG_SUFFIXES = (".yaml", ".yml")


def _root(request: Request) -> Path:
    return Path(request.app.state.settings.repository).resolve()


_graph_made = threading.Lock()


def _config_file_graph(request: Request):
    """The repository's config file graph with its kinds (`REPOSITORY_KINDS`),
    read through `ConfinedFiles`: one `ConfigFileGraphCache` per app, so the
    requests listing files at once (a canvas opening asks three) share one
    read, and later ones read again only once a config file changed."""
    from naavik.config_files.graph import ConfigFileGraphCache
    from naavik.launcher.config.config_file_kinds import REPOSITORY_KINDS

    state = request.app.state
    with _graph_made:
        if getattr(state, "config_file_graph", None) is None:
            root = _root(request)
            state.config_file_graph = ConfigFileGraphCache(root, REPOSITORY_KINDS, reader=ConfinedFiles([root]))
    return state.config_file_graph.graph()


def _shown(path: str | None, root: Path) -> str | None:
    """A path as the API shows it: relative to the repository."""
    if path is None:
        return None
    resolved = Path(path).resolve()
    return resolved.relative_to(root).as_posix() if resolved.is_relative_to(root) else str(resolved)


def _config_file(path: str, root: Path) -> Path:
    """`path` (the repository's) resolved, a `.yaml` / `.yml` file there."""
    resolved = confined(path, [root], what="config")
    if resolved.suffix not in CONFIG_SUFFIXES:
        raise ApiError(403, "not_a_config", f"{path!r} is not a .yaml or .yml file")
    return resolved


def _existing(file: Path, path: str) -> Path:
    from naavik.launcher.errors import NotFound

    if not file.is_file():
        raise NotFound(f"no config {path!r} in the repository")
    return file


# -- the tree of values ----------------------------------------------------------------------


class ValueOrigin(FromDomain):
    """Where a value comes from (`edits.Origin`): `base` (set by `file`),
    `override` (the edit's override number `override`), or `framework`."""

    kind: str
    file: str | None
    override: int | None


class ScalarNode(ApiModel):
    """A scalar as written (`text`) and what it reads as (`tag`: null,
    bool, int, float, str): never a bare number, so `3e-4` stays `3e-4`."""

    kind: Literal["scalar"] = "scalar"
    text: str
    tag: str
    origin: ValueOrigin | None


class MappingEntry(ApiModel):
    key: str
    node: ConfigNode


class CollectionNode(ApiModel):
    """An empty collection has its own origin. Other collections get theirs from their contents."""

    model_config = ConfigDict(json_schema_serialization_defaults_required=False)
    origin: ValueOrigin | None = None


class MappingNode(CollectionNode):
    kind: Literal["mapping"] = "mapping"
    entries: list[MappingEntry]


class ListNode(CollectionNode):
    kind: Literal["list"] = "list"
    items: list[ConfigNode]


ConfigNode = Annotated[ScalarNode | MappingNode | ListNode, Field(discriminator="kind")]
MappingEntry.model_rebuild()
ListNode.model_rebuild()


def _tree(resolved: edits.ResolvedEdit, root: Path):
    def node(value: Any, path: tuple) -> Any:
        source = resolved.origins.get(path)
        origin = None if source is None else ValueOrigin(
            kind=source.kind, file=_shown(source.file, root), override=source.override)
        if isinstance(value, dict):
            return MappingNode(entries=[MappingEntry(key=str(key), node=node(item, (*path, key)))
                                        for key, item in value.items()], origin=origin)
        if isinstance(value, list):
            return ListNode(items=[node(item, (*path, index)) for index, item in enumerate(value)], origin=origin)
        text = resolved.texts.get(path) or edits.scalar_text(value)
        return ScalarNode(text=text.text, tag=text.tag, origin=origin)

    return node(resolved.session, ())


def _problems(problems, root: Path) -> list[dict]:
    shown = []
    for problem in problems:
        data = problem.as_json()
        if data.get("location") and data["location"].get("file"):
            data["location"] = {**data["location"], "file": _shown(data["location"]["file"], root)}
        shown.append(data)
    return shown


# -- listing and reading ---------------------------------------------------------------------


class SessionFileView(FromDomain):
    """A session file of the repository (`edits.SessionFile`)."""

    path: str
    #: Why it cannot be loaded; None when it loads.
    problem: str | None
    #: Its session's type (`training` when it names none); None when it does not load.
    session_type: str | None


@domain_route(router, "/configs", list[SessionFileView])
def configs(request: Request):
    """The repository's session files: every `.yaml` / `.yml` file of its
    working tree with a session at its top."""
    root = _root(request)
    return edits.session_files(root, reader=ConfinedFiles([root]))


class ConfigSourceView(ApiModel):
    """A file a config is built from: its path, its content's hash, the
    file that includes it (None: the file itself), and the components taken
    from it by an `includes` item taking only some (None: all of it)."""

    path: str
    sha256: str
    included_by: str | None
    components: list[str] | None = None


class SessionComponentView(FromDomain):
    """A component the session lists (`edits.SessionComponent`): its
    instance name (its key), the registered component that implements it
    (the catalog's `name`), and the keys to its entry."""

    instance: str
    component: str
    path: list[str]


def _components(resolved: edits.ResolvedEdit) -> list[SessionComponentView]:
    return [SessionComponentView.model_validate(component) for component in resolved.components]


def _shared(resolved: edits.ResolvedEdit, root) -> dict[str, list[str]]:
    return {instance: [_shown(file, root) for file in files] for instance, files in resolved.shared.items()}


class ConfigView(ApiModel):
    """A session file: its text as written, its content's hash (what a save
    over it expects), the files it is built from, and the session they make
    as a tree."""

    path: str
    sha256: str
    text: str
    sources: list[ConfigSourceView]
    session: ConfigNode
    components: list[SessionComponentView]
    #: The components files the session includes give, by instance, each with those files (`edits.ResolvedEdit.shared`).
    shared: dict[str, list[str]]
    problems: list[ErrorProblem]
    #: What stops the session from launching but not an edit of it.
    launch_problems: list[ErrorProblem] = []


def _sources(sources, root: Path) -> list[ConfigSourceView]:
    return [ConfigSourceView(path=_shown(source.path, root), sha256=source.sha256,
                             included_by=_shown(source.included_by, root),
                             components=None if source.components is None else list(source.components))
            for source in sources]


@domain_route(router, "/configs/{path:path}", ConfigView)
def config(path: str, request: Request):
    """A session file of the repository, as written and as the session it
    makes (its includes merged)."""
    root = _root(request)
    reader = ConfinedFiles([root])
    file = _existing(_config_file(path, root), path)
    edit, resolved = edits.start_resolved_edit(file, reader=reader)
    return ConfigView(path=_shown(str(file), root), sha256=edit.sources[0].sha256,
                      text=(reader.read(str(file)) or b"").decode("utf-8"),
                      sources=_sources(edit.sources, root), session=_tree(resolved, root),
                      components=_components(resolved), shared=_shared(resolved, root),
                      problems=_problems(resolved.problems, root),
                      launch_problems=_problems(resolved.launch_problems, root))


class MissionAddress(ApiModel):
    """How a mission file's `overrides` / `vary` names a value of a session
    (`address.address_of`): `{component, path}` inside a component listed
    in a group, else the path from the session's top; a list item as
    `{key: value}`."""

    component: str | None = None
    path: list[str | dict[str, Any]]


class PlaceAddress(ApiModel):
    #: The keys and list positions to the place, as the session's tree has them.
    at: list[str | int]
    address: MissionAddress
    #: The JSON Schema of the value there, where its field is known (a component's parameter,
    #: an import's checkpoint); None otherwise.
    field_schema: dict[str, Any] | None = None
    #: The session file leaves the value there to its launch (`ask_at_launch`): a mission's recipe
    #: gives it by an override or a vary, a launch of the file by itself asks for it.
    asked: bool = False
    #: The key there is deprecated, and what to do instead; None when it is not.
    deprecated: str | None = None


class SessionAddresses(ApiModel):
    """Every place of a session file a mission file can name, with its
    address (what is in a list item with no key naming it is left out,
    unless it is asked at launch: then by the item's position)."""

    path: str
    places: list[PlaceAddress]


@domain_route(router, "/session-addresses/{path:path}", SessionAddresses)
def session_addresses(path: str, request: Request):
    """The address a mission file writes for each place of the session a
    session file makes (its includes merged)."""
    from naavik.components.json_schema import DEPRECATION_KEYWORD
    from naavik.config_files import address as addresses
    from naavik.session.ask_at_launch import is_asked

    root = _root(request)
    reader = ConfinedFiles([root])
    file = _existing(_config_file(path, root), path)
    session = edits.start_resolved_edit(file, reader=reader)[1].session
    schema_of = _field_schemas(session, root)
    places = []

    def walk(value: Any, at: tuple) -> None:
        asked = is_asked(value)     # someone has to give it, so it is there even if only its position names it
        if at and (found := addresses.address_of(session, at, by_position=asked)) is not None:
            schema = schema_of(at)
            places.append(PlaceAddress(at=list(at), address=MissionAddress.model_validate(found.as_json()),
                                       field_schema=schema,
                                       asked=asked, deprecated=(schema or {}).get(DEPRECATION_KEYWORD)))
        if isinstance(value, dict):
            for key, item in value.items():
                walk(item, (*at, key))
        elif isinstance(value, list):
            for index, item in enumerate(value):
                walk(item, (*at, index))

    walk(session, ())
    return SessionAddresses(path=_shown(str(file), root), places=places)


def _field_schemas(session: Any, root) -> Callable[[tuple], dict | None]:
    """`schema_of(at)`: the JSON Schema of the field at the place `at` of
    `session` (keys and list positions from its top), when it is known: a
    component's parameter (its schema in the repository's catalog for the
    session's type and `components_package`; the component is the one whose
    entry holds the place, as the editor's form finds it), an import's
    checkpoint (`import_entry_schema`); None otherwise, or when the catalog
    cannot be read."""
    from naavik.components.isolated_project import read_catalog
    from naavik.session.imports import IMPORT_COMPONENTS_KEY, import_entry_schema

    session = session if isinstance(session, dict) else {}
    session_type = session.get("session_type") if isinstance(session.get("session_type"), str) else "training"
    config = session.get("session_config") if isinstance(session.get("session_config"), dict) else {}
    package = config.get("components_package") if isinstance(config.get("components_package"), str) else None
    try:
        catalog = read_catalog(root, session_type=session_type, components_package=package)
        schemas = {entry.name: entry.config_schema for entry in catalog.components}
    except Exception:       # the editor says what is wrong with the code; a place is then untyped
        schemas = {}
    # The innermost entry holding a place is its component's.
    components = sorted(edits.session_components(session), key=lambda found: -len(found.path))
    checkpoint = import_entry_schema()["properties"]["checkpoint"]

    def schema_of(at: tuple) -> dict | None:
        if len(at) >= 3 and at[0] == IMPORT_COMPONENTS_KEY and at[-1] == "checkpoint":
            return dict(checkpoint)
        for found in components:
            if at[:len(found.path)] == found.path and len(at) > len(found.path):
                return _schema_at(schemas.get(found.component), at[len(found.path):], _inside(session, found.path))
        return None

    return schema_of


def _inside(value: Any, at: tuple) -> Any:
    """What `value` holds at the place `at`; None when nothing is there."""
    for key in at:
        try:
            value = value[key]
        except (KeyError, IndexError, TypeError):
            return None
    return value


def _schema_at(root: dict | None, path: tuple, entry: Any) -> dict | None:
    """The schema at `path` (keys and list positions) in the schema `root`, of a component whose entry is
    `entry`: its references followed, what is inside `X | None` being X's, and the arguments of a class being
    those of the class the entry names beside them; None when it has none there. One that still refers to the
    definitions of `root` (`$ref`) has them too, so it can be read by itself."""
    from naavik.components.json_schema import CLASS_ARGUMENTS_KEYWORD

    def followed(node):
        reference = node.get("$ref") if isinstance(node, dict) else None
        if isinstance(reference, str) and reference.startswith("#/$defs/"):
            return (root.get("$defs") or {}).get(reference.removeprefix("#/$defs/"))
        return node

    def of_key(mapping: dict, key) -> dict | None:
        of_any = mapping.get("additionalProperties")
        return (mapping.get("properties") or {}).get(key) or (of_any if isinstance(of_any, dict) else None)

    node = root
    for depth, segment in enumerate(path):
        node = followed(node)
        kinds = []
        if isinstance(node, dict):
            kinds = [kind for kind in map(followed, node.get("anyOf") or ()) if kind != {"type": "null"}]
            node = kinds[0] if len(kinds) == 1 else node
        if not isinstance(node, dict):
            return None
        if isinstance(segment, int):
            node = node.get("items")
            continue
        # One of several mappings: what each that has the key says of it, when they say the same.
        held = [of_key(kind, segment) for kind in (kinds if len(kinds) > 1 else [node]) if isinstance(kind, dict)]
        held = [field for field in held if field is not None]
        node = held[0] if held and all(field == held[0] for field in held) else None
        classes = node.get(CLASS_ARGUMENTS_KEYWORD) if isinstance(node, dict) else None
        if classes:
            named = _inside(entry, (*path[:depth], classes["named_by"]))
            chosen = classes["classes"].get(named) if isinstance(named, str) else None
            node = {**(chosen or {key: value for key, value in node.items() if key != CLASS_ARGUMENTS_KEYWORD}),
                    **{key: node[key] for key in ("description",) if key in node}}
    node = followed(node)
    if not isinstance(node, dict):
        return None
    definitions = {"$defs": root["$defs"]} if "$defs" in root and '"$ref"' in json.dumps(node) else {}
    return {**{key: value for key, value in node.items() if key != "$defs"}, **definitions}


class LaunchDefaults(Reported):
    """What launching a session runs with where nothing is chosen
    (`actions.missions.SessionLaunchDefaults`)."""

    host: str
    host_from: Literal["chosen", "project", "hosts_file"]
    scheduler: str
    code_from: CodeFrom
    #: None: the host's whole GPU pool.
    gpus: int | None
    walltime: str | None
    cpus: int | None
    memory: str | None
    #: A builtin host's pool as the hosts file writes it.
    gpu_pool: str | None
    #: Why the host takes no session as it is (a mission file is needed).
    refused: str | None
    engine_options: dict[str, float] = Field(default_factory=ENGINE_OPTION_DEFAULTS.copy)


@domain_route(router, "/launch-defaults/{path:path}", LaunchDefaults)
def launch_defaults(path: str, request: Request, host: str | None = None, reading: Reading = Depends()):
    """What launching the session file would run with on `host` (None: the
    project's, else the default one) where nothing else is chosen."""
    from dataclasses import replace

    from naavik.launcher.actions.missions import session_launch_defaults

    file = _existing(_config_file(path, _root(request)), path)
    return session_launch_defaults(file, replace(reading.arguments["selection"], host=host), reading.arguments["report"])


# -- edits -----------------------------------------------------------------------------------




class ScalarValue(ApiModel):
    """A scalar as text and YAML tag (`edits.ScalarText`)."""

    text: str
    tag: Literal["null", "bool", "int", "float", "str"]


class Override(ApiModel):
    """One override of an edit (`edits.OverrideText`): a scalar as `value`,
    a mapping or list as YAML text (`value_yaml`), or `remove`; exactly one."""

    component: str | None = None
    path: str
    value: ScalarValue | None = None
    value_yaml: str | None = None
    remove: bool = False

    def domain(self) -> edits.OverrideText:
        scalar = None if self.value is None else edits.ScalarText(self.value.text, self.value.tag)
        return edits.OverrideText(self.path, self.component, scalar, self.value_yaml, self.remove)

    @classmethod
    def of(cls, override: edits.OverrideText) -> "Override":
        value = (None if override.scalar is None
                 else ScalarValue(text=override.scalar.text, tag=override.scalar.tag))
        return cls(component=override.component, path=override.path, value=value,
                   value_yaml=override.value_yaml, remove=override.remove)


class EditSource(ApiModel):
    """A file the edit started from, as `GET /configs/{path}` gave it."""

    path: str
    sha256: str


class IncludeComponentsView(ApiModel):
    """An `includes` item taking only some components of a file: the file
    (its path from the repository's root) and the components taken."""

    file: str
    components: list[str]


class Edit(ApiModel):
    """A session file (`base_file`), the files it was built from when the
    edit started, and the overrides on top; `includes`, shared files it is
    about to include besides (paths from the repository's root; an item
    with `components` takes only those)."""

    base_file: str
    sources: list[EditSource]
    overrides: list[Override] = []
    includes: list[str | IncludeComponentsView] = []

    def domain(self, root: Path) -> edits.ConfigEdit:
        from naavik.config_files import ConfigSource

        base = _existing(_config_file(self.base_file, root), self.base_file)
        sources = tuple(ConfigSource(str(confined(source.path, [root], what="config")),
                                     source.sha256, None) for source in self.sources)
        from naavik.config_files import INCLUDE_COMPONENTS_KEY, INCLUDE_FILE_KEY

        def item(include):
            if isinstance(include, str):
                return str(_existing(_config_file(include, root), include))
            return {INCLUDE_FILE_KEY: str(_existing(_config_file(include.file, root), include.file)),
                    INCLUDE_COMPONENTS_KEY: list(include.components)}

        includes = tuple(item(include) for include in self.includes)
        return edits.ConfigEdit(str(base), sources,
                                edits.override_entries_keeping_unreadable(
                                    override.domain() for override in self.overrides), includes)


class ResolvedView(ApiModel):
    """What an edit makes of its base now: the session as a tree (each
    value's origin), and its problems (a conflict when a file it started
    from changed since)."""

    session: ConfigNode
    components: list[SessionComponentView]
    #: The components files the session includes give, by instance, each with those files (`edits.ResolvedEdit.shared`).
    shared: dict[str, list[str]]
    problems: list[ErrorProblem]
    #: What stops the session it makes from launching but not the edit.
    launch_problems: list[ErrorProblem] = []
    conflict: bool


@router.post("/configs/resolve", response_model=ResolvedView)
def resolve_edit(edit: Edit, request: Request) -> Any:
    """The session an edit makes, as its base is now."""
    root = _root(request)
    resolved = edits.resolve(edit.domain(root), reader=ConfinedFiles([root]), owned=())
    return ResolvedView(session=_tree(resolved, root), components=_components(resolved), shared=_shared(resolved, root),
                        problems=_problems(resolved.problems, root),
                        launch_problems=_problems(resolved.launch_problems, root), conflict=resolved.conflict)


class SessionText(ApiModel):
    """A whole session as YAML text (as the editor's YAML view has it),
    edited over `edit`'s base: the overrides `edit` has are not used, the
    text is the session."""

    edit: Edit
    yaml: str


class OverridesView(ApiModel):
    """The fewest overrides that make a session from its base."""

    overrides: list[Override]


@router.post("/configs/overrides", response_model=OverridesView)
def overrides_of(body: SessionText, request: Request) -> Any:
    """The overrides that make the session `body.yaml` from the edit's
    base (as it is now; a conflict when a file it started from changed)."""
    root = _root(request)
    found = edits.overrides_from_text(body.edit.domain(root), body.yaml, reader=ConfinedFiles([root]))
    return OverridesView(overrides=[Override.of(override) for override in found])


class Saved(ApiModel):
    path: str
    sha256: str
    #: The version recording the save (`config_files.versions`); None: not
    #: recorded (saved without history, or nothing changed).
    version: str | None = None
    #: Why the save, written, was not recorded (the next save records it).
    history_problem: str | None = None


class SavingHistory(ApiModel):
    """A save request's history choice: `without_history` saves without
    recording it (when the history cannot record, a save is refused unless
    asked so)."""

    without_history: bool = False


def history_for(origin: str, request: SavingHistory | None = None):
    """How a save the bridge makes is recorded: from `origin` (the part of
    the control room saving), unless the request asks for no history."""
    from naavik.config_files.versions import History

    return History(origin=origin, record=not (request is not None and request.without_history))


def saved(path: str, sha256: str, history, root: Path) -> Saved:
    """A save's response: the file, and what its history recorded."""
    return Saved(path=_shown(path, root), sha256=sha256,
                 version=history.version.id if history.version is not None else None,
                 history_problem=history.problem)


class SaveAs(SavingHistory):
    """Write `edit` as the session file `target` (the repository's): a new
    file, or an existing session file whose content's hash is
    `expected_sha256` (as read)."""

    edit: Edit
    target: str
    expected_sha256: str | None = None


def writable_path(target: str, root: Path) -> Path:
    """`target` resolved, a `.yaml` / `.yml` file of the repository the
    bridge may write (security rule 7): never inside `.git/`, never the
    project file."""
    from naavik.launcher.config.schema import PROJECT_FILE

    resolved = _config_file(target, root)
    relative = resolved.relative_to(root)
    if relative.parts[0] == ".git":
        raise ApiError(403, "not_writable", "the editor never writes inside .git/")
    if relative == Path(PROJECT_FILE):
        raise ApiError(403, "not_writable", f"the project file ({PROJECT_FILE}) is not edited here")
    return resolved


def _writable(target: str, root: Path) -> Path:
    """`target` resolved, if the editor may write it as a session file."""
    resolved = writable_path(target, root)
    if resolved.exists() and not edits.is_session_file(resolved):
        raise ApiError(403, "not_writable", f"{target!r} exists and is not a session file; "
                       "the editor writes only session files")
    return resolved


@router.post("/configs", response_model=Saved, status_code=201)
def save_config(save: SaveAs, request: Request) -> Any:
    """Save an edit as a session file of the repository, the base's
    comments and text kept."""
    root = _root(request)
    target = _writable(save.target, root)
    edit = save.edit.domain(root)
    # Read once through the confined reader: nothing outside the
    # repository is part of what is written.
    edits.resolve(edit, reader=ConfinedFiles([root]), owned=())
    history = history_for("editor", save)
    written = edits.save_session_file(edit, target, expected_sha256=save.expected_sha256, root=root,
                                      history=history)
    return saved(written.path, written.sha256, history, root)


# -- launching an edit -----------------------------------------------------------------------


def checked_edit(edit: Edit, root: Path) -> edits.ConfigEdit:
    """`edit` in the domain's terms, refused unless it applies as its files
    are now, inside the repository (`edits.resolve_or_refuse`), and what it
    includes besides may be launched."""
    from naavik.launcher.errors import PlanError

    domain = edit.domain(root)
    reader = ConfinedFiles([root])
    resolved = edits.resolve_or_refuse(domain, reader=reader)
    if not domain.includes:
        return domain
    # Said here: as overrides, below, the compiler cannot tell which file set what.
    if resolved.launch_problems:
        raise PlanError(list(resolved.launch_problems))
    # The compiler launches the saved base with recipe overrides. Carry the
    # draft includes in those overrides so the launch matches its canvas.
    base = edits.ConfigEdit(domain.base_file, domain.sources)
    saved = edits.resolve_or_refuse(base, reader=reader)
    return base.with_overrides(edits.overrides_between(saved.session, resolved.session))


class AnalysedCheckpoints(ApiModel):
    """What a launch of an analysis session file analyses
    (`actions.missions.Analysed`): checkpoints of the launch `mission`,
    exactly one of those picked (`picks`: source experiment -> iterations),
    those a rule chooses (`rule`, of `experiments`; none: every one), and
    each experiment's newest when it ends (`when_it_ends`)."""

    mission: str
    picks: dict[str, list[int]] | None = None
    #: A `from_mission.checkpoint` rule: some of multiple_of, at_least,
    #: at_most, latest (`schema.CheckpointRule`), checked as a mission file's is.
    rule: dict[str, Any] | None = None
    experiments: list[str] = []
    when_it_ends: bool = False

    def domain(self):
        from naavik.launcher.actions.missions import Analysed

        return Analysed(self.mission, picks=self.picks, rule=self.rule, experiments=tuple(self.experiments),
                        when_it_ends=self.when_it_ends)


class LaunchRequest(ApiModel):
    """Launch an edit as a launch of one experiment (`naavik launch
    --session`; `note`, `gpus`, `walltime` are its), or a committed mission
    file of the repository (`naavik launch MISSION_FILE`; `jobs` / `recipes`
    select part of it): exactly one of `edit` and `mission_file`. On `host`
    (None: the project's, else the default one); `code_from` takes the code
    as `naavik launch --code-from` does (None: as the host says).
    `analysed`: the edit is an analysis session's, and this launch of its
    mission analyses these checkpoints, an experiment each. `overrides` and
    `vary`: more of an edit's launch, as a mission file's recipe holds them
    (`{component?, path, value}`, after the edit's own; `{component?, path,
    values}`: an experiment per combination of the values, of each
    checkpoint analysed), checked as a recipe's are; `selection_rules`:
    which of those combinations run (a recipe's; None: every one)."""

    edit: Edit | None = None
    analysed: AnalysedCheckpoints | None = None
    overrides: list[dict[str, Any]] = []
    vary: list[dict[str, Any]] = []
    selection_rules: dict[str, Any] | None = None
    mission_file: str | None = None
    jobs: list[str] = []
    recipes: list[str] = []
    host: str | None = None
    note: str | None = None
    gpus: int | None = None
    walltime: str | None = None
    fresh_env: bool = False
    code_from: CodeFrom | None = None
    engine_options: list[str] = []

    @model_validator(mode="after")
    def _one_subject(self) -> "LaunchRequest":
        if (self.edit is None) == (self.mission_file is None):
            raise ValueError("give exactly one of 'edit' and 'mission_file'")
        if self.edit is not None and (self.jobs or self.recipes):
            raise ValueError("'jobs' and 'recipes' select part of a mission file; an edit is one experiment")
        if self.mission_file is not None and self.analysed is not None:
            raise ValueError("'analysed' is an edit's; a mission file says what it analyses (from_mission)")
        if self.mission_file is not None and (self.overrides or self.vary or self.selection_rules is not None):
            raise ValueError("'overrides', 'vary' and 'selection_rules' are an edit's; a mission file's recipes say "
                             "their own")
        if self.mission_file is not None and any(
                value is not None for value in (self.note, self.gpus, self.walltime)):
            raise ValueError("'note', 'gpus' and 'walltime' are an edit's; a mission file sets its own")
        if self.engine_options:
            if self.mission_file is not None:
                raise ValueError("'engine_options' belong in the mission file for a mission launch")
            from naavik.launcher.config.topology import parse_engine_options

            _, problems = parse_engine_options(tuple(self.engine_options))
            if problems:
                raise ValueError("; ".join(problems))
        return self


def prepare_launch(request: LaunchRequest, root: Path, report, *, fetch_here: bool):
    """What launching `request` would do (`actions.missions.
    prepare_session_launch` or `prepare_mission_launch`), compiled with
    every check."""
    from naavik.launcher.__main__ import WorkstationFacts
    from naavik.launcher.actions.hosts import HostSelection
    from naavik.launcher.actions.missions import prepare_mission_launch, prepare_session_launch

    if request.mission_file is not None:
        file = _existing(_config_file(request.mission_file, root), request.mission_file)
        return prepare_mission_launch(
            file, HostSelection(host=request.host, code_from=request.code_from), facts_for=WorkstationFacts, report=report,
            jobs=request.jobs, recipes=request.recipes, fresh_env=request.fresh_env,
            fetch_here=fetch_here)
    edit = checked_edit(request.edit, root)
    return prepare_session_launch(
        Path(edit.base_file), HostSelection(host=request.host, code_from=request.code_from), facts_for=WorkstationFacts,
        report=report, fresh_env=request.fresh_env, fetch_here=fetch_here, **_session_launched(request, edit))


def _session_launched(request: LaunchRequest, edit: edits.ConfigEdit) -> dict:
    """What a launch of an edit runs, as `actions.missions` takes it (its
    `_session_mission`): the one reading of the request, for launching it
    and for checking it before (`launch_check`)."""
    return dict(override_entries=[*edit.overrides, *request.overrides], vary=request.vary,
                selection_rules=request.selection_rules,
                note=request.note, gpus=request.gpus, walltime=request.walltime,
                engine_options=request.engine_options,
                analysed=request.analysed.domain() if request.analysed else None)


class LaunchCheckRequest(LaunchRequest):
    """A launch of an edit (`LaunchRequest`, whatever it holds: its
    overrides, the values it varies, what it analyses), to check against the
    GPUs it would give its experiments on `host` with `gpus` (None: as the
    project or the host says)."""

    gpus: Annotated[int | None, Field(ge=0)] = None

    @model_validator(mode="after")
    def _an_edit(self) -> "LaunchCheckRequest":
        if self.edit is None:
            raise ValueError("an edit's launch is checked; a mission file's is compiled (`/configs/check`)")
        return self


class LaunchCheck(Reported):
    """What a launch's experiments ask of the GPUs it gives them
    (`actions.missions.SessionLaunchCheck`): the fewest they run with (the
    most any needs), and why those they would get do not fit (none: they
    do, or the host counts its pool itself)."""

    gpus_needed: int
    problems: list[str]


@router.post("/session-edits/launch-check", response_model=LaunchCheck)
def launch_check(asked: LaunchCheckRequest, request: Request, reading: Reading = Depends()) -> Any:
    """Check the launch `asked` describes against the GPUs it would give:
    the same request `launch` takes, read the same way
    (`_session_launched`), its experiments' sessions made as compiling makes
    them; nothing is compiled and no host is asked. Refused (PlanError) when
    a file the edit started from changed since."""
    from dataclasses import replace

    from naavik.launcher.actions.missions import session_launch_check

    root = _root(request)
    edit = checked_edit(asked.edit, root)
    # The launch runs the saved file with the edit's overrides as its recipe's: so does the check.
    saved = edits.resolve_or_refuse(edits.ConfigEdit(edit.base_file, edit.sources), reader=ConfinedFiles([root]))
    checked = session_launch_check(Path(edit.base_file), saved.session,
                                   replace(reading.arguments["selection"], host=asked.host),
                                   reading.arguments["report"], **_session_launched(asked, edit))
    return LaunchCheck(gpus_needed=checked.gpus_needed, problems=list(checked.problems), warnings=reading.warnings)


class Checked(ApiModel):
    """Whether an edit launches as it is (the compiler's every check, the
    configs checked with the repository's code in their own process): its
    problems, each where it is, or what launching it would do."""

    problems: list[ErrorProblem]
    would_do: list[str]


@router.post("/configs/check", response_model=Checked)
def check_edit(request: LaunchRequest, http: Request) -> Any:
    """Check an edit as `launch` would, launching nothing (no data is
    fetched)."""
    from naavik.launcher.errors import PlanError
    from naavik.launcher.compile.workstation_data import WorkstationDownloadsRequired

    root = _root(http)
    try:
        plan = prepare_launch(request, root, Reading().arguments["report"], fetch_here=False)
    except WorkstationDownloadsRequired as required:
        return Checked(problems=[], would_do=list(required.would_do))
    except PlanError as error:
        return Checked(problems=_problems(error.located, root), would_do=[])
    return Checked(problems=[], would_do=list(plan.would_do))
