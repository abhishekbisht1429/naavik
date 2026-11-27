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

import os
from pathlib import Path
from typing import Annotated, Any, Literal

import yaml
from fastapi import APIRouter, Request
from pydantic import Field, model_validator

from naavik.bridge.api.errors import ApiError, ErrorProblem
from naavik.bridge.api.model import ApiModel
from naavik.bridge.api.paths import ConfinedFiles, confined
from naavik.bridge.api.v1.routing import FromDomain, domain_route
from naavik.config_files import yaml_loader
from naavik.launcher.config import edits
from naavik.launcher.config.address import parse_address
from naavik.launcher.errors import Location, Problem, ProblemKind

router = APIRouter(tags=["configs"])

CONFIG_SUFFIXES = (".yaml", ".yml")


def _root(request: Request) -> Path:
    return Path(request.app.state.settings.repository).resolve()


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


class MappingNode(ApiModel):
    kind: Literal["mapping"] = "mapping"
    entries: list[MappingEntry]


class ListNode(ApiModel):
    kind: Literal["list"] = "list"
    items: list[ConfigNode]


ConfigNode = Annotated[ScalarNode | MappingNode | ListNode, Field(discriminator="kind")]
MappingEntry.model_rebuild()
ListNode.model_rebuild()


def _tree(resolved: edits.ResolvedEdit, root: Path):
    def node(value: Any, path: tuple) -> Any:
        if isinstance(value, dict):
            return MappingNode(entries=[MappingEntry(key=str(key), node=node(item, (*path, key)))
                                        for key, item in value.items()])
        if isinstance(value, list):
            return ListNode(items=[node(item, (*path, index)) for index, item in enumerate(value)])
        text = resolved.texts.get(path) or edits.scalar_text(value)
        origin = resolved.origins.get(path)
        return ScalarNode(text=text.text, tag=text.tag, origin=None if origin is None else ValueOrigin(
            kind=origin.kind, file=_shown(origin.file, root), override=origin.override))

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


@domain_route(router, "/configs", list[SessionFileView])
def configs(request: Request):
    """The repository's session files: every `.yaml` / `.yml` file of its
    working tree with a session at its top."""
    root = _root(request)
    return edits.session_files(root, reader=ConfinedFiles([root]))


class ConfigSourceView(ApiModel):
    """A file a config is built from: its path, its content's hash, and the
    file that includes it (None: the file itself)."""

    path: str
    sha256: str
    included_by: str | None


class SessionComponentView(ApiModel):
    """A component the session lists: its instance name (its key), the
    registered component that implements it (the catalog's `name`), and the
    keys to its entry."""

    instance: str
    component: str
    path: list[str]


def _components(session: Any) -> list[SessionComponentView]:
    from naavik.launcher import framework

    if not isinstance(session, dict):
        return []
    return [SessionComponentView(instance=name, component=framework.registered_name_of(name),
                                 path=list(framework.find_entry_path(session, name) or (name,)))
            for name in framework.component_names(session)]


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
    problems: list[ErrorProblem]


def _sources(sources, root: Path) -> list[ConfigSourceView]:
    return [ConfigSourceView(path=_shown(source.path, root), sha256=source.sha256,
                             included_by=_shown(source.included_by, root)) for source in sources]


@domain_route(router, "/configs/{path:path}", ConfigView)
def config(path: str, request: Request):
    """A session file of the repository, as written and as the session it
    makes (its includes merged)."""
    root = _root(request)
    reader = ConfinedFiles([root])
    file = _existing(_config_file(path, root), path)
    edit = edits.start_edit(file, reader=reader)
    resolved = edits.resolve(edit, reader=reader)
    return ConfigView(path=_shown(str(file), root), sha256=edit.sources[0].sha256,
                      text=(reader.read(str(file)) or b"").decode("utf-8"),
                      sources=_sources(edit.sources, root), session=_tree(resolved, root),
                      components=_components(resolved.session),
                      problems=_problems(resolved.problems, root))


# -- edits -----------------------------------------------------------------------------------


class ScalarValue(ApiModel):
    """A scalar as text and YAML tag (`edits.ScalarText`)."""

    text: str
    tag: Literal["null", "bool", "int", "float", "str"]


class Override(ApiModel):
    """One override of an edit (a recipe's `{component?, path, value}`):
    a scalar as `value`, a mapping or list as YAML text (`value_yaml`), or
    `remove`; exactly one."""

    component: str | None = None
    path: str
    value: ScalarValue | None = None
    value_yaml: str | None = None
    remove: bool = False

    @model_validator(mode="after")
    def _one_change(self) -> "Override":
        given = (self.value is not None) + (self.value_yaml is not None) + self.remove
        if given != 1:
            raise ValueError("an override has exactly one of value, value_yaml, remove")
        return self

    def domain(self, index: int) -> dict:
        entry: dict = {"path": self.path}
        if self.component is not None:
            entry["component"] = self.component
        if self.remove:
            return {**entry, "remove": True}
        try:
            if self.value is not None:
                entry["value"] = edits.scalar_value(edits.ScalarText(self.value.text, self.value.tag))
            else:
                entry["value"] = yaml.load(self.value_yaml, Loader=yaml_loader())
        except (ValueError, yaml.YAMLError) as error:
            message = f"overrides[{index}]: {error}"
            raise ApiError(422, "invalid_request", message, [Problem(
                message, ProblemKind.INVALID_VALUE, self._location())]) from None
        return entry

    def _location(self) -> Location | None:
        """Where in the session the value goes: the path it sets (None for a
        component's, which is inside its entry, or a path not read)."""
        if self.component is not None:
            return None
        address, problems = parse_address({"path": self.path}, "path")
        if problems or address is None or not all(isinstance(segment, (str, int))
                                                  for segment in address.path):
            return None
        return Location(None, tuple(address.path))


class EditSource(ApiModel):
    """A file the edit started from, as `GET /configs/{path}` gave it."""

    path: str
    sha256: str


class Edit(ApiModel):
    """A session file (`base_file`), the files it was built from when the
    edit started, and the overrides on top."""

    base_file: str
    sources: list[EditSource]
    overrides: list[Override] = []

    def domain(self, root: Path) -> edits.ConfigEdit:
        from naavik.config_files import ConfigSource

        base = _existing(_config_file(self.base_file, root), self.base_file)
        sources = tuple(ConfigSource(str(confined(source.path, [root], what="config")),
                                     source.sha256, None) for source in self.sources)
        return edits.ConfigEdit(str(base), sources,
                                tuple(override.domain(index) for index, override in enumerate(self.overrides)))


class ResolvedView(ApiModel):
    """What an edit makes of its base now: the session as a tree (each
    value's origin), and its problems (a conflict when a file it started
    from changed since)."""

    session: ConfigNode
    components: list[SessionComponentView]
    problems: list[ErrorProblem]
    conflict: bool


@router.post("/configs/resolve", response_model=ResolvedView)
def resolve_edit(edit: Edit, request: Request) -> Any:
    """The session an edit makes, as its base is now."""
    root = _root(request)
    resolved = edits.resolve(edit.domain(root), reader=ConfinedFiles([root]), owned=())
    return ResolvedView(session=_tree(resolved, root), components=_components(resolved.session),
                        problems=_problems(resolved.problems, root), conflict=resolved.conflict)


class SaveAs(ApiModel):
    """Write `edit` as the session file `target` (the repository's): a new
    file, or an existing session file whose content's hash is
    `expected_sha256` (as read)."""

    edit: Edit
    target: str
    expected_sha256: str | None = None


class Saved(ApiModel):
    path: str
    sha256: str


def _writable(target: str, root: Path) -> Path:
    """`target` resolved, if the editor may write it (security rule 7)."""
    from naavik.launcher.config.schema import PROJECT_FILE

    resolved = _config_file(target, root)
    relative = resolved.relative_to(root)
    if relative.parts[0] == ".git":
        raise ApiError(403, "not_writable", "the editor never writes inside .git/")
    if relative == Path(PROJECT_FILE):
        raise ApiError(403, "not_writable", f"the project file ({PROJECT_FILE}) is not edited here")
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
    written = edits.save_session_file(edit, target, expected_sha256=save.expected_sha256)
    return Saved(path=_shown(written.path, root), sha256=written.sha256)


# -- launching an edit -----------------------------------------------------------------------


def checked_edit(edit: Edit, root: Path) -> edits.ConfigEdit:
    """`edit` in the domain's terms, refused (PlanError, every problem: a
    conflict when a file it started from changed) unless it applies as its
    files are now, inside the repository."""
    from naavik.launcher.errors import PlanError

    domain = edit.domain(root)
    resolved = edits.resolve(domain, reader=ConfinedFiles([root]))
    if resolved.problems:
        raise PlanError(list(resolved.problems))
    return domain


class LaunchRequest(ApiModel):
    """Launch an edit as a mission of one experiment (`naavik launch
    --session`): on `host` (None: the project's, else the default one)."""

    edit: Edit
    host: str | None = None
    note: str | None = None
    gpus: int | None = None
    walltime: str | None = None
    fresh_env: bool = False


def prepare_launch(request: LaunchRequest, root: Path, report, *, fetch_here: bool):
    """What launching `request` would do (`actions.missions.
    prepare_session_launch`), compiled with every check."""
    from naavik.launcher.__main__ import WorkstationFacts
    from naavik.launcher.actions.hosts import HostSelection
    from naavik.launcher.actions.missions import prepare_session_launch

    edit = checked_edit(request.edit, root)
    return prepare_session_launch(
        Path(edit.base_file), HostSelection(host=request.host), facts_for=WorkstationFacts,
        report=report, override_entries=edit.overrides, note=request.note, gpus=request.gpus,
        walltime=request.walltime, fresh_env=request.fresh_env, fetch_here=fetch_here)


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
    from naavik.bridge.api.v1.routing import Reading
    from naavik.launcher.errors import PlanError

    root = _root(http)
    try:
        plan = prepare_launch(request, root, Reading().arguments["report"], fetch_here=False)
    except PlanError as error:
        return Checked(problems=_problems(error.located, root), would_do=[])
    return Checked(problems=[], would_do=list(plan.would_do))
