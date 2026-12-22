"""A checkout's tags: names the reader makes and puts on what the checkout's
file-and-launch graph draws (`launcher.actions.file_and_launch_graph`), to
find those again and compare them.

What a tag names are the graph's own ids: `file:<path>` (a config file, by
its path from the checkout's root), `launch:<id>` and
`experiment:<launch id>/<name>`. Tags are one document, `tags.json`, kept
in a version history of kind `tags` (`naavik.version_tree`) for the
checkout: in naavik's own state on this machine, as the launches made here
are, not in the repository. Each change is a version about `TAGS`, so undo
and redo step back and forth through them; one writer at a time, across
processes.

A file named is followed through the renames and moves recorded since it
was tagged (`config_files.versions.file_now`). A member that is gone (a
file removed, a launch deleted) stays in the document, not here now
(`TagHere.gone`), and is here again when it comes back (a deleted launch
restored keeps its tags)."""

from __future__ import annotations

import json
import os
import re
from collections.abc import Callable, Iterable, Sequence
from dataclasses import dataclass, replace
from datetime import datetime, timezone
from pathlib import Path, PurePosixPath
from typing import TYPE_CHECKING

from naavik.launcher.errors import HpcError, NotFound

if TYPE_CHECKING:
    from naavik.graphs import Graph

#: The kind of version history tags are kept in.
TAGS = "tags"
#: The document's path in it.
DOCUMENT = "tags.json"
#: The document's format.
FORMAT = 1
#: What a tag may name: the namespaces of the file-and-launch graph's ids.
NAMESPACES = ("file", "launch", "experiment")
#: The colours a tag may have, by name, in the order new tags take them: the
#: glows the graph draws round what lit tags select. Four, as more glows on
#: the graph's dark ground are not told apart (soft at their edges, neighbours'
#: blending): these four stay apart to normal sight and, at full strength, to
#: colour-blind sight too.
TAG_COLOUR_NAMES = {"lime": "#8cf834", "violet": "#d972f8", "orange": "#f87f02", "sky": "#50d0f2"}
TAG_COLOURS = tuple(TAG_COLOUR_NAMES.values())
#: The longest a tag's name may be, and its description.
NAME_LENGTH, DESCRIPTION_LENGTH = 64, 2000
#: The origins of versions undoing and redoing one.
UNDO, REDO = "undo", "redo"

_COLOUR = re.compile(r"#[0-9a-f]{6}")


class TagError(HpcError):
    """A change to the tags was refused: nothing was written."""


class NoSuchTag(NotFound):
    """No tag has the name given."""


@dataclass(frozen=True)
class Member:
    """What a tag names (a graph node's id, as it was when tagged) and when it was tagged (UTC)."""

    node: str
    added: datetime


@dataclass(frozen=True)
class Tag:
    """A tag as the document keeps it."""

    name: str
    colour: str
    description: str
    members: tuple[Member, ...] = ()


@dataclass(frozen=True)
class TagHere:
    """A tag as it is in the checkout now: its members that are here (each
    node's id now: a file where it has moved to), in the order tagged, and
    those that are not (as tagged)."""

    name: str
    colour: str
    description: str
    members: tuple[str, ...]
    gone: tuple[str, ...]


@dataclass(frozen=True)
class UndoState:
    """What undo and redo would do now: each the summary of the change it
    would take back or make again; None when there is none."""

    undo: str | None
    redo: str | None


@dataclass(frozen=True)
class Imported:
    """What `import_annotation_tags` did: how many memberships it added, and
    what it left out (runs are not in the graph; launches and experiments
    not here are not this checkout's)."""

    added: int
    runs: int
    not_here: int


# -- the rules ---------------------------------------------------------------

def checked_name(name: object) -> str:
    """`name`, when it can be a tag's name: one line of text, no spaces at its
    ends, at most `NAME_LENGTH` characters. TagError otherwise."""
    if not isinstance(name, str) or not name or name != name.strip():
        raise TagError(f"a tag's name is text with no spaces at its ends, not {name!r}")
    if any(ord(c) < 32 or ord(c) == 127 for c in name):
        raise TagError(f"a tag's name is one line of text, not {name!r}")
    if len(name) > NAME_LENGTH:
        raise TagError(f"a tag's name is at most {NAME_LENGTH} characters ({name[:NAME_LENGTH]}...)")
    return name


def checked_colour(colour: object) -> str:
    """`colour`, one of `TAG_COLOURS` given as `#rrggbb` (any case) or by its
    name (`TAG_COLOUR_NAMES`), as `#rrggbb` (lower case). TagError otherwise."""
    value = colour.strip().lower() if isinstance(colour, str) else None
    value = TAG_COLOUR_NAMES.get(value, value) if value is not None else None
    if value not in TAG_COLOURS:
        named = ", ".join(f"{name} {hex_}" for name, hex_ in TAG_COLOUR_NAMES.items())
        raise TagError(f"a tag's colour is one of {named}, not {colour!r}")
    return value


def palette_colour(colour: str) -> str:
    """The tag colour nearest `colour` (`#rrggbb`): how a tag kept in a colour
    the tags no longer have (an older naavik's) is read."""
    value = colour.strip().lower()
    if value in TAG_COLOURS or not _COLOUR.fullmatch(value):
        return value if value in TAG_COLOURS else TAG_COLOURS[0]
    rgb = [int(value[at:at + 2], 16) for at in (1, 3, 5)]
    return min(TAG_COLOURS, key=lambda each: sum((int(each[at:at + 2], 16) - part) ** 2
                                                 for at, part in zip((1, 3, 5), rgb)))


def checked_description(text: object) -> str:
    """`text` as a tag's description (stripped). TagError when it is not text or too long."""
    if not isinstance(text, str):
        raise TagError("a tag's description is text")
    if len(text.strip()) > DESCRIPTION_LENGTH:
        raise TagError(f"a tag's description is at most {DESCRIPTION_LENGTH} characters")
    return text.strip()


def checked_node(node: object) -> str:
    """`node`, when it is one of the file-and-launch graph's ids:
    `file:<path>` (a relative path, as from the checkout's root),
    `launch:<id>`, `experiment:<launch id>/<name>`. TagError otherwise."""
    from naavik.graphs import GraphError, joined_id_parts
    from naavik.launcher.names import check_mission_id, check_name

    try:
        namespace, own = joined_id_parts(node) if isinstance(node, str) else ("", "")
    except GraphError:
        namespace, own = "", ""
    if namespace not in NAMESPACES:
        raise TagError(f"a tag names a file, a launch or an experiment (file:<path>, launch:<id>, "
                       f"experiment:<launch id>/<name>), not {node!r}")
    if namespace == "file":
        path = PurePosixPath(own)
        if not own or path.is_absolute() or ".." in path.parts or path.as_posix() != own or "\\" in own:
            raise TagError(f"{node!r} does not name a file by its path from the checkout's root")
        return node
    launch, _, experiment = own.partition("/") if namespace == "experiment" else (own, "", "")
    if problem := check_mission_id(launch, "the launch"):
        raise TagError(f"{node!r}: {problem}")
    if namespace == "experiment" and (
            not experiment or any(check_name(part, "an experiment name") for part in experiment.split("/"))):
        raise TagError(f"{node!r} does not name an experiment (experiment:<launch id>/<name>, such as run/seeds/000)")
    return node


# -- the document ------------------------------------------------------------

def _now() -> datetime:
    return datetime.now(timezone.utc).replace(microsecond=0)


def _time_text(time: datetime) -> str:
    return time.astimezone(timezone.utc).isoformat().replace("+00:00", "Z")


def _encoded(tags: Sequence[Tag]) -> bytes:
    document = {"format": FORMAT, "tags": [
        {"name": tag.name, "colour": tag.colour, "description": tag.description,
         "members": [{"node": member.node, "added": _time_text(member.added)} for member in tag.members]}
        for tag in tags]}
    return (json.dumps(document, indent=1, sort_keys=True, ensure_ascii=False) + "\n").encode()


def _decoded(data: bytes | None) -> tuple[Tag, ...]:
    if data is None:
        return ()
    try:
        document = json.loads(data)
        if document.get("format") != FORMAT:
            raise ValueError(f"format {document.get('format')!r}, not {FORMAT}")
        return tuple(
            Tag(name=item["name"], colour=palette_colour(item["colour"]), description=item.get("description", ""),
                members=tuple(Member(member["node"], datetime.fromisoformat(member["added"].replace("Z", "+00:00")))
                              for member in item.get("members", ())))
            for item in document["tags"])
    except (ValueError, KeyError, TypeError, AttributeError) as error:
        raise TagError(f"the tags cannot be read: {DOCUMENT} is not as naavik writes it ({error})") from error


def _tree(root: str | os.PathLike):
    from naavik.version_tree import VersionTree

    return VersionTree.of(TAGS, os.path.realpath(root))


def _unavailable(error: Exception, doing: str) -> HpcError:
    from naavik.config_files.versions import HistoryUnavailable

    return HistoryUnavailable(f"The tags cannot be {doing}: their history cannot be used ({error})")


def _read(tree) -> tuple[Tag, ...]:
    latest = tree.latest()
    return _decoded(None if latest is None else tree.content(latest.id, DOCUMENT))


def tags(root: str | os.PathLike) -> tuple[Tag, ...]:
    """The tags of the checkout at `root`, in the order they were made, as kept."""
    from naavik.version_tree import VersionTreeError

    try:
        return _read(_tree(root))
    except VersionTreeError as error:
        raise _unavailable(error, "read") from error


def _changed(root: str | os.PathLike, change: Callable[[tuple[Tag, ...]], tuple[Tag, ...]], *,
             origin: str, summary: str) -> tuple[Tag, ...]:
    """The tags after `change` (given those kept now, under the history's
    lock), recorded as one version: unchanged when it changes nothing."""
    from naavik.version_tree import VersionTreeError

    try:
        tree = _tree(root)
        with tree.writing():
            before = _read(tree)
            after = change(before)
            if after != before:
                tree.record({DOCUMENT: _encoded(after)}, origin=origin, summary=summary, about=[TAGS])
            return after
    except VersionTreeError as error:
        raise _unavailable(error, "changed") from error


def _named(found: Sequence[Tag], name: str) -> Tag:
    for tag in found:
        if tag.name == name:
            return tag
    raise NoSuchTag(f"no tag is named {name!r}")


def _next_colour(found: Sequence[Tag]) -> str:
    used = {tag.colour for tag in found}
    return next((colour for colour in TAG_COLOURS if colour not in used), TAG_COLOURS[len(found) % len(TAG_COLOURS)])


# -- making and changing tags ------------------------------------------------

def create(root: str | os.PathLike, name: str, *, colour: str | None = None, description: str = "",
           origin: str = "python") -> Tag:
    """Make the tag `name` (with no members): in `colour` (None: the first of
    `TAG_COLOURS` no tag has), described by `description`. TagError when a
    tag has that name already."""
    name, description = checked_name(name), checked_description(description)
    colour = None if colour is None else checked_colour(colour)

    def made(found: tuple[Tag, ...]) -> tuple[Tag, ...]:
        if any(tag.name == name for tag in found):
            raise TagError(f"a tag is named {name!r} already")
        return (*found, Tag(name, colour or _next_colour(found), description))

    return _named(_changed(root, made, origin=origin, summary=f"made the tag {name}"), name)


def edit(root: str | os.PathLike, name: str, *, rename_to: str | None = None, colour: str | None = None,
         description: str | None = None, origin: str = "python") -> Tag:
    """Rename the tag `name` (`rename_to`), give it another colour or
    description: what is not given stays. Its members stay."""
    name = checked_name(name)
    to = None if rename_to is None else checked_name(rename_to)
    colour = None if colour is None else checked_colour(colour)
    description = None if description is None else checked_description(description)

    def edited(found: tuple[Tag, ...]) -> tuple[Tag, ...]:
        tag = _named(found, name)
        if to is not None and to != name and any(other.name == to for other in found):
            raise TagError(f"a tag is named {to!r} already")
        new = replace(tag, name=to or tag.name, colour=colour or tag.colour,
                      description=tag.description if description is None else description)
        return tuple(new if each is tag else each for each in found)

    what = ", ".join(part for part in (f"renamed to {to}" if to and to != name else "",
                                       f"coloured {colour}" if colour else "",
                                       "described" if description is not None else "") if part) or "unchanged"
    return _named(_changed(root, edited, origin=origin, summary=f"the tag {name}: {what}"), to or name)


def delete(root: str | os.PathLike, name: str, *, origin: str = "python") -> None:
    """Delete the tag `name` and what it names (undo brings both back)."""
    name = checked_name(name)

    def deleted(found: tuple[Tag, ...]) -> tuple[Tag, ...]:
        tag = _named(found, name)
        return tuple(each for each in found if each is not tag)

    _changed(root, deleted, origin=origin, summary=f"deleted the tag {name}")


def _graph(root: str | os.PathLike, graph: Graph | None) -> Graph:
    if graph is not None:
        return graph
    from naavik.launcher.actions.file_and_launch_graph import read_file_and_launch_graph, with_experiments

    return with_experiments(read_file_and_launch_graph(root))


def add(root: str | os.PathLike, name: str, nodes: Iterable[str], *, graph: Graph | None = None,
        origin: str = "python") -> Tag:
    """Put the tag `name` on `nodes` (graph ids), making the tag when there
    is none (in the next free colour). Each must be in the checkout's
    file-and-launch graph now (`graph`; None: read, with the experiments);
    one tagged already stays as it was. TagError, and nothing written, when
    one is not."""
    name = checked_name(name)
    given = list(dict.fromkeys(checked_node(node) for node in nodes))
    if not given:
        raise TagError("name what to tag")
    known = _graph(root, graph)
    if missing := [node for node in given if node not in known]:
        raise TagError("only what this checkout's graph has can be tagged (a config file, a launch made here, or "
                       "one of its experiments)", [f"{node} is not in it" for node in missing])
    when = _now()

    def added(found: tuple[Tag, ...]) -> tuple[Tag, ...]:
        tag = next((each for each in found if each.name == name), None)
        new = tag or Tag(name, _next_colour(found), "")
        now = set(_members_now(root, new).values()) | {member.node for member in new.members}
        new = replace(new, members=(*new.members, *(Member(node, when) for node in given if node not in now)))
        return tuple(new if each is tag else each for each in found) if tag else (*found, new)

    return _named(_changed(root, added, origin=origin, summary=f"put {name} on {_listed(given)}"), name)


def remove(root: str | os.PathLike, name: str, nodes: Iterable[str], *, origin: str = "python") -> Tag:
    """Take the tag `name` off `nodes` (graph ids: as they are now, or as
    they were tagged); one it is not on is left as it is."""
    name = checked_name(name)
    given = set(checked_node(node) for node in nodes)
    if not given:
        raise TagError("name what to untag")

    def removed(found: tuple[Tag, ...]) -> tuple[Tag, ...]:
        tag = _named(found, name)
        now = _members_now(root, tag)
        kept = tuple(member for member in tag.members if member.node not in given and now.get(member) not in given)
        return tuple(replace(tag, members=kept) if each is tag else each for each in found)

    return _named(_changed(root, removed, origin=origin, summary=f"took {name} off {_listed(sorted(given))}"), name)


def _listed(nodes: Sequence[str]) -> str:
    return ", ".join(nodes[:3]) + (f" and {len(nodes) - 3} more" if len(nodes) > 3 else "")


# -- where members are now ---------------------------------------------------

def _moves(root: str | os.PathLike):
    """The renames and moves recorded in the checkout's histories; none when they cannot be read."""
    from naavik.config_files.versions import HistoryUnavailable, moves
    from naavik.launcher.errors import NotFound as Missing

    try:
        return moves(root)
    except (HistoryUnavailable, Missing):
        return []


def _members_now(root: str | os.PathLike, tag: Tag, moves=None) -> dict[Member, str]:
    """Each member of `tag` and its id now: a file followed through the moves
    recorded since it was tagged (where it was tagged, when it is no file
    now); a launch or an experiment as it is. Whether it is here is the
    graph's to say."""
    from naavik.config_files.versions import file_now

    found = {}
    for member in tag.members:
        namespace, _, own = member.node.partition(":")
        if namespace != "file":
            found[member] = member.node
            continue
        if moves is None:
            moves = _moves(root)
        path = file_now(root, own, since=member.added, moves=moves)
        found[member] = member.node if path is None else f"file:{path}"
    return found


def here(root: str | os.PathLike, *, graph: Graph | None = None) -> tuple[TagHere, ...]:
    """Each tag of the checkout at `root` as it is now: its members in the
    checkout's file-and-launch graph (`graph`; None: read), files where they
    have moved to, and those that are not here."""
    found = tags(root)
    if not found:
        return ()
    known = _graph(root, graph)
    moves = _moves(root)
    views = []
    for tag in found:
        now = _members_now(root, tag, moves)
        present = [node for node in dict.fromkeys(now.values()) if node in known]
        gone = [member.node for member, node in now.items() if node not in known]
        views.append(TagHere(tag.name, tag.colour, tag.description, tuple(present), tuple(dict.fromkeys(gone))))
    return tuple(views)


def tags_by_node(root: str | os.PathLike, *, graph: Graph | None = None) -> dict[str, tuple[str, ...]]:
    """The names of the tags on each node of the graph now (directly), in the order the tags were made."""
    found: dict[str, list[str]] = {}
    for tag in here(root, graph=graph):
        for node in tag.members:
            found.setdefault(node, []).append(tag.name)
    return {node: tuple(names) for node, names in found.items()}


# -- undo and redo -----------------------------------------------------------

def undo_state(root: str | os.PathLike) -> UndoState:
    """What undo and redo would do now."""
    from naavik.version_tree import VersionTreeError

    try:
        steps = _tree(root).steps([TAGS])
    except VersionTreeError as error:
        raise _unavailable(error, "read") from error
    return UndoState(undo=None if steps.undo is None else steps.undo.version.summary,
                     redo=None if steps.redo is None else steps.redo.version.summary)


def undo(root: str | os.PathLike) -> UndoState:
    """Take back the latest change to the tags not taken back yet (a version
    of its own, which redo makes again). NothingToUndoOrRedo when there is none."""
    return _stepped(root, back=True)


def redo(root: str | os.PathLike) -> UndoState:
    """Make again the change undo took back last. NothingToUndoOrRedo when there is none."""
    return _stepped(root, back=False)


def _stepped(root: str | os.PathLike, *, back: bool) -> UndoState:
    from naavik.config_files.versions import NothingToUndoOrRedo
    from naavik.version_tree import VersionTreeError

    try:
        tree = _tree(root)
        with tree.writing():
            steps = tree.steps([TAGS])
            step = steps.undo if back else steps.redo
            if step is None:
                raise NothingToUndoOrRedo(f"there is nothing to {'undo' if back else 'redo'} in the tags")
            tree.record(step.contents, origin=UNDO if back else REDO,
                        summary=f"{'undid' if back else 'redid'}: {step.version.summary}", about=[TAGS],
                        **({"undoes": step.version.id} if back else {"redoes": step.version.id}))
    except VersionTreeError as error:
        raise _unavailable(error, "changed") from error
    return undo_state(root)


# -- annotation tags -----------------------------------------------------------

def import_annotation_tags(root: str | os.PathLike, *, graph: Graph | None = None,
                           annotations_dir: str | os.PathLike | None = None, origin: str = "python") -> Imported:
    """Copy the tags of the annotations (`launcher.actions.annotations`) on
    this checkout's launches and their experiments in, as one version: a
    tag made for each name not here yet. Runs are not in the graph, and
    launches not in it are not this checkout's: both are counted and left
    out. Run again, it adds nothing new."""
    from naavik.launcher.actions.annotations import annotated
    from naavik.launcher.actions.file_and_launch_graph import experiment_node, launch_node

    known = _graph(root, graph)
    wanted: dict[str, list[str]] = {}
    runs = not_here = 0
    for item in annotated(directory=Path(annotations_dir) if annotations_dir is not None else None):
        if not item.tags:
            continue
        target = item.target
        if "run" in target:
            runs += len(item.tags)
            continue
        node = (experiment_node(target["mission"], target["experiment"]) if "experiment" in target
                else launch_node(target["mission"]))
        if node not in known:
            not_here += len(item.tags)
            continue
        for name in item.tags:
            wanted.setdefault(name, []).append(node)
    when = _now()
    count = 0

    def imported(found: tuple[Tag, ...]) -> tuple[Tag, ...]:
        nonlocal count
        count = 0
        result = list(found)
        for name, nodes in wanted.items():
            try:
                checked_name(name)
            except TagError:
                continue
            at = next((index for index, tag in enumerate(result) if tag.name == name), None)
            tag = result[at] if at is not None else Tag(name, _next_colour(result), "")
            have = {member.node for member in tag.members}
            new = [node for node in dict.fromkeys(nodes) if node not in have]
            count += len(new)
            tag = replace(tag, members=(*tag.members, *(Member(node, when) for node in new)))
            if at is None:
                result.append(tag)
            else:
                result[at] = tag
        return tuple(result)

    _changed(root, imported, origin=origin, summary="imported the annotations' tags")
    return Imported(added=count, runs=runs, not_here=not_here)
