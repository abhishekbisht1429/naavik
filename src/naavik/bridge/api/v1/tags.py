"""The checkout's tags (`naavik.tags`), as `naavik tags` changes and lists
them: on its config files, the launches made from it here and their
experiments, named by the file-and-launch graph's ids (`file:<path>`,
`launch:<id>`, `experiment:<launch id>/<name>`). Each change answers the
tags as they are after it; undo and redo step through the changes."""

from __future__ import annotations

from typing import Literal

from fastapi import APIRouter, Request

from naavik.bridge.api.model import ApiModel
from naavik.bridge.api.v1.configs import _config_file_graph, _root
from naavik.bridge.api.v1.routing import FromDomain, domain_route

router = APIRouter(tags=["tags"])

#: Who the bridge's changes are recorded as.
ORIGIN = "bridge"


class TagView(FromDomain):
    """A tag as it is now (`tags.TagHere`): what it is on here (a file where
    it has moved to), in the order tagged, and what it was put on that is
    not here now (as tagged)."""

    name: str
    colour: str
    description: str
    members: list[str]
    gone: list[str]


class TagsUndo(FromDomain):
    """What undo and redo would do now (`tags.UndoState`): each the summary
    of the change it takes back or makes again; none when there is none."""

    undo: str | None
    redo: str | None


class TagColour(ApiModel):
    """A colour a tag may have (`tags.TAG_COLOUR_NAMES`): its name and `#rrggbb`."""

    name: str
    colour: str


class TagList(ApiModel):
    """Every tag, in the order made, what undo and redo would do, and the
    colours a tag may have, in the order new tags take them."""

    items: list[TagView]
    steps: TagsUndo
    palette: list[TagColour]


class NewTag(ApiModel):
    """A tag to make: `colour` one of the tag colours, by `#rrggbb` or name (none: the next of them)."""

    name: str
    colour: str | None = None
    description: str = ""


class TagMembersChange(ApiModel):
    """A tag put on (`present`) or taken off these graph ids; put on, the tag is made when there is none."""

    name: str
    nodes: list[str]
    present: bool = True


class TagEdit(ApiModel):
    """A tag renamed (`rename_to`), given another of the tag colours or description: what is not given stays."""

    name: str
    rename_to: str | None = None
    colour: str | None = None
    description: str | None = None


class TagNamed(ApiModel):
    name: str


class SelectedView(FromDomain):
    """A node a tag selects (`tags.Selected`): on it, or under one it is on."""

    node: str
    direct: bool


class Selection(ApiModel):
    items: list[SelectedView]


def _graph(request: Request):
    from naavik.launcher.actions.file_and_launch_graph import read_file_and_launch_graph, with_experiments

    return with_experiments(read_file_and_launch_graph(_root(request), files=_config_file_graph(request)))


def _list(request: Request, graph=None) -> TagList:
    from naavik.tags import TAG_COLOUR_NAMES, here, undo_state

    root = _root(request)
    return TagList(items=[TagView.model_validate(tag, from_attributes=True)
                          for tag in here(root, graph=graph if graph is not None else _graph(request))],
                   steps=TagsUndo.model_validate(undo_state(root), from_attributes=True),
                   palette=[TagColour(name=name, colour=colour) for name, colour in TAG_COLOUR_NAMES.items()])


@domain_route(router, "/tags", TagList)
def tags(request: Request):
    """Every tag of the checkout, as it is now."""
    return _list(request)


@router.post("/tags", response_model=TagList)
def create(body: NewTag, request: Request) -> TagList:
    """Make a tag; refused when one has its name."""
    from naavik.tags import create as made

    made(_root(request), body.name, colour=body.colour, description=body.description, origin=ORIGIN)
    return _list(request)


@router.post("/tags/members", response_model=TagList)
def change_members(body: TagMembersChange, request: Request) -> TagList:
    """Put a tag on graph ids (each must be in the checkout's graph now), or take it off them."""
    from naavik.tags import add, remove

    root = _root(request)
    graph = _graph(request)
    if body.present:
        add(root, body.name, body.nodes, graph=graph, origin=ORIGIN)
    else:
        remove(root, body.name, body.nodes, origin=ORIGIN)
    return _list(request, graph)


@router.post("/tags/edit", response_model=TagList)
def edit(body: TagEdit, request: Request) -> TagList:
    """Rename a tag, or give it another colour or description."""
    from naavik.tags import edit as edited

    edited(_root(request), body.name, rename_to=body.rename_to, colour=body.colour, description=body.description,
           origin=ORIGIN)
    return _list(request)


@router.post("/tags/delete", response_model=TagList)
def delete(body: TagNamed, request: Request) -> TagList:
    """Delete a tag (undo brings it back)."""
    from naavik.tags import delete as deleted

    deleted(_root(request), body.name, origin=ORIGIN)
    return _list(request)


@router.post("/tags/undo", response_model=TagList)
def undo(request: Request) -> TagList:
    """Take back the latest change to the tags."""
    from naavik.tags import undo as undone

    undone(_root(request))
    return _list(request)


@router.post("/tags/redo", response_model=TagList)
def redo(request: Request) -> TagList:
    """Make again the change undo took back last."""
    from naavik.tags import redo as redone

    redone(_root(request))
    return _list(request)


@domain_route(router, "/tags/members", Selection)
def selection(request: Request, name: str, of: Literal["file", "launch", "experiment"] | None = None,
              direct: bool = False):
    """What the tag `name` selects now: what it is on, then (unless `direct`)
    what hangs under those in the graph; only files, launches or experiments with `of`."""
    from naavik.tags import members

    return Selection(items=[SelectedView.model_validate(item, from_attributes=True) for item in
                            members(_root(request), name, of=of, within=not direct, graph=_graph(request))])
