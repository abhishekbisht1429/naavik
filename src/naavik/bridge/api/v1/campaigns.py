"""The repository's campaigns (`config_files.campaigns`), new ones
(`config_files.new_files.new_campaign`), files moved into one, and files
renamed (`config_files.moves`). Every path is the repository's, checked inside it;
a move writes only files the editor may write (`configs.writable_path`).
"""

from __future__ import annotations

from typing import Any, Literal

from fastapi import APIRouter, Request
from pydantic import model_validator

from naavik.bridge.api.errors import ErrorProblem
from naavik.bridge.api.model import ApiModel
from naavik.bridge.api.v1.configs import (Saved, SavingHistory, _config_file, _config_file_graph, _problems, _root,
                                         _shown, history_for, saved, writable_path)
from naavik.bridge.api.v1.routing import FromDomain, domain_route
from naavik.bridge.api.v1.sessions import FileText

router = APIRouter(tags=["campaigns"])


class CampaignView(ApiModel):
    """A campaign (`campaigns.CampaignContents`): its name (its folder's),
    description, folder, why it cannot be used (`problem`), and its files:
    session files, mission files, shared components (its own)."""

    name: str
    description: str
    folder: str
    problem: str | None
    sessions: list[str]
    missions: list[str]
    shared_components: list[str]


def _view(item) -> CampaignView:
    campaign = item.campaign
    return CampaignView(name=campaign.name, description=campaign.description, folder=campaign.folder,
                        problem=campaign.problem, sessions=list(item.sessions), missions=list(item.missions),
                        shared_components=list(item.shared_components))


@domain_route(router, "/campaigns", list[CampaignView])
def list_campaigns(request: Request):
    """Every campaign of the repository, with its files."""
    from naavik.config_files.campaigns import campaign_contents

    return [_view(item) for item in campaign_contents(_root(request), graph=_config_file_graph(request))]


@domain_route(router, "/campaigns/{name}", CampaignView)
def campaign(name: str, request: Request):
    """One campaign, with its files."""
    from naavik.config_files.campaigns import campaign_contents
    from naavik.launcher.errors import NotFound

    for item in campaign_contents(_root(request), graph=_config_file_graph(request)):
        if item.campaign.name == name:
            return _view(item)
    raise NotFound(f"there is no campaign {name!r}")


class OutsideCampaignsView(FromDomain):
    """The repository's config files in no campaign
    (`campaigns.FilesOutsideCampaigns`): its shared components, shared by
    every campaign, and the sessions, missions and fragments to move into
    one."""

    shared_components: list[str]
    in_no_campaign: list[str]


@domain_route(router, "/outside-campaigns", OutsideCampaignsView)
def outside_campaigns(request: Request):
    """The repository's config files in no campaign."""
    from naavik.config_files.campaigns import files_outside_campaigns

    return files_outside_campaigns(_root(request), graph=_config_file_graph(request))


class NewCampaign(SavingHistory):
    """A new campaign: `<layout.campaigns>/<name>/campaign.yaml`."""

    name: str
    description: str = ""


@router.post("/campaigns", response_model=Saved, status_code=201)
def new_campaign(body: NewCampaign, request: Request) -> Any:
    """Make a campaign (`new_files.new_campaign`; never over an existing one)."""
    from naavik.config_files.new_files import new_campaign as make

    root = _root(request)
    history = history_for("new campaign", body)
    written = make(root, body.name, body.description, may_write=lambda file: writable_path(file, root),
                   history=history)
    return saved(written.path, written.sha256, history, root)


class CampaignMove(SavingHistory):
    """Files that are in no campaign (the repository's paths), and the
    campaign to move them into."""

    paths: list[str]
    campaign: str


class SharedFileMove(SavingHistory):
    """Shared component files (the repository's paths) and the level to
    move them to: their campaign's shared components (`campaign`, the
    campaign's name) or the global ones (`repository`, no campaign)."""

    paths: list[str]
    level: Literal["campaign", "repository"]
    campaign: str | None = None

    @model_validator(mode="after")
    def _campaign_with_its_level(self) -> "SharedFileMove":
        if (self.level == "campaign") != (self.campaign is not None):
            raise ValueError("'campaign' is given with the level 'campaign' only, and that level needs it")
        return self


class FileMoveView(FromDomain):
    source: str
    destination: str


class RewrittenName(ApiModel):
    """In `file` (where it is after the move), the name `old` becomes `new`."""

    file: str
    old: str
    new: str


class CampaignMovePlanView(ApiModel):
    """What the move does (`moves.MovePlan`): each file's move, each name
    rewritten, every file's new text, and why it cannot be done. `campaign`:
    the campaign moved into; None: the global components."""

    campaign: str | None
    moves: list[FileMoveView]
    rewritten: list[RewrittenName]
    would_write: list[FileText]
    problems: list[ErrorProblem]
    movable: bool
    #: Once carried out: the version recording it, or why it was not recorded (as `Saved` says).
    version: str | None = None
    history_problem: str | None = None


def _paths(body: CampaignMove | SharedFileMove, root) -> list[str]:
    return [_config_file(path, root).relative_to(root).as_posix() for path in body.paths]


def _plan_view(plan, root, history=None) -> CampaignMovePlanView:
    return CampaignMovePlanView(
        version=history.version.id if history is not None and history.version is not None else None,
        history_problem=history.problem if history is not None else None,
        campaign=plan.campaign, moves=[FileMoveView.model_validate(move) for move in plan.moves],
        rewritten=[RewrittenName(file=file, old=old, new=new)
                   for file, pairs in plan.rewritten.items() for old, new in pairs],
        would_write=[FileText(path=path, text=data.decode("utf-8")) for path, data in plan.would_write.items()],
        problems=_problems(plan.problems, root), movable=plan.movable)


@router.post("/campaign-moves/plan", response_model=CampaignMovePlanView)
def plan_campaign_move(body: CampaignMove, request: Request) -> Any:
    """What moving the files into the campaign would do; nothing is written."""
    from naavik.config_files.moves import plan_move

    root = _root(request)
    return _plan_view(plan_move(root, _paths(body, root), body.campaign), root)


@router.post("/campaign-moves", response_model=CampaignMovePlanView, status_code=201)
def move_into_campaign(body: CampaignMove, request: Request) -> Any:
    """Move the files into the campaign: every file written or none, then
    the moved files removed (refused when the plan has problems, or a file
    is one the editor never writes). Never commits."""
    from naavik.config_files.moves import move_into_campaign as move

    root = _root(request)
    history = history_for("move into campaign", body)
    plan = move(root, _paths(body, root), body.campaign, may_write=lambda file: writable_path(file, root),
                history=history)
    return _plan_view(plan, root, history)


@router.post("/shared-file-moves/plan", response_model=CampaignMovePlanView)
def plan_shared_file_move(body: SharedFileMove, request: Request) -> Any:
    """What moving the shared component files between their campaign and
    the global components would do; nothing is written."""
    from naavik.config_files.moves import plan_sharing_move

    root = _root(request)
    return _plan_view(plan_sharing_move(root, _paths(body, root), body.level, body.campaign), root)


@router.post("/shared-file-moves", response_model=CampaignMovePlanView, status_code=201)
def move_shared_files(body: SharedFileMove, request: Request) -> Any:
    """Move the shared component files between their campaign and the
    global components: every file written or none, then the moved files
    removed (refused when the plan has problems, or a file is one the
    editor never writes). Never commits."""
    from naavik.config_files.moves import move_shared_files as move

    root = _root(request)
    history = history_for("shared file move", body)
    plan = move(root, _paths(body, root), body.level, body.campaign, may_write=lambda file: writable_path(file, root),
                history=history)
    return _plan_view(plan, root, history)


class FileRename(SavingHistory):
    """A session, mission or shared component file (the repository's path)
    and its new name in its folder (its `.yaml` ending kept unless given)."""

    path: str
    name: str


class MissionNameChange(ApiModel):
    """A renamed mission file (`file`, its path after the rename) whose
    `name:` follows its file's name: `old` becomes `new`."""

    file: str
    old: str
    new: str


class FileRenamePlanView(CampaignMovePlanView):
    """What the rename does (`moves.plan_rename`): as a move says it, and a
    mission's `name:` that follows its file's name."""

    mission_names: list[MissionNameChange]


def _rename_view(plan, root, history=None) -> FileRenamePlanView:
    return FileRenamePlanView(**_plan_view(plan, root, history).model_dump(), mission_names=[
        MissionNameChange(file=file, old=old, new=new) for file, (old, new) in plan.mission_names.items()])


@router.post("/file-renames/plan", response_model=FileRenamePlanView)
def plan_file_rename(body: FileRename, request: Request) -> Any:
    """What renaming the file would do; nothing is written."""
    from naavik.config_files.moves import plan_rename

    root = _root(request)
    return _rename_view(plan_rename(root, _config_file(body.path, root).relative_to(root).as_posix(), body.name), root)


@router.post("/file-renames", response_model=FileRenamePlanView, status_code=201)
def rename_file(body: FileRename, request: Request) -> Any:
    """Rename the file: every file naming it rewritten, all or none, then
    the old file removed; recorded in the version history so that its
    launches follow it (refused when the plan has problems, a file is one
    the editor never writes, or the history cannot record it). Never commits."""
    from naavik.config_files.moves import rename_file as rename

    root = _root(request)
    history = history_for("rename", body)
    plan = rename(root, _config_file(body.path, root).relative_to(root).as_posix(), body.name,
                  may_write=lambda file: writable_path(file, root), history=history)
    return _rename_view(plan, root, history)


class MissionRename(SavingHistory):
    """A mission file (the repository's path) and the new name of its mission."""

    path: str
    name: str


@router.post("/mission-renames/plan", response_model=FileRenamePlanView)
def plan_mission_rename(body: MissionRename, request: Request) -> Any:
    """What calling the mission `name` would do (`moves.plan_mission_rename`:
    its `name:` changes; its file follows only when it was named after the
    mission); nothing is written."""
    from naavik.config_files.moves import plan_mission_rename as plan

    root = _root(request)
    return _rename_view(plan(root, _config_file(body.path, root).relative_to(root).as_posix(), body.name), root)


@router.post("/mission-renames", response_model=FileRenamePlanView, status_code=201)
def rename_mission(body: MissionRename, request: Request) -> Any:
    """Call the mission `name`: its file's `name:` written (and the file
    renamed when it was named after the mission), recorded in the version
    history (refused as a file's rename is). Never commits."""
    from naavik.config_files.moves import rename_mission as rename

    root = _root(request)
    history = history_for("rename", body)
    plan = rename(root, _config_file(body.path, root).relative_to(root).as_posix(), body.name,
                  may_write=lambda file: writable_path(file, root), history=history)
    return _rename_view(plan, root, history)
