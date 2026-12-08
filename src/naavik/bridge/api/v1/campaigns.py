"""The repository's campaigns (`config_files.campaigns`), new ones
(`config_files.new_files.new_campaign`), and files moved into one
(`config_files.moves`). Every path is the repository's, checked inside it;
a move writes only files the editor may write (`configs.writable_path`).
"""

from __future__ import annotations

from typing import Any, Literal

from fastapi import APIRouter, Request
from pydantic import model_validator

from naavik.bridge.api.errors import ErrorProblem
from naavik.bridge.api.model import ApiModel
from naavik.bridge.api.v1.configs import Saved, _config_file, _config_file_graph, _problems, _root, _shown, writable_path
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


class NewCampaign(ApiModel):
    """A new campaign: `<layout.campaigns>/<name>/campaign.yaml`."""

    name: str
    description: str = ""


@router.post("/campaigns", response_model=Saved, status_code=201)
def new_campaign(body: NewCampaign, request: Request) -> Any:
    """Make a campaign (`new_files.new_campaign`; never over an existing one)."""
    from naavik.config_files.new_files import new_campaign as make

    root = _root(request)
    written = make(root, body.name, body.description, may_write=lambda file: writable_path(file, root))
    return Saved(path=_shown(written.path, root), sha256=written.sha256)


class CampaignMove(ApiModel):
    """Files that are in no campaign (the repository's paths), and the
    campaign to move them into."""

    paths: list[str]
    campaign: str


class SharedFileMove(ApiModel):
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


def _paths(body: CampaignMove | SharedFileMove, root) -> list[str]:
    return [_config_file(path, root).relative_to(root).as_posix() for path in body.paths]


def _plan_view(plan, root) -> CampaignMovePlanView:
    return CampaignMovePlanView(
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
    plan = move(root, _paths(body, root), body.campaign, may_write=lambda file: writable_path(file, root))
    return _plan_view(plan, root)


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
    plan = move(root, _paths(body, root), body.level, body.campaign, may_write=lambda file: writable_path(file, root))
    return _plan_view(plan, root)
