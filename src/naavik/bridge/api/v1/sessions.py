"""The repository's config files as one graph, its sessions' execution
graphs, editing a session without its files (`config_files.session_edit`),
and new sessions where the project says (`config_files.new_files`).

Every path is the repository's (relative to its root) and checked inside it
(security rule 7). What needs the repository's code -- a planned execution
graph, the check of every session an edit affects -- is answered in a
separate process (`components.isolated_project`): project code never runs
in the bridge. A session edit writes only files the editor may write
(`configs.writable_path`: never inside `.git/`, never the project file).
"""

from __future__ import annotations

import functools
from pathlib import Path
from typing import Annotated, Any, Literal

from fastapi import APIRouter, Request
from pydantic import Discriminator, Tag, computed_field

from naavik.bridge.api.errors import ErrorProblem
from naavik.bridge.api.model import ApiModel
from naavik.bridge.api.paths import ConfinedFiles, confined
from naavik.bridge.api.v1.configs import (
    Edit,
    EditSource,
    Override,
    Saved,
    SavingHistory,
    _config_file,
    _config_file_graph,
    _existing,
    _problems,
    _root,
    _shown,
    history_for,
    saved,
    writable_path,
)
from naavik.bridge.api.v1.routing import FromDomain, domain_route
from naavik.components.catalog import SESSION_TYPES
from naavik.config_files import edits, session_edit
from naavik.session.config import TRAINING_SESSION_TYPE

router = APIRouter(tags=["sessions"])


# -- the config file graph -------------------------------------------------------------------


class ConfigFileView(FromDomain):
    """A config file of the repository (`graph.ConfigFile`): its `kind`
    (session, fragment, mission, project, requirements, other, missing), why
    it cannot be used (`problem`), a session's `session_type`, a mission's
    `runs_session_types` (those of the session files it runs, sorted; null:
    not a mission, or one running none or one that does not load), and when
    it was last changed on disk (`modified`, ISO 8601; null: missing), and
    the name the file gives itself (`declared_name`: a mission's `name`; null
    for the other kinds, and a file that gives none)."""

    path: str
    kind: str
    problem: str | None
    session_type: str | None
    modified: str | None
    runs_session_types: list[str] | None
    declared_name: str | None = None


class ReferenceView(ApiModel):
    """`source` names `target` by `relation` (includes, runs, uses_project,
    installs), written at `at` in `source` (None: not where it is written)."""

    source: str
    target: str
    relation: str
    at: list[str | int] | None


class ConfigFileGraphView(ApiModel):
    """Every config file of the repository and how they refer to each other."""

    files: list[ConfigFileView]
    references: list[ReferenceView]
    problems: list[ErrorProblem]


@router.get("/config-graph", response_model=ConfigFileGraphView)
def config_graph(request: Request) -> Any:
    """The repository's config file graph (`graph.read_config_file_graph`
    with the repository's kinds: missions and the project file too)."""
    root = _root(request)
    graph = _config_file_graph(request)
    return ConfigFileGraphView(
        files=[ConfigFileView.model_validate(item) for item in graph.files],
        references=[ReferenceView(source=item.source, target=item.target, relation=item.relation.name,
                                  at=None if item.at is None else list(item.at)) for item in graph.references],
        problems=_problems(graph.problems, root))


# -- the execution graph ---------------------------------------------------------------------


class ContextKeyView(FromDomain):
    """A context key and the name its component knows it by; `label` as
    the domain's (`ContextKey.label`), from either a key or its JSON."""

    name: str
    key: str

    @computed_field
    @property
    def label(self) -> str:
        from naavik.components.execution_graph import ContextKey

        return ContextKey(self.name, self.key).label


class DependencyView(FromDomain):
    category: str
    target: str


class AwaitedDependencyView(FromDomain):
    asked: str
    target: str
    #: The entries of the imports that may bring `target`.
    imports: list[str]


class ExecutionNodeView(FromDomain):
    """A component of the session (`execution_graph.ExecutionNode`)."""

    name: str
    id: str
    component: str
    category: str
    requires: list[DependencyView]
    wraps: list[str]
    activates: list[str]
    reads: list[ContextKeyView]
    writes: list[ContextKeyView]
    cadence: int | None
    #: Why context keys of it are not known before it is built (`reads` and
    #: `writes` hold those that are).
    keys_unknown: str | None
    #: Nothing is wrong then: a launch gives the settings they depend on.
    keys_at_launch: bool = False
    #: Why a step's place in the run order is not known.
    order_unknown: str | None = None
    cadence_unknown: bool
    #: A hook's tier (`outermost`, `default`): None for anything else.
    tier: str | None
    #: Why its values are refused, or it is not configured (an edit's graph
    #: places it anyway); None: it is configured and its values parse.
    config_problem: str | None = None
    #: Each deprecated key its config writes, and what to do instead: it
    #: still works, so it is never a problem.
    config_deprecations: list[str] = []
    #: What is deprecated in its code (how it says its context keys), and
    #: what to do instead: it still works too.
    code_deprecations: list[str] = []
    #: Why each dependency nothing fills is not (an edit's graph leaves it out).
    unfilled: list[str] = []
    #: Each dependency on what an import brings from a checkpoint not
    #: readable here: known when the session is built (a warning).
    unavailable: list[str] = []
    #: Each dependency on what an import brings from a checkpoint not read
    #: here (a launch's too, where nothing is wrong), and which may bring it.
    awaited: list[AwaitedDependencyView] = []
    #: A default instance the session does not write: the values it gets
    #: (writing its entry replaces them); None for anything else.
    default_config: dict[str, Any] | None = None
    #: An imported component: the config its checkpoint rebuilds it with, as
    #: recorded (what it does not set has its default); None: not readable.
    imported_config: dict[str, Any] | None = None
    #: Why nothing orders this step (an edit's graph runs it first).
    unplaced: str | None = None
    #: What else the session would refuse it for: a key another writes too, a
    #: cycle it is in, a cadence that cannot be (an edit's graph places it).
    refused: list[str] = []


class ExecutionEdgeView(FromDomain):
    source: str
    target: str
    #: requires, wraps, companion or reads (`asked`: the key).
    kind: str
    asked: str


class ExecutionCallView(FromDomain):
    node: str
    method: str


class SessionRoleBindingView(FromDomain):
    role: str
    target: str
    local_to: list[str]


class ConsumerBindingView(FromDomain):
    consumer: str
    role: str
    target: str


class DataflowKeyView(FromDomain):
    key: str
    writer: str | None
    readers: list[str]


class ImportedComponentView(FromDomain):
    instance: str
    entry: str


class ImportPreviewView(FromDomain):
    entry: str
    path: list[str | int]
    checkpoint: str | None
    problem: str | None = None
    #: A launch gives or finds its checkpoint (`ask_at_launch`, a launch's
    #: checkpoint not on this machine): nothing is wrong.
    at_launch: str | None = None
    #: What the session calls each resource it imports, as far as it is known
    #: before its checkpoint is read.
    instances: list[str] = []
    #: `problem` is the import's, not its checkpoint not being here: a launch refuses it.
    refused: bool = False

    @computed_field
    @property
    def instance(self) -> str | None:
        """The first of `instances` (`ImportPreview.instance`); None: none is known."""
        return next(iter(self.instances), None)


class ExecutionGraphView(FromDomain):
    """A session's execution graph (`execution_graph.ExecutionGraph`),
    planned from its config (`planned`): its components in run order, the
    calls of each phase, the bindings and the dataflow; `text` as a session
    prints it."""

    session_type: str
    max_iterations: int | None
    epochs: int | None
    planned: bool
    nodes: list[ExecutionNodeView]
    edges: list[ExecutionEdgeView]
    role_bindings: list[SessionRoleBindingView]
    consumer_bindings: list[ConsumerBindingView]
    imported: list[ImportedComponentView]
    import_previews: list[ImportPreviewView] = []
    dataflow: list[DataflowKeyView]
    setup: list[ExecutionCallView]
    pre_iteration: list[ExecutionCallView]
    steps: list[ExecutionCallView]
    post_iteration: list[ExecutionCallView]
    teardown: list[ExecutionCallView]
    text: str
    #: What the session cannot build yet that is no one component's (an
    #: edit's graph plans anyway): a name nothing is registered under, a
    #: session-wide binding to none, its session_config.
    problems: list[str] = []


@domain_route(router, "/sessions/{path:path}/execution-graph", ExecutionGraphView)
def execution_graph(path: str, request: Request):
    """The execution graph the session file would build, worked out from
    it with the repository's code in its own process
    (`isolated_project.plan_execution_graph`); nothing is built. A session
    saved before it was finished is planned as an edit's is: what it cannot
    build yet placed anyway, each node saying why."""
    from naavik.config_files import load_session

    root = _root(request)
    file = _existing(_config_file(path, root), path)
    session = load_session(file, reader=ConfinedFiles([root]), allow_path_placeholders=True).session
    return _drawn(root, session)


def _drawn(root: Path, session: dict) -> ExecutionGraphView:
    """The execution graph of `session` as the canvas draws it: finished or
    not, with what its imports bring from the checkpoints that are here, a
    launch's own among them."""
    from naavik.components.isolated_project import plan_execution_graph
    from naavik.session.imports import IMPORT_COMPONENTS_KEY

    graph = plan_execution_graph(root, session, keep_invalid_components=True, preview_imports=True,
                                 launch_checkpoints=_launch_checkpoints(root, session.get(IMPORT_COMPONENTS_KEY)))
    return ExecutionGraphView.model_validate({**graph.as_json(), "text": graph.text()})


def _launch_checkpoints(root: Path, named: Any) -> dict[str, dict[str, str]] | None:
    """Where the launches' checkpoints `named` names are on this machine
    (`launch_checkpoints_here`); None when it names none."""
    from naavik.launcher.actions.experiments import fetch_destination
    from naavik.launcher.services.source_mission import launch_checkpoints_here
    from naavik.session.checkpoint_references import references_in

    if not any(references_in(named)):
        return None
    return launch_checkpoints_here(named, fetched=fetch_destination(root))


@router.post("/session-edits/execution-graph", response_model=ExecutionGraphView)
def edited_execution_graph(edit: Edit, request: Request) -> Any:
    """The execution graph the session an edit makes would build (its
    overrides over its base, as `/configs/resolve` makes it), worked out as
    a saved file's is, with what of it applies (`/configs/resolve` says what
    does not). A component whose values its schema refuses is still placed,
    its node's `config_problem` saying why; refused (PlanError) when a file
    it started from changed since, or the session cannot be planned."""
    from naavik.launcher.errors import PlanError

    root = _root(request)
    resolved = edits.resolve(edit.domain(root), reader=ConfinedFiles([root]), owned=())
    if resolved.conflict:
        raise PlanError(list(resolved.problems))
    return _drawn(root, resolved.session)


# -- the session edit ------------------------------------------------------------------------


class SessionChangeView(ApiModel):
    """One change (`session_edit.SessionChange`): an override, and where it
    applies -- `this_session` (the session's own file) or `shared` (the file
    that sets the value now, so every session including it). `kind` may be
    left out (a change without one is an override)."""

    kind: Literal["override"] = "override"
    override: Override
    scope: Literal["this_session", "shared"] = "this_session"


class ShareComponentView(ApiModel):
    """Move a component's entry from the session's own file into a new
    fragment of its campaign's (`campaign`) or the repository's
    (`repository`) shared components (`session_edit.ShareComponent`);
    `fragment`: its name there (default `<entry>.yaml`)."""

    kind: Literal["share_component"]
    entry: str
    level: Literal["campaign", "repository"]
    fragment: str | None = None


class IncludeSharedView(ApiModel):
    """Have the session include a shared component file, by its path from
    the repository's root (`session_edit.IncludeShared`); `components`:
    only those of its components (None: all of it)."""

    kind: Literal["include_shared"]
    file: str
    components: list[str] | None = None


class StopTakingComponentView(ApiModel):
    """Write a component the session takes from its included files into its
    own file, each include giving it taking the file's other components only
    (`session_edit.StopTakingComponent`)."""

    kind: Literal["stop_taking_component"]
    entry: str


class DropSessionChangesView(ApiModel):
    """Take what the session's own file sets of a shared component out of
    it: the component is as its shared file gives it
    (`session_edit.DropSessionChanges`)."""

    kind: Literal["drop_session_changes"]
    entry: str


class MoveSessionSettingsIntoSessionsView(ApiModel):
    """Move the session settings a shared file has (`session_config`,
    `role_bindings`, ...: all but its components), by its path from the
    repository's root, into every session that gets them from there
    (`session_edit.MoveSessionSettingsIntoSessions`); saved on its own."""

    kind: Literal["move_session_settings_into_sessions"]
    file: str


def _change_kind(value: Any) -> str:
    kind = value.get("kind") if isinstance(value, dict) else getattr(value, "kind", None)
    return kind or "override"


#: A change of a session edit, by its `kind`.
AnySessionChangeView = Annotated[
    Annotated[SessionChangeView, Tag("override")]
    | Annotated[ShareComponentView, Tag("share_component")]
    | Annotated[IncludeSharedView, Tag("include_shared")]
    | Annotated[StopTakingComponentView, Tag("stop_taking_component")]
    | Annotated[DropSessionChangesView, Tag("drop_session_changes")]
    | Annotated[MoveSessionSettingsIntoSessionsView, Tag("move_session_settings_into_sessions")],
    Discriminator(_change_kind)]


class SessionEditRequest(SavingHistory):
    """A session file, the files it was built from when the edit started
    (as `GET /configs/{path}` gave them), and the changes; saving it,
    `allow_invalid_sessions` writes it whatever the affected sessions'
    checks say (work in progress, to be finished later)."""

    session_file: str
    sources: list[EditSource]
    changes: list[AnySessionChangeView] = []
    allow_invalid_sessions: bool = False

    def domain(self, root) -> session_edit.SessionEdit:
        from naavik.config_files import ConfigSource

        file = _existing(_config_file(self.session_file, root), self.session_file)
        sources = tuple(ConfigSource(str(confined(source.path, [root], what="config")), source.sha256, None)
                        for source in self.sources)
        overrides = iter(edits.override_entries(change.override.domain() for change in self.changes
                                                if isinstance(change, SessionChangeView)))
        changes = []
        for change in self.changes:
            if isinstance(change, SessionChangeView):
                changes.append(session_edit.SessionChange(next(overrides), change.scope))
            elif isinstance(change, ShareComponentView):
                changes.append(session_edit.ShareComponent.from_mapping(change.model_dump(exclude_none=True)))
            elif isinstance(change, IncludeSharedView):
                changes.append(session_edit.IncludeShared.from_mapping(change.model_dump(exclude_none=True)))
            elif isinstance(change, StopTakingComponentView):
                changes.append(session_edit.StopTakingComponent.from_mapping(change.model_dump()))
            elif isinstance(change, DropSessionChangesView):
                changes.append(session_edit.DropSessionChanges.from_mapping(change.model_dump()))
            else:
                changes.append(session_edit.MoveSessionSettingsIntoSessions.from_mapping(change.model_dump()))
        return session_edit.SessionEdit(str(file), sources, tuple(changes))


class PlacedChangeView(ApiModel):
    """Where change number `change` is written, and the other sessions and
    missions that file reaches (`shared_with`)."""

    change: int
    file: str
    shared_with: list[str]


class FileText(ApiModel):
    path: str
    text: str


class SessionCheckView(ApiModel):
    """An affected session and its check's problems with the plan applied."""

    session: str
    problems: list[str]


class SessionEditPlanView(ApiModel):
    """What saving the edit would do (`session_edit.SessionEditPlan`): each
    change's file, each file's new text, why it cannot be saved, and every
    affected session's check (the edited one first); `saveable` (written,
    and every session checks) and `writable` (written, the checks as they
    may be: saved with `allow_invalid_sessions`)."""

    placed: list[PlacedChangeView]
    would_write: list[FileText]
    problems: list[ErrorProblem]
    checks: list[SessionCheckView]
    saveable: bool
    writable: bool


def _check_sessions(root):
    from naavik.components.isolated_project import check_sessions

    return lambda sessions: check_sessions(root, sessions)


@router.post("/session-edits/plan", response_model=SessionEditPlanView)
def plan_session_edit(edit: SessionEditRequest, request: Request) -> Any:
    """Where each change of the edit goes, whom it reaches, and what every
    affected session's check says with the edit applied (their code in its
    own process); nothing is written."""
    root = _root(request)
    domain = edit.domain(root)
    plan = session_edit.plan_session_edit(domain, root=root, reader=ConfinedFiles([root]),
                                          check_sessions=_check_sessions(root))
    return SessionEditPlanView(
        placed=[PlacedChangeView(change=item.index, file=_shown(item.file, root),
                                 shared_with=[_shown(path, root) for path in item.shared_with])
                for item in plan.placed],
        would_write=[FileText(path=_shown(path, root), text=data.decode("utf-8"))
                     for path, data in plan.would_write.items()],
        problems=_problems(plan.problems, root),
        checks=[SessionCheckView(session=_shown(path, root), problems=list(problems))
                for path, problems in plan.checks.items()],
        saveable=plan.saveable, writable=plan.writable)


@router.post("/session-edits", response_model=list[Saved], status_code=201)
def save_session_edit(edit: SessionEditRequest, request: Request) -> Any:
    """Save the edit: every file of its plan, or none (refused unless the
    plan is saveable -- writable, with `allow_invalid_sessions` -- or when a
    file is one the editor never writes)."""
    root = _root(request)
    history = history_for("canvas", edit)
    written = session_edit.save_session_edit(
        edit.domain(root), root=root, reader=ConfinedFiles([root]), check_sessions=_check_sessions(root),
        may_write=lambda file: writable_path(file, root), allow_invalid_sessions=edit.allow_invalid_sessions,
        history=history)
    return [saved(source.path, source.sha256, history, root) for source in written]


# -- new sessions and where they go ----------------------------------------------------------


class LayoutView(FromDomain):
    """Where new files of the project go (folders from the repository's
    root): the project file's `layout`, or its defaults."""

    sessions: str
    missions: str


@domain_route(router, "/project-layout", LayoutView)
def project_layout(request: Request):
    """The project's layout (`new_files.project_layout`)."""
    from naavik.config_files.new_files import project_layout as layout

    return layout(_root(request))


@domain_route(router, "/session-types", list[str])
def session_types():
    """The session types a new session may have (`registered_session_types`)."""
    from naavik.session.registry import registered_session_types

    return list(registered_session_types())


class NewSession(SavingHistory):
    """A new session file: `<campaign>/sessions/<name>.yaml` (`name` may
    hold folders), with its `session_type` and `session_config`; `campaign`
    None: the default campaign (made when first used)."""

    name: str
    session_type: str = "training"
    session_config: dict[str, Any]
    campaign: str | None = None


class SessionConfigDescriptionView(FromDomain):
    """What a `session_config` holds (`session.config.SessionConfigDescription`):
    the fields it must give, those it may give (with the default used
    otherwise), and those of which it gives exactly one (how long it runs)."""

    required: list[str]
    optional: dict[str, Any]
    run_length: list[str]


@domain_route(router, "/session-config", SessionConfigDescriptionView)
def session_config_description(session_type: str | None = None):
    """What a `session_config` holds (`describe_session_config`): of a
    session of `session_type` (left out: a training session). A type that
    takes no run length (an analysis: it runs one pass) has no `run_length`
    fields; a type that is not registered is answered as a training
    session (the new-session check names it)."""
    from naavik.session.config import describe_session_config

    try:
        return describe_session_config(session_type)
    except (TypeError, ValueError):
        return describe_session_config()


class SessionImportsView(ApiModel):
    """What an `import_components` entry holds, as a JSON Schema
    (`session.imports.import_entry_schema`): its `checkpoint` is a checkpoint
    field (`x-naavik-checkpoint`), which an editor offers to choose."""

    entry: dict[str, Any]
    #: An entry under `from`, which lists the components it imports.
    from_entry: dict[str, Any]


@domain_route(router, "/session-imports", SessionImportsView)
def session_imports():
    """What an `import_components` entry holds (`import_entry_schema`)."""
    from naavik.session.imports import import_entry_schema

    return SessionImportsView(entry=import_entry_schema(), from_entry=import_entry_schema(listing=True))


class ImportableComponentView(FromDomain):
    """A component a checkpoint holds that a session may import
    (`naavik.session.imports.ImportableComponent`)."""

    #: Its instance name in the source run: the key of its import.
    name: str
    #: The other instances imported with it.
    brings: list[str]
    #: Why importing it as it was wired is refused; None: it is not.
    problem: str | None


class ImportableComponentsView(FromDomain):
    """What an import may take from a checkpoint
    (`isolated_project.Importable`)."""

    components: list[ImportableComponentView]
    #: Why the checkpoint cannot be read; then no component.
    problem: str | None
    #: A launch gives or finds it, so what it holds is not known here
    #: (nothing wrong); then no component.
    at_launch: str | None


@domain_route(router, "/session-imports/components", ImportableComponentsView)
def importable_components(request: Request, checkpoint: str,
                          session_type: Literal[SESSION_TYPES] = TRAINING_SESSION_TYPE,
                          components_package: str | None = None):
    """The components an import of `checkpoint` (as an import writes it: a
    path in the repository, a launch's checkpoint) may name."""
    from naavik.components.isolated_project import read_importable_components

    root = _root(request)
    return read_importable_components(root, checkpoint, launch_checkpoints=_launch_checkpoints(root, checkpoint),
                                      session_type=session_type, components_package=components_package)


class NewSharedComponent(SavingHistory):
    """A new shared component configuration: the entry `entry` (a
    registered component's name, or `<name>#<instance>`) set to `values`,
    in the `shared-components/` of `campaign` (None: the repository's),
    named `fragment` (default `<entry>.yaml`); checked by the component's
    own code for `session_type` (`components_package` imported first)."""

    entry: str
    values: dict[str, Any] = {}
    campaign: str | None = None
    fragment: str | None = None
    session_type: Literal["training", "analysis"] = "training"
    components_package: str | None = None


@router.post("/shared-components", response_model=Saved, status_code=201)
def new_shared_component(body: NewSharedComponent, request: Request) -> Any:
    """Write a new shared component file (`new_files.new_shared_component`;
    refused for values its component refuses, never over an existing file,
    never one the editor may not write)."""
    from naavik.components.isolated_project import check_component
    from naavik.config_files.new_files import new_shared_component as write

    root = _root(request)
    history = history_for("new shared component", body)
    written = write(root, body.entry, body.values, campaign=body.campaign, fragment=body.fragment,
                    check=lambda component, values: check_component(
                        root, component, values, session_type=body.session_type,
                        components_package=body.components_package),
                    may_write=lambda file: writable_path(file, root), history=history)
    return saved(written.path, written.sha256, history, root)


class SharedComponentEditRequest(SavingHistory):
    """An edit of the component `instance` in the shared file that defines
    it; saving it, `allow_invalid_sessions` writes it whatever the checks of
    the sessions using it say (the component itself checking). The component
    is checked as the sessions using it make it (each one's session type and
    components package); `session_type` and `components_package` are for one
    no session uses yet."""

    edit: Edit
    instance: str
    session_type: Literal["training", "analysis"] = "training"
    components_package: str | None = None
    allow_invalid_sessions: bool = False


class SharedComponentEditPlanView(ApiModel):
    """What saving the edit would write, the component's own problems, and
    the check of every session using it; `saveable` (the component and every
    session check) and `writable` (the component checks, the sessions as
    they may be: saved with `allow_invalid_sessions`)."""

    would_write: FileText
    problems: list[ErrorProblem]
    checks: list[SessionCheckView]
    saveable: bool
    writable: bool


def _shared_edit_arguments(body: SharedComponentEditRequest, root: Path) -> dict:
    """The arguments planning and saving a shared component edit take."""
    from naavik.components.isolated_project import check_component

    return dict(root=root, reader=ConfinedFiles([root]), session_type=body.session_type,
                components_package=body.components_package, check_sessions=_check_sessions(root),
                check_component=functools.partial(check_component, root))


def _plan_shared_edit(body: SharedComponentEditRequest, request: Request):
    root = _root(request)
    edit = body.edit.domain(root)
    path = writable_path(edit.base_file, root)
    plan = session_edit.plan_shared_component_edit(edit, body.instance, **_shared_edit_arguments(body, root))
    return root, path, plan


@router.post("/shared-component-edits/plan", response_model=SharedComponentEditPlanView)
def plan_shared_component_edit(body: SharedComponentEditRequest, request: Request) -> Any:
    """Preview an edit to one shared component in its defining file."""
    root, path, plan = _plan_shared_edit(body, request)
    return SharedComponentEditPlanView(
        would_write=FileText(path=_shown(str(path), root), text=plan.text.decode("utf-8")),
        problems=_problems(plan.problems, root),
        checks=[SessionCheckView(session=_shown(file, root), problems=list(problems))
                for file, problems in plan.checks.items()],
        saveable=plan.saveable, writable=plan.writable,
    )


@router.post("/shared-component-edits", response_model=Saved)
def save_shared_component_edit(body: SharedComponentEditRequest, request: Request) -> Any:
    """Write one shared component edit if the file and its checks still agree
    (`allow_invalid_sessions`: whatever the sessions using it say)."""
    root = _root(request)
    edit = body.edit.domain(root)
    writable_path(edit.base_file, root)
    history = history_for("shared canvas", body)
    written = session_edit.save_shared_component_edit(edit, body.instance, **_shared_edit_arguments(body, root),
                                                      history=history,
                                                      allow_invalid_sessions=body.allow_invalid_sessions)
    return saved(written.path, written.sha256, history, root)


class NewSessionPlanView(ApiModel):
    """Whether a new session file can be written (`new_files.NewSessionPlan`):
    where it goes, and each problem on the field it is about (`name`,
    `campaign`, `session_type`, `session_config.<field>`) or on none."""

    path: str | None
    field_problems: dict[str, list[str]]
    problems: list[str]
    saveable: bool
    #: The components package the file would name: a folder or file path given is its dotted name.
    components_package: str | None = None


def _package_check(root):
    """Why the repository's code cannot import a components package (its
    catalog cannot be read: `isolated_project.read_catalog`), or None."""
    from naavik.components.catalog import SESSION_TYPES
    from naavik.components.isolated_project import CatalogError, read_catalog

    def check(session_type: str, package: str) -> str | None:
        try:
            read_catalog(root, session_type=session_type if session_type in SESSION_TYPES else "training",
                         components_package=package)
        except CatalogError as error:
            return str(error)
        return None

    return check


@router.post("/sessions/new/check", response_model=NewSessionPlanView)
def check_new_session(body: NewSession, request: Request) -> Any:
    """Whether the new session file would be written, and if not why, on
    each field (`new_files.plan_new_session`); nothing is written."""
    from naavik.config_files.new_files import plan_new_session

    root = _root(request)
    plan = plan_new_session(root, body.name, body.session_config, session_type=body.session_type,
                            campaign=body.campaign, check_package=_package_check(root))
    return NewSessionPlanView(
        path=None if plan.path is None else _shown(str(plan.path), root),
        field_problems={field: list(messages) for field, messages in plan.field_problems.items()},
        problems=list(plan.problems), saveable=plan.saveable,
        components_package=_written_package(plan.session_config))


def _written_package(session_config) -> str | None:
    package = session_config.get("components_package") if session_config is not None else None
    return package if isinstance(package, str) else None


@router.post("/sessions/new", response_model=Saved, status_code=201)
def new_session(body: NewSession, request: Request) -> Any:
    """Write a new session file in its campaign
    (`new_files.new_session_file`; refused, on each field, for what
    `check_new_session` finds; never over an existing file, never one the
    editor may not write)."""
    from naavik.config_files.new_files import new_session_file

    root = _root(request)
    history = history_for("new session", body)
    written = new_session_file(root, body.name, body.session_config, session_type=body.session_type,
                               campaign=body.campaign, check_package=_package_check(root),
                               may_write=lambda file: writable_path(file, root), history=history)
    return saved(written.path, written.sha256, history, root)