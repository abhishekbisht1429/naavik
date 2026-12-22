"""Campaigns: the missions of one purpose, with the session files and
shared component configurations they are made from.

A campaign is a folder, `<layout.campaigns>/<name>/`, holding its campaign
file (`campaign.yaml`: its `description`), its `sessions/`, its
`missions/`, and its shared component configurations
(`<layout.shared_components>/`). Its folder's name is its name. Which
campaign a file is in is decided by the file's path alone
(`campaign_of`): nothing else records it.

Problems are data, never raised: a campaign folder without a campaign
file, a campaign file that cannot be read, a key it does not know.

**What a file may name** (`campaign_problems`): a campaign's files name
only files of their own campaign and the repository's shared component
configurations (`<layout.shared_components>/` at its root); those name only
each other; files outside campaigns name only files outside campaigns.
Every file may name the project file and the requirements it installs.
A file moves into a campaign with the references to it (`moves`).
"""

from __future__ import annotations

import os
import re
from collections.abc import Mapping
from dataclasses import dataclass
from pathlib import Path, PurePosixPath
from typing import Any

from naavik.config_files.graph import INSTALLS, MISSING, USES_PROJECT, ConfigFileGraph, NamedFile, Reference
from naavik.launcher.config.schema import Layout
from naavik.launcher.errors import Item, Location, Problem, ProblemKind

#: The kind of a campaign file in the config file graph.
CAMPAIGN = "campaign"
#: The campaign file's name, in the campaign's folder.
CAMPAIGN_FILE = "campaign.yaml"
#: The campaign new files go in when none is named.
DEFAULT_CAMPAIGN = "scratch"
#: A campaign's own folders.
SESSIONS_FOLDER = "sessions"
MISSIONS_FOLDER = "missions"
#: The keys a campaign file may hold.
CAMPAIGN_FILE_KEYS = frozenset({"description"})
#: A campaign's name: its folder's name.
_NAME = re.compile(r"[A-Za-z0-9][A-Za-z0-9_.-]*")


@dataclass(frozen=True)
class Campaign:
    """One campaign: its `name` (its folder's), its `description`, its
    `folder` (from the repository's root), and why it cannot be used
    (`problem`; None when it can)."""

    name: str
    description: str
    folder: str
    problem: str | None = None

    def to_mapping(self) -> dict[str, Any]:
        """Its campaign file's content."""
        return {"description": self.description}

    @classmethod
    def from_mapping(cls, name: str, folder: str, content: Any) -> Campaign:
        """The campaign whose campaign file reads as `content`; a file it
        cannot be made from gives a campaign with its `problem`."""
        if not isinstance(content, Mapping):
            return cls(name, "", folder, f"{folder}/{CAMPAIGN_FILE} must be a mapping")
        unknown = sorted(str(key) for key in content if key not in CAMPAIGN_FILE_KEYS)
        if unknown:
            return cls(name, "", folder, f"{folder}/{CAMPAIGN_FILE} has keys it does not know: "
                                         f"{', '.join(unknown)} (known: {', '.join(sorted(CAMPAIGN_FILE_KEYS))})")
        description = content.get("description", "")
        if not isinstance(description, str):
            return cls(name, "", folder, f"{folder}/{CAMPAIGN_FILE}: description must be text")
        return cls(name, description, folder)


def valid_campaign_name(name: str) -> bool:
    """Whether `name` can name a campaign: one folder name of letters,
    digits, `_`, `.` and `-`, starting with a letter or digit."""
    return isinstance(name, str) and _NAME.fullmatch(name) is not None


def campaign_folder(layout: Layout, name: str) -> str:
    """The folder of the campaign `name`, from the repository's root."""
    return f"{layout.campaigns}/{name}"


def campaign_of(path: str, layout: Layout) -> str | None:
    """The campaign the file at `path` (from the repository's root, with
    `/`) is in; None outside every campaign."""
    parts = PurePosixPath(path).parts
    folder = PurePosixPath(layout.campaigns).parts
    inside = parts[len(folder):]
    if tuple(parts[:len(folder)]) != tuple(folder) or len(inside) < 2:
        return None
    return inside[0] if valid_campaign_name(inside[0]) else None


def in_shared_components(path: str, layout: Layout) -> bool:
    """Whether the file at `path` is one of the repository's shared
    component configurations (in `<layout.shared_components>/` at its
    root; a campaign's own are in its campaign)."""
    parts = PurePosixPath(path).parts
    return len(parts) > 1 and parts[0] == layout.shared_components


def subfolder_of(path: str, layout: Layout) -> str:
    """The file at `path`'s subfolder: its folder below the folder its kind
    of file goes in. In a campaign: below the campaign's `sessions/`,
    `missions/` or shared component folder (else below the campaign's own
    folder); outside campaigns: below `layout.sessions`, `layout.missions`
    or the repository's shared component folder (else from the root). ''
    when the file is directly in that folder. A session and the shared
    components made for it, in folders mirroring each other
    (`sessions/a/b/`, `shared-components/a/b/`), have one subfolder (`a/b`)."""
    folders = PurePosixPath(path).parts[:-1]
    campaign = campaign_of(path, layout)
    if campaign is not None:
        folders = folders[len(PurePosixPath(campaign_folder(layout, campaign)).parts):]
        homes = (SESSIONS_FOLDER, MISSIONS_FOLDER, layout.shared_components)
    else:
        homes = (layout.sessions, layout.missions, layout.shared_components)
    for home in homes:
        parts = PurePosixPath(home).parts
        if folders[:len(parts)] == parts:
            return "/".join(folders[len(parts):])
    return "/".join(folders)


def place_in_words(path: str, layout: Layout) -> str:
    """Where a file is, in words, for a refusal."""
    campaign = campaign_of(path, layout)
    if campaign is not None:
        return f"campaign {campaign}"
    if in_shared_components(path, layout):
        return f"the repository's {layout.shared_components}/"
    return "no campaign"


def reference_allowed(reference: Reference, layout: Layout) -> bool:
    """Whether `reference` keeps to the rule of what a file may name (the
    module's docstring)."""
    if reference.relation in (USES_PROJECT, INSTALLS):
        return True
    source, target = reference.source, reference.target
    source_campaign, target_campaign = campaign_of(source, layout), campaign_of(target, layout)
    if in_shared_components(source, layout):
        return in_shared_components(target, layout)
    if in_shared_components(target, layout):
        return True
    return source_campaign == target_campaign


def campaign_problems(graph: ConfigFileGraph, layout: Layout, *,
                      starting_at: str | None = None) -> list[Problem]:
    """The references of `graph` that cross a campaign's edge (the rule
    above), each at the path naming the file. `starting_at`: only the
    references reached from that file (what launching it reads); None:
    every reference."""
    references = graph.references if starting_at is None else _reached(graph, starting_at)
    problems = []
    for reference in references:
        target = graph.file(reference.target)
        if (target is not None and target.kind == MISSING) or reference_allowed(reference, layout):
            continue
        problems.append(_crossing(reference, layout))
    return problems


def _crossing(reference: Reference, layout: Layout) -> Problem:
    """The problem of a reference that crosses a campaign's edge, at the
    path naming the file."""
    path = () if reference.at is None else tuple(Item(key) if isinstance(key, int) else key for key in reference.at)
    return Problem(
        f"{reference.source} ({place_in_words(reference.source, layout)}) {reference.relation.name.replace('_', ' ')} "
        f"{reference.target} ({place_in_words(reference.target, layout)}): a campaign's files name only "
        f"files of their own campaign and the repository's {layout.shared_components}/; copy the "
        "file, or move it into the campaign",
        ProblemKind.INVALID_VALUE, Location(reference.source, path))


def mission_draft_problems(root: str | os.PathLike, path: str, mission: Mapping) -> list[Problem]:
    """The references crossing a campaign's edge (`campaign_problems`) that
    the mission `mission` would make saved at `path` (from the repository's
    root): the sessions it runs, and what those include."""
    import posixpath

    from naavik.config_files.graph import RUNS, read_config_file_graph
    from naavik.config_files.new_files import project_layout
    from naavik.launcher.config.config_file_kinds import MISSION_FILES, REPOSITORY_KINDS

    layout = project_layout(root)
    graph = read_config_file_graph(root, REPOSITORY_KINDS)
    problems: list[Problem] = []
    for named in MISSION_FILES.references(path, mission):
        reference = Reference(path, posixpath.normpath(named.name), named.relation, named.at)
        if not reference_allowed(reference, layout):
            problems.append(_crossing(reference, layout))
        elif named.relation is RUNS and graph.file(reference.target) is not None:
            problems.extend(item for item in campaign_problems(graph, layout, starting_at=reference.target)
                            if item not in problems)
    return problems


def _reached(graph: ConfigFileGraph, start: str) -> list[Reference]:
    found: list[Reference] = []
    seen = {start}
    waiting = [start]
    while waiting:
        for reference in graph.uses(waiting.pop()):
            found.append(reference)
            if reference.target not in seen:
                seen.add(reference.target)
                waiting.append(reference.target)
    return found


def refuse_crossing_campaigns(root: str | os.PathLike, path: str) -> None:
    """Raise PlanError naming each reference that launching the file at
    `path` (from the repository's root) reads and that crosses a
    campaign's edge; nothing when none does."""
    from naavik.config_files.graph import read_config_file_graph
    from naavik.config_files.new_files import project_layout
    from naavik.launcher.config.config_file_kinds import REPOSITORY_KINDS
    from naavik.launcher.errors import PlanError

    problems = campaign_problems(read_config_file_graph(root, REPOSITORY_KINDS), project_layout(root),
                                 starting_at=path)
    if problems:
        raise PlanError(problems)


@dataclass(frozen=True)
class CampaignContents:
    """A campaign and its files (paths from the repository's root): its
    session files, mission files, and shared components (its own
    `<layout.shared_components>/`)."""

    campaign: Campaign
    sessions: tuple[str, ...]
    missions: tuple[str, ...]
    shared_components: tuple[str, ...]


def campaign_contents(root: str | os.PathLike, *, kinds=None, graph=None) -> list[CampaignContents]:
    """Every campaign of the repository at `root` (`read_campaigns`), with
    its files as the repository's config file graph has them: `graph`, one
    read already, or read here with `kinds` (`REPOSITORY_KINDS` by default)."""
    from naavik.config_files.graph import FRAGMENT, MISSION, OTHER, SESSION, read_config_file_graph
    from naavik.config_files.new_files import project_layout
    from naavik.launcher.config.config_file_kinds import REPOSITORY_KINDS

    _one_source(kinds, graph)
    layout = project_layout(root)
    if graph is None:
        graph = read_config_file_graph(root, REPOSITORY_KINDS if kinds is None else kinds)
    contents = []
    for campaign in read_campaigns(root, layout):
        def files(folder: str, *kinds: str) -> tuple[str, ...]:
            return tuple(item.path for item in graph.files
                         if item.kind in kinds and _in_campaign_folder(item.path, campaign.folder, folder))

        contents.append(CampaignContents(campaign, files(SESSIONS_FOLDER, SESSION), files(MISSIONS_FOLDER, MISSION),
                                         files(layout.shared_components, FRAGMENT, SESSION, OTHER)))
    return contents


@dataclass(frozen=True)
class FilesOutsideCampaigns:
    """The repository's config files in no campaign: its shared components
    (`<layout.shared_components>/` at its root, shared by every campaign),
    and its sessions, missions and fragments elsewhere (made before
    campaigns: the files to move into one, `moves`). Paths from its root."""

    shared_components: tuple[str, ...]
    in_no_campaign: tuple[str, ...]


def files_outside_campaigns(root: str | os.PathLike, *, kinds=None, graph=None) -> FilesOutsideCampaigns:
    """The config files of the repository at `root` that are in no
    campaign (`FilesOutsideCampaigns`), from `graph` (its config file
    graph, read already) or read here with `kinds` (as `campaign_contents`)."""
    from naavik.config_files.graph import FRAGMENT, MISSION, OTHER, SESSION, read_config_file_graph
    from naavik.config_files.new_files import project_layout
    from naavik.launcher.config.config_file_kinds import REPOSITORY_KINDS

    _one_source(kinds, graph)
    layout = project_layout(root)
    if graph is None:
        graph = read_config_file_graph(root, REPOSITORY_KINDS if kinds is None else kinds)
    outside = [item for item in graph.files if campaign_of(item.path, layout) is None]
    return FilesOutsideCampaigns(
        tuple(item.path for item in outside
              if in_shared_components(item.path, layout) and item.kind in (FRAGMENT, SESSION, OTHER)),
        tuple(item.path for item in outside
              if not in_shared_components(item.path, layout) and item.kind in (SESSION, MISSION, FRAGMENT)))


def _one_source(kinds, graph) -> None:
    """`kinds` say how to read a graph; with one given, they would say nothing."""
    if kinds is not None and graph is not None:
        raise TypeError("give kinds or a graph read with them, not both")


def _in_campaign_folder(path: str, campaign_folder: str, folder: str) -> bool:
    """Whether `path` is inside the campaign's `folder` (`sessions`, ...)."""
    parts, base = PurePosixPath(path).parts, PurePosixPath(campaign_folder).parts
    return len(parts) > len(base) + 1 and parts[:len(base)] == base and parts[len(base)] == folder


def launched_file(receipt: Mapping) -> str | None:
    """The file a launch was made from, from its repository's root: its
    receipt's `manifest` (a mission file's path, or a session file's after
    `SESSION_LAUNCH_LABEL`); None when the receipt does not record one."""
    from naavik.launcher.actions.missions import SESSION_LAUNCH_LABEL

    manifest = receipt.get("manifest")
    if not isinstance(manifest, str) or not manifest:
        return None
    return manifest.removeprefix(SESSION_LAUNCH_LABEL)


def generated_from(receipt: Mapping) -> str | None:
    """The session file a launch's mission file was generated from, from
    its repository's root, when the session file was launched by itself
    (its receipt's `manifest` is `SESSION_LAUNCH_LABEL` and the path);
    None when its mission file is a regular one (or not recorded)."""
    from naavik.launcher.actions.missions import SESSION_LAUNCH_LABEL

    manifest = receipt.get("manifest")
    if not isinstance(manifest, str) or not manifest.startswith(SESSION_LAUNCH_LABEL):
        return None
    return manifest.removeprefix(SESSION_LAUNCH_LABEL) or None


def launch_campaign(receipt: Mapping, *, file: str | None = None) -> str | None:
    """The campaign of the file a launch was made from (`launched_file`;
    `file` instead when given: where that file is now), by its path and the
    layout its repository (the receipt's `repository`) has now. None: a file
    outside campaigns, or a receipt that records no file or repository, or a
    repository whose layout cannot be read (moved, deleted, its project file
    broken) -- the launch's campaign is not known."""
    from naavik.config_files.new_files import project_layout
    from naavik.launcher.errors import HpcError, PlanError

    path, repository = file if file is not None else launched_file(receipt), receipt.get("repository")
    if path is None or not isinstance(repository, str) or not os.path.isdir(repository):
        return None
    try:
        layout = project_layout(repository)
    except (HpcError, PlanError, OSError, ValueError):
        return None
    return campaign_of(path, layout)


def read_campaigns(root: str | os.PathLike, layout: Layout) -> list[Campaign]:
    """Every campaign of the repository at `root` (sorted by name): each
    folder of `layout.campaigns`, with its problem when its campaign file
    is missing or cannot be used."""
    import yaml

    base = Path(root) / layout.campaigns
    if not base.is_dir():
        return []
    campaigns = []
    for entry in sorted(base.iterdir()):
        if not entry.is_dir() or entry.name.startswith("."):
            continue
        folder = campaign_folder(layout, entry.name)
        if not valid_campaign_name(entry.name):
            campaigns.append(Campaign(entry.name, "", folder, f"{folder}: not a campaign name (letters, "
                                                              "digits, _ . -, starting with a letter or digit)"))
            continue
        file = entry / CAMPAIGN_FILE
        if not file.is_file():
            campaigns.append(Campaign(entry.name, "", folder, f"{folder} has no {CAMPAIGN_FILE}"))
            continue
        try:
            content = yaml.safe_load(file.read_text(encoding="utf-8"))
        except (OSError, yaml.YAMLError) as error:
            campaigns.append(Campaign(entry.name, "", folder, f"{folder}/{CAMPAIGN_FILE} cannot be read: {error}"))
            continue
        campaigns.append(Campaign.from_mapping(entry.name, folder, {} if content is None else content))
    return campaigns


class _CampaignFiles:
    """The campaign files, as a kind of the config file graph: a file named
    `campaign.yaml` whose top is a mapping. It names no other file."""

    name = CAMPAIGN

    def recognizes(self, path: str, top: Any) -> bool:
        return PurePosixPath(path).name == CAMPAIGN_FILE and (top is None or isinstance(top, Mapping))

    def references(self, path: str, top: Any) -> list[NamedFile]:
        return []

    def declared_name(self, path: str, top: Any) -> str | None:
        return None     # a campaign is named by its folder


CAMPAIGN_FILES = _CampaignFiles()
