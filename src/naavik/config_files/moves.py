"""Moving files that are in no campaign into one, with every reference to
them and from them rewritten.

A repository made before campaigns has its session and mission files in
`layout.sessions` / `layout.missions` and its fragments where its sessions
include them. `plan_move` says where each file goes in the campaign:

- a session file: `<campaign>/sessions/`, its path below `layout.sessions`
  kept (`configs/vit/small.yaml` -> `.../sessions/vit/small.yaml`);
- a mission file: `<campaign>/missions/`, its path below `layout.missions`
  kept;
- a fragment (a file sessions include): the campaign's
  `<layout.shared_components>/`, its path below `layout.sessions` kept.

Every reference that names a moved file, or that a moved file makes, is
rewritten: `includes` are relative to the file naming them, so both sides
can change; a mission's `config_file(s)` are written from the repository's
root. The plan is refused when the moved files would break the rule of
what a campaign's files may name (`campaigns.reference_allowed`): a session
moved without a fragment that another session outside the campaign also
includes, for one. Every session the move touches must load as it does now.

`move_into_campaign` writes the moved files and the rewritten ones, all or
none, then removes the files moved. It never commits.

`plan_rename` / `rename_file` give a session, mission or shared component
file a new name in its folder the same way (every reference rewritten, the
sessions loading as before). A rename is always recorded in the version
history with its move, so the launches made from the file follow it
(`versions.file_now`); a move is when the caller gives a history.
"""

from __future__ import annotations

import dataclasses
import hashlib
import os
import posixpath
from collections.abc import Callable, Mapping, Sequence
from dataclasses import dataclass, field
from pathlib import Path, PurePosixPath

from naavik.config_files import versions
from naavik.config_files.campaigns import (
    place_in_words,
    campaign_folder,
    campaign_of,
    in_shared_components,
    reference_allowed,
)
from naavik.config_files.graph import (
    FRAGMENT,
    MISSING,
    MISSION,
    OTHER,
    SESSION,
    ConfigFileGraph,
    Reference,
    read_config_file_graph,
)
from naavik.config_files.loading import ConfigFileError, LocalFiles, load_session
from naavik.launcher.errors import Location, PlanError, Problem, ProblemKind
from naavik.version_tree import Move

#: The kinds of file a move takes into a campaign, and the campaign folder each goes in.
_MOVED_KINDS = (SESSION, MISSION, FRAGMENT)
#: The kinds of file a shared component folder holds (as `campaigns.campaign_contents` lists them).
_SHARED_KINDS = (FRAGMENT, SESSION, OTHER)
#: The kinds of file a rename takes: session, mission and shared component files.
_RENAMED_KINDS = (SESSION, MISSION, FRAGMENT)
#: The endings a config file's name may have.
_SUFFIXES = (".yaml", ".yml")


@dataclass(frozen=True)
class FileMove:
    """One file moved: from `source` to `destination` (both from the
    repository's root)."""

    source: str
    destination: str


@dataclass(frozen=True)
class MovePlan:
    """What moving files into `campaign` (None: into the global components,
    `plan_sharing_move`) would do: `moves`, each file whose
    references change and how (`rewritten`: file -> (old name, new name)
    pairs, under its path after the move), each file's text to write
    (`would_write`, by path from the root after the move; the campaign
    file first when the default campaign is made), and why it cannot be
    done (`problems`)."""

    campaign: str | None
    moves: tuple[FileMove, ...]
    rewritten: dict[str, tuple[tuple[str, str], ...]] = field(default_factory=dict)
    would_write: dict[str, bytes] = field(default_factory=dict)
    problems: tuple[Problem, ...] = ()
    #: The content hash of each file read (moved or rewritten), as planned.
    read: dict[str, str] = field(default_factory=dict)
    #: A renamed mission file whose `name:` follows its file's name: its
    #: path after the rename -> (old name, new name).
    mission_names: dict[str, tuple[str, str]] = field(default_factory=dict)

    @property
    def movable(self) -> bool:
        return not self.problems


def plan_move(root: str | os.PathLike, paths: Sequence[str], campaign: str, *,
              kinds=None) -> MovePlan:
    """What moving the files at `paths` (from the repository's root) into
    `campaign` would write (nothing is written). `campaign`: one that exists,
    or the default one (made by the move). `kinds`: the repository's kinds of
    config file (`REPOSITORY_KINDS` by default)."""
    from naavik.config_files import writing
    from naavik.config_files.new_files import campaign_files_to_write, project_layout
    from naavik.launcher.config.config_file_kinds import REPOSITORY_KINDS
    from naavik.launcher.ports.repository import GitRepository

    repository = Path(GitRepository(root).root)
    layout = project_layout(repository)
    graph = read_config_file_graph(repository, REPOSITORY_KINDS if kinds is None else kinds)
    try:
        first = campaign_files_to_write(repository, campaign)
    except PlanError as error:
        return MovePlan(campaign, (), problems=tuple(error.located))
    first_texts = {str(path.relative_to(repository)): writing.mapping_text(content) for path, content in first.items()}
    return _planned(repository, graph, layout, campaign, paths,
                    lambda path: _destination(path, graph, layout, campaign), first_texts)


def _planned(repository: Path, graph: ConfigFileGraph, layout, campaign: str | None, paths: Sequence[str],
             destination_of: Callable[[str], tuple[str, str | None]], first: Mapping[str, bytes]) -> MovePlan:
    """The plan of moving the files at `paths` to where `destination_of`
    says (a destination, or why the file cannot move), every reference to
    and from them rewritten, `first` written before them (path -> text),
    for `campaign` (the destination's; None: the repository's shared
    components)."""
    from naavik.config_files import writing

    problems: list[Problem] = []
    moves: dict[str, str] = {}
    for path in dict.fromkeys(PurePosixPath(path).as_posix() for path in paths):
        destination, refusal = destination_of(path)
        if refusal is not None:
            problems.append(Problem(f"{path}: {refusal}", ProblemKind.INVALID_VALUE, Location(file=path)))
        else:
            moves[path] = destination
    taken: dict[str, str] = {}
    for source, destination in moves.items():
        if (repository / destination).exists():
            problems.append(Problem(f"{source}: {destination} exists already; a move never replaces a file",
                                    ProblemKind.CONFLICT, Location(file=source)))
        elif destination in taken:
            problems.append(Problem(f"{source} and {taken[destination]} would both move to {destination}",
                                    ProblemKind.CONFLICT, Location(file=source)))
        taken[destination] = source
    if problems:
        return MovePlan(campaign, _file_moves(moves), problems=tuple(problems))

    def after(path: str) -> str:
        return moves.get(path, path)

    touched = [reference for reference in graph.references
               if (reference.source in moves or reference.target in moves)
               and graph.file(reference.target) is not None and graph.file(reference.target).kind != MISSING]
    changes: dict[str, list[tuple[Reference, str]]] = {}
    for reference in touched:
        moved = Reference(after(reference.source), after(reference.target), reference.relation, reference.at)
        if not reference_allowed(moved, layout):
            problems.append(Problem(
                f"{reference.source} {reference.relation.name.replace('_', ' ')} {reference.target}: after the "
                f"move, {moved.source} ({place_in_words(moved.source, layout)}) would name {moved.target} "
                f"({place_in_words(moved.target, layout)}), which it may not: a campaign's files name only their "
                f"campaign's and the global components ({layout.shared_components}/), and global components "
                "only each other (move them together, or copy the file)",
                ProblemKind.INVALID_VALUE, Location(file=reference.source)))
            continue
        name = (posixpath.relpath(moved.target, posixpath.dirname(moved.source) or ".")
                if reference.relation.relative_to_source else moved.target)
        changes.setdefault(reference.source, []).append((reference, name))

    read: dict[str, str] = {}
    would_write: dict[str, bytes] = dict(first)
    rewritten: dict[str, tuple[tuple[str, str], ...]] = {}
    for path in dict.fromkeys([*moves, *changes]):
        data = (repository / path).read_bytes()
        read[path] = hashlib.sha256(data).hexdigest()
        pairs = []
        if changes.get(path):
            writer, document = writing.round_trip(data.decode("utf-8"))
            for reference, name in changes[path]:
                if reference.at is None:
                    problems.append(Problem(
                        f"{path} is written with earlier names; save it once in the current form before "
                        "moving what it names", ProblemKind.INVALID_VALUE, Location(file=path)))
                    break
                holder = document
                for key in reference.at[:-1]:
                    holder = holder[key]
                old = holder[reference.at[-1]]
                if old != name:
                    holder[reference.at[-1]] = name
                    pairs.append((str(old), name))
            data = writing.dumped(writer, document) if pairs else data
        would_write[after(path)] = data
        if pairs:
            rewritten[after(path)] = tuple(pairs)
    if not problems:
        problems.extend(_sessions_unchanged(repository, graph, moves, would_write))
    return MovePlan(campaign, _file_moves(moves), rewritten, would_write, tuple(problems), read)


def move_into_campaign(root: str | os.PathLike, paths: Sequence[str], campaign: str, *, kinds=None,
                       may_write: Callable[[str], None] | None = None,
                       history: versions.History | None = None) -> MovePlan:
    """Move the files at `paths` into `campaign` as `plan_move` plans it:
    every file written, or none (a file changed since it was read, one the
    caller may not write -- `may_write(file)` is asked of each new or
    rewritten file and of each file removed, before anything is written),
    then each moved file removed. Refused (PlanError, every problem) when
    the plan has problems. `history`: how it is recorded in the checkout's
    version history (`versions.recording`; None: not recorded). Returns
    the plan carried out."""
    from naavik.launcher.ports.repository import GitRepository

    repository = Path(GitRepository(root).root)
    return _carried_out(repository, plan_move(repository, paths, campaign, kinds=kinds), may_write, history)


def _carried_out(repository: Path, plan: MovePlan, may_write: Callable[[str], None] | None,
                 history: versions.History | None = None, *, kind: str = versions.SESSION_CONFIGS,
                 summary: str | None = None) -> MovePlan:
    """`plan` written: every file or none, then each moved file removed
    (`move_into_campaign`), recorded in the `kind` history with its moves
    when `history` records."""
    from naavik.config_files import writing

    if not plan.movable:
        raise PlanError(list(plan.problems))
    sources = {move.source for move in plan.moves}
    if may_write is not None:
        for path in [*plan.would_write, *sorted(sources)]:
            may_write(str(repository / path))
    # A moved file and the campaign file are new; a rewritten one is replaced as it was read.
    destinations = {move.destination for move in plan.moves}
    writes = {str(repository / path): (data, None if path in destinations or path not in plan.read
                                       else plan.read[path])
              for path, data in plan.would_write.items()}
    for source in sources:       # a moved file is removed only as it was read
        writing.check_target_file(str(repository / source), plan.read[source])
    made: list[str] = []
    moved = ", ".join(f"{move.source} -> {move.destination}" for move in plan.moves)
    with versions.recording(repository, kind,
                            [*writes, *(str(repository / source) for source in sorted(sources))], history,
                            summary=summary or f"moved {moved}",
                            moved=[Move(move.source, move.destination) for move in plan.moves]):
        try:
            for file, (_, expected) in writes.items():
                if expected is None:
                    made[:0] = writing.make_folders(os.path.dirname(file))
            writing.replace_files(writes)
        except BaseException:
            writing.remove_empty_folders(made)
            raise
        for source in sorted(sources):
            os.remove(repository / source)
    return plan


def plan_rename(root: str | os.PathLike, path: str, name: str, *, kinds=None) -> MovePlan:
    """What giving the file at `path` (from the repository's root) the name
    `name` in its folder would write (nothing is written): `name` is a file
    name (its ending, `.yaml` or `.yml`, is the file's own unless given).
    Every file naming it is rewritten, as a move rewrites them; a mission
    file whose `name:` is its file's name gets the new one when that is a
    mission's name (`MovePlan.mission_names`). Refused: a name that is no
    file name, the file's own name, a name taken, a file that is not a
    session, mission or shared component file, and as `plan_move` refuses
    (a session that would load differently). `kinds`: as `plan_move`."""
    return _rename_planned(root, path, name, kinds)[0]


def _rename_planned(root: str | os.PathLike, path: str, name: str, kinds) -> tuple[MovePlan, str | None]:
    """`plan_rename`'s plan, and the kind of the file renamed (None: not a config file)."""
    from naavik.config_files.new_files import project_layout
    from naavik.launcher.config.config_file_kinds import REPOSITORY_KINDS
    from naavik.launcher.ports.repository import GitRepository

    repository = Path(GitRepository(root).root)
    layout = project_layout(repository)
    graph = read_config_file_graph(repository, REPOSITORY_KINDS if kinds is None else kinds)
    path = PurePosixPath(path).as_posix()
    plan = _planned(repository, graph, layout, campaign_of(path, layout), [path],
                    lambda each: _renamed(each, name, graph), {})
    item = graph.file(path)
    kind = None if item is None else item.kind
    if plan.movable and kind == MISSION:
        plan = _mission_name_followed(plan, path)
    return plan, kind


def _renamed(path: str, name: str, graph: ConfigFileGraph) -> tuple[str, str | None]:
    """Where the file at `path` goes when named `name` in its folder, or why it cannot be."""
    item = graph.file(path)
    if item is None or item.kind not in _RENAMED_KINDS:
        return "", "only session, mission and shared component files are renamed"
    if (not isinstance(name, str) or not name.strip() or name != name.strip() or "/" in name or "\\" in name
            or name.startswith(".") or any(ord(character) < 32 for character in name)):
        return "", (f"{name!r} is not a file name: a new name is a file name in the same folder, without '/' "
                    "(another folder is a move)")
    suffix = PurePosixPath(path).suffix if PurePosixPath(path).suffix in _SUFFIXES else ".yaml"
    file_name = name if PurePosixPath(name).suffix in _SUFFIXES else name + suffix
    destination = posixpath.join(posixpath.dirname(path), file_name)
    if destination == path:
        return "", f"is named {file_name} already"
    return destination, None


def _mission_name_followed(plan: MovePlan, path: str) -> MovePlan:
    """`plan` with the renamed mission file's `name:` following its file's
    name, when it was that name and the new one is a mission's name."""
    from naavik.config_files import writing
    from naavik.launcher.names import check_name

    destination = plan.moves[0].destination
    old, new = PurePosixPath(path).stem, PurePosixPath(destination).stem
    writer, document = writing.round_trip(plan.would_write[destination].decode("utf-8"))
    if not isinstance(document, Mapping) or document.get("name") != old or check_name(new, "name") is not None:
        return plan
    document["name"] = new
    would_write = {**plan.would_write, destination: writing.dumped(writer, document)}
    return dataclasses.replace(plan, would_write=would_write, mission_names={destination: (old, new)})


def rename_file(root: str | os.PathLike, path: str, name: str, *, kinds=None,
                may_write: Callable[[str], None] | None = None,
                history: versions.History | None = None) -> MovePlan:
    """Rename the file at `path` to `name` as `plan_rename` plans it,
    written as `move_into_campaign` writes (every file or none; `may_write`;
    then the old file removed) and recorded in the version history (the
    mission files' for a mission file, else the session configs') with its
    move, so the launches made from it follow it and it can be undone.
    Refused (PlanError, every problem) when the plan has problems, and
    (`versions.HistoryUnavailable`, nothing written) when `history` does
    not record: its launches would lose their file without a word. Returns
    the plan carried out."""
    from naavik.launcher.ports.repository import GitRepository

    if history is None or not history.record:
        raise versions.HistoryUnavailable(
            f"{path} was not renamed: a rename is recorded in the version history, so that the launches made "
            "from the file follow it, and this rename was asked without it")
    repository = Path(GitRepository(root).root)
    plan, kind = _rename_planned(repository, path, name, kinds)
    if not plan.movable:
        raise PlanError(list(plan.problems))
    move = plan.moves[0]
    return _carried_out(repository, plan, may_write, history,
                        kind=versions.MISSION_FILES if kind == MISSION else versions.SESSION_CONFIGS,
                        summary=f"renamed {move.source} -> {move.destination}")


def plan_mission_rename(root: str | os.PathLike, path: str, name: str, *, kinds=None) -> MovePlan:
    """What calling the mission of the mission file at `path` `name` would
    write (nothing is written): its `name:` becomes `name`
    (`MovePlan.mission_names`). Its file follows when it was named after
    the mission and can take the new name, as `plan_rename` has the name
    follow the file; a file with a name of its own keeps it (an analysis
    mission's file is named by when it was made, so its name is never its
    file's). Refused: a file that is not a mission file, a name that is no
    mission's name, the name it has."""
    from naavik.config_files import writing
    from naavik.config_files.new_files import project_layout
    from naavik.launcher.config.config_file_kinds import REPOSITORY_KINDS
    from naavik.launcher.names import check_name
    from naavik.launcher.ports.repository import GitRepository

    repository = Path(GitRepository(root).root)
    graph = read_config_file_graph(repository, REPOSITORY_KINDS if kinds is None else kinds)
    path = PurePosixPath(path).as_posix()
    campaign = campaign_of(path, project_layout(repository))

    def refused(why: str) -> MovePlan:
        return MovePlan(campaign, (), problems=(
            Problem(f"{path}: {why}", ProblemKind.INVALID_VALUE, Location(file=path)),))

    item = graph.file(path)
    if item is None or item.kind != MISSION:
        return refused("only a mission file's mission is renamed")
    data = (repository / path).read_bytes()
    writer, document = writing.round_trip(data.decode("utf-8"))
    if not isinstance(document, Mapping):
        return refused("is not written as a mission file is")
    if (problem := check_name(name, "a mission's name")) is not None:
        return refused(problem)
    old = document.get("name")
    if old == name:
        return refused(f"its mission is called {name} already")
    if old == PurePosixPath(path).stem:
        followed, _ = _rename_planned(repository, path, name, kinds)
        if followed.movable and followed.mission_names:
            return followed
    document["name"] = name
    return MovePlan(campaign, (), would_write={path: writing.dumped(writer, document)},
                    read={path: hashlib.sha256(data).hexdigest()},
                    mission_names={path: ("" if old is None else str(old), name)})


def rename_mission(root: str | os.PathLike, path: str, name: str, *, kinds=None,
                   may_write: Callable[[str], None] | None = None,
                   history: versions.History | None = None) -> MovePlan:
    """Call the mission of the mission file at `path` `name`, as
    `plan_mission_rename` plans it: written as `rename_file` writes and
    recorded in the mission files' history (with the file's move when the
    file follows), so it can be undone. Refused as `rename_file` refuses.
    Returns the plan carried out."""
    from naavik.launcher.ports.repository import GitRepository

    if history is None or not history.record:
        raise versions.HistoryUnavailable(
            f"the mission of {path} was not renamed: a rename is recorded in the version history, so that it "
            "can be taken back, and this rename was asked without it")
    repository = Path(GitRepository(root).root)
    plan = plan_mission_rename(repository, path, name, kinds=kinds)
    if not plan.movable:
        raise PlanError(list(plan.problems))
    ((file, (old, new)),) = plan.mission_names.items()
    moved = "".join(f" (its file: {move.source} -> {move.destination})" for move in plan.moves)
    return _carried_out(repository, plan, may_write, history, kind=versions.MISSION_FILES,
                        summary=f"renamed the mission of {file}: {old or '(unnamed)'} -> {new}{moved}")


def plan_sharing_move(root: str | os.PathLike, paths: Sequence[str], level: str, campaign: str | None = None, *,
                      kinds=None) -> MovePlan:
    """What moving the shared component files at `paths` to `level` would
    write (nothing is written): `SHARED_IN_REPOSITORY` (`session_edit`),
    the repository's `<layout.shared_components>/`, from their campaign's;
    or `SHARED_IN_CAMPAIGN` with `campaign`, an existing campaign's, from
    the repository's. Each keeps its path below the folder. Refused when a
    file is no shared component file, is at `level` already, or is in
    another campaign (a file moves between its campaign and the repository
    only), and as `plan_move` refuses (a reference the move would make
    cross a campaign's edge: a file of another campaign naming a file
    brought into this one, say; a session that would load differently).
    `kinds`: as `plan_move`. ValueError for a `level` it does not know, or
    a `campaign` given with `SHARED_IN_REPOSITORY` or missing with
    `SHARED_IN_CAMPAIGN`."""
    from naavik.config_files.new_files import campaign_files_to_write, project_layout
    from naavik.config_files.session_edit import SHARED_IN_CAMPAIGN, SHARED_IN_REPOSITORY
    from naavik.launcher.config.config_file_kinds import REPOSITORY_KINDS
    from naavik.launcher.ports.repository import GitRepository

    if level == SHARED_IN_REPOSITORY and campaign is not None:
        raise ValueError(f"a campaign ({campaign!r}) is given only with {SHARED_IN_CAMPAIGN!r}")
    if level == SHARED_IN_CAMPAIGN and not campaign:
        raise ValueError(f"{SHARED_IN_CAMPAIGN!r} needs the campaign's name")
    if level not in (SHARED_IN_CAMPAIGN, SHARED_IN_REPOSITORY):
        raise ValueError(f"{level!r} is not a sharing level ({SHARED_IN_CAMPAIGN!r} or {SHARED_IN_REPOSITORY!r})")
    repository = Path(GitRepository(root).root)
    layout = project_layout(repository)
    graph = read_config_file_graph(repository, REPOSITORY_KINDS if kinds is None else kinds)
    if campaign is not None:
        try:
            made = campaign_files_to_write(repository, campaign)
        except PlanError as error:
            return MovePlan(campaign, (), problems=tuple(error.located))
        if made:
            problem = Problem(f"there is no campaign {campaign}", ProblemKind.INVALID_VALUE)
            return MovePlan(campaign, (), problems=(problem,))
    return _planned(repository, graph, layout, campaign, paths,
                    lambda path: _shared_destination(path, graph, layout, campaign), {})


def move_shared_files(root: str | os.PathLike, paths: Sequence[str], level: str, campaign: str | None = None, *,
                      kinds=None, may_write: Callable[[str], None] | None = None,
                      history: versions.History | None = None) -> MovePlan:
    """Move the shared component files at `paths` to `level` as
    `plan_sharing_move` plans it, written as `move_into_campaign` writes
    (every file or none; `may_write`; `history`; then each moved file removed).
    Refused (PlanError, every problem) when the plan has problems. Returns
    the plan carried out."""
    from naavik.launcher.ports.repository import GitRepository

    repository = Path(GitRepository(root).root)
    plan = plan_sharing_move(repository, paths, level, campaign, kinds=kinds)
    return _carried_out(repository, plan, may_write, history)


def _shared_destination(path: str, graph: ConfigFileGraph, layout, campaign: str | None) -> tuple[str, str | None]:
    """Where the shared component file at `path` goes: the repository's
    shared components (`campaign` None), or `campaign`'s; or why it cannot
    move."""
    item = graph.file(path)
    if item is None or item.kind not in _SHARED_KINDS:
        return "", "is not a shared component file of the repository"
    shared = layout.shared_components
    home = campaign_of(path, layout)
    below = PurePosixPath(path).parts
    if home is None and in_shared_components(path, layout):
        if campaign is None:
            return "", "is one of the global components already"
        return posixpath.join(campaign_folder(layout, campaign), shared, *below[1:]), None
    folder = PurePosixPath(campaign_folder(layout, home)).parts if home is not None else ()
    if home is None or len(below) < len(folder) + 2 or below[len(folder)] != shared:
        return "", "is not a shared component file of the repository"
    if campaign == home:
        return "", f"is shared in the campaign {home} already"
    if campaign is not None:
        return "", (f"is shared in the campaign {home}; a shared component file moves between its campaign "
                    "and the global components only")
    return posixpath.join(shared, *below[len(folder) + 1:]), None


def _destination(path: str, graph: ConfigFileGraph, layout, campaign: str) -> tuple[str, str | None]:
    """Where the file at `path` goes in `campaign`, or why it cannot move."""
    from naavik.config_files.campaigns import MISSIONS_FOLDER, SESSIONS_FOLDER

    item = graph.file(path)
    if item is None:
        return "", "is not a config file of the repository (a session, mission or fragment)"
    if campaign_of(path, layout) is not None:
        return "", f"is in the campaign {campaign_of(path, layout)} already"
    if in_shared_components(path, layout):
        return "", f"is one of the repository's {layout.shared_components}/, shared by every campaign"
    if item.kind not in _MOVED_KINDS:
        return "", f"is a {item.kind} file; only sessions, missions and fragments move into a campaign"
    home = campaign_folder(layout, campaign)
    if item.kind == MISSION:
        return posixpath.join(home, MISSIONS_FOLDER, _below(path, layout.missions)), None
    folder = SESSIONS_FOLDER if item.kind == SESSION else layout.shared_components
    return posixpath.join(home, folder, _below(path, layout.sessions)), None


def _below(path: str, folder: str) -> str:
    """`path` without the leading `folder` when it is in it."""
    parts, prefix = PurePosixPath(path).parts, PurePosixPath(folder).parts
    return PurePosixPath(*parts[len(prefix):]).as_posix() if parts[:len(prefix)] == prefix and len(
        parts) > len(prefix) else path


def _file_moves(moves: Mapping[str, str]) -> tuple[FileMove, ...]:
    return tuple(FileMove(source, destination) for source, destination in moves.items())


def _sessions_unchanged(repository: Path, graph: ConfigFileGraph, moves: Mapping[str, str],
                        would_write: Mapping[str, bytes]) -> list[Problem]:
    """Each session the move touches (moved, or reaching a moved or
    rewritten file) loads after the move as it does now."""
    from naavik.config_files.edits import PendingFiles

    touched = set(moves) | {path for path in would_write if path not in moves.values()}
    reached = touched | {found.path for path in touched for found in graph.affected_by(path)}
    sessions = {item.path for item in graph.of_kind(SESSION) if item.problem is None and item.path in reached}
    pending = PendingFiles(LocalFiles(), {str(repository / path): data for path, data in would_write.items()})
    problems = []
    for session in sorted(sessions):
        try:
            before = load_session(repository / session, allow_path_placeholders=True).session
        except ConfigFileError:
            continue
        moved_to = moves.get(session, session)
        try:
            after = load_session(str(repository / moved_to), reader=_Moved(pending, repository, moves),
                                 allow_path_placeholders=True).session
        except ConfigFileError as error:
            problems.append(Problem(f"{session} would not load after the move: {error}",
                                    ProblemKind.INVALID_VALUE, Location(file=session)))
            continue
        if after != before:
            problems.append(Problem(f"{session} would load differently after the move; nothing was moved",
                                    ProblemKind.INVALID_VALUE, Location(file=session)))
    return problems


class _Moved:
    """A reader of the repository as the move leaves it: the files to write,
    and no moved file at its old place."""

    def __init__(self, pending, repository: Path, moves: Mapping[str, str]):
        self._pending = pending
        self._gone = {str(repository / source) for source, destination in moves.items()}

    def read(self, path: str) -> bytes | None:
        return None if path in self._gone else self._pending.read(path)

    def resolve(self, path: str, relative_to: str | None) -> str:
        return self._pending.resolve(path, relative_to)
