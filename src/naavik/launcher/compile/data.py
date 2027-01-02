"""Data sources (plan section 8): only addresses listed in `data_sources`
are data. Each source is exactly one of `copy_from_here`, `already_on_host`,
`prepare_on_host` (inside: `upload`, `cluster`, `prepare`)."""

from __future__ import annotations

import dataclasses
import os
import posixpath
import re
from collections.abc import Callable, Iterable, Mapping
from dataclasses import dataclass, field
from typing import TYPE_CHECKING, Any, Protocol

from naavik.config_files import address as addresses
from naavik.launcher import framework
from naavik.config_files.address import Address
from naavik.data import DataRequirement, requirement_key
from naavik.launcher.names import check_name, hash_value
from naavik.launcher.compile.content import ContentSummary
from naavik.launcher.compile.plan import Artifact, ExecutionPlan
from naavik.launcher.compile.data_migration import LegacyDelivery, placement
from naavik.launcher.config.schema import (
    PREPARATION_TOKEN,
    DatasetCopy,
    DatasetPreparation,
    PreparationRecipe,
    Profile,
    Resources,
    parse_preparation_recipe,
    parse_resources,
)
from naavik.launcher.errors import HpcError, Problems
from naavik.sorted_json import sorted_json

if TYPE_CHECKING:
    from naavik.launcher.compile.compiler import HeldOn

KINDS = ("upload", "cluster", "prepare")
#: A data source's kind as written -> its name inside.
WRITTEN_KINDS = {"copy_from_here": "upload", "already_on_host": "cluster",
                 "prepare_on_host": "prepare"}
#: A kind's settings as written -> their names inside (`Source.spec`).
WRITTEN_SPEC = {"content_version": "version", "path": "path", "command": "command",
                "rerun_when_changed": "inputs", "allocation": "resources"}


class LocalFacts(Protocol):
    """What the compiler may learn about the workstation. It never reads a
    copy's files: their content key is worked out when the mission is
    launched (`resolve_upload_contents`)."""

    repository_root: str
    home: str

    def exists(self, path: str) -> bool: ...


#: In a compiled plan, the content key's place in the location of a copy
#: into a datasets cache (`<cache>/<key>/<local path>`) until the launch
#: works the key out (`resolve_upload_contents`). Not hex, so never a key.
CONTENT_KEY_AT_LAUNCH = "content-key-checked-at-launch"
#: How a location holding `CONTENT_KEY_AT_LAUNCH` is shown.
CONTENT_KEY_SHOWN = "<content key>"
#: `Artifact.location_kind` of a copy into a datasets cache: its location
#: holds its content key.
CONTENT_KEYED = "content-keyed"


@dataclass(frozen=True)
class Source:
    name: str
    address: Address
    kind: str
    spec: dict
    resources: Resources | None = None


@dataclass(frozen=True)
class PrepareStep:
    id: str
    artifact: Artifact
    runs_on: str
    resources: Resources | None


@dataclass
class PlannedDownload:
    name: str
    requirement: DataRequirement
    class_path: str
    entry: Mapping
    root: str
    runs_on: str
    resources: Resources | None
    named: bool = False
    consumers: dict[tuple[Address, str], set[int]] = field(default_factory=dict)
    legacy_consumers: set[tuple[Address, str, str]] = field(default_factory=set)

    @property
    def location(self) -> str:
        return posixpath.join(self.root, self.requirement.subpath).rstrip("/") or "/"


#: Whether the host gives the place of the value at an address of one
#: experiment (by index): it is not a path of this machine then, so it is
#: neither copied from here nor mapped.
PlacedByHost = Callable[[int, Address], bool]


@dataclass
class DataResult:
    artifacts: list[Artifact]
    # task index -> {address: cluster path}
    rewrites: dict[int, dict[Address, str]]
    prepare_nodes: list[PrepareStep]
    # prepare node id -> task indices that use its path
    users: dict[str, set[int]]
    cluster_paths: list[str]
    rows: list[dict]
    legacy: list[LegacyDelivery] = field(default_factory=list)


def parse_sources(raw: tuple, problems: Problems, profile: Profile, notes: list[str] | None = None) -> list[Source]:
    """`notes`: what is worth saying about them is added to it."""
    notes = notes if notes is not None else []
    sources: list[Source] = []
    names = set()
    for index, item in enumerate(raw):
        where = f"data_sources[{index}]"
        if not isinstance(item, Mapping):
            problems.add(f"{where} must be a mapping")
            continue
        unknown = set(item) - {"name", "address", *WRITTEN_KINDS}
        if unknown:
            problems.add(f"{where}: unknown field(s) {', '.join(sorted(unknown))}")
        name = item.get("name")
        if problem := check_name(name, f"{where}.name"):
            problems.add(problem)
            continue
        if name in names:
            problems.add(f"{where}: source name '{name}' is used twice")
        names.add(name)
        target, target_problems = addresses.parse_address(item.get("address"), f"{where}.address")
        for problem in target_problems:
            problems.add(problem)
        kinds = [written for written in WRITTEN_KINDS if written in item]
        if len(kinds) != 1:
            problems.add(f"{where} must have exactly one of {', '.join(WRITTEN_KINDS)}")
            continue
        written = kinds[0]
        spec = item[written] if item[written] is not None else {}
        if not isinstance(spec, Mapping):
            problems.add(f"{where}.{written} must be a mapping")
            continue
        unknown = set(spec) - set(WRITTEN_SPEC)
        if unknown:
            problems.add(f"{where}.{written}: unknown field(s) {', '.join(sorted(unknown))}")
            continue
        kind = WRITTEN_KINDS[written]
        inside = {WRITTEN_SPEC[key]: value for key, value in spec.items()}
        resources = _check_spec(kind, inside, f"{where}.{written}", problems, profile, notes)
        if target is not None:
            sources.append(Source(name, target, kind, inside, resources))
    return sources


def _check_spec(kind, spec, where, problems, profile, notes) -> Resources | None:
    allowed = {
        "upload": {"version"},
        "cluster": {"path"},
        "prepare": {"command", "version", "inputs", "resources"},
    }[kind]
    unknown = set(spec) - allowed
    if unknown:
        written = {inside: name for name, inside in WRITTEN_SPEC.items()}
        problems.add(f"{where}: unknown field(s) "
                     f"{', '.join(sorted(written.get(key, key) for key in unknown))}")
    if kind == "upload" and "version" in spec and (
            not isinstance(spec["version"], str) or not spec["version"]):
        problems.add(f"{where}.content_version must be a non-empty string")
    if kind == "cluster" and "path" in spec and (
            not isinstance(spec["path"], str) or not posixpath.isabs(spec["path"])):
        problems.add(f"{where}.path must be an absolute path on the host")
    if kind != "prepare":
        return None
    parse_preparation_recipe(spec.get("command"), spec.get("version"), spec.get("inputs"), where, problems)
    resources = None
    if "resources" in spec:
        resources = parse_resources(spec["resources"], f"{where}.allocation", problems)
        if profile.prepare_location == "login":
            notes.append(f"{where}.allocation is not used: host '{profile.name}' prepares data on its login "
                         "node (data_preparation_runs_on)")
            resources = None
    elif profile.prepare_location == "job":
        resources = profile.preparation_resources
    return resources


def map_path(path: str, profile: Profile) -> str | None:
    """The cluster path for `path` through the longest matching `path_map`
    prefix, or None when no prefix matches."""
    best = None
    for local, remote in profile.path_map:
        if path == local or path.startswith(local.rstrip("/") + "/"):
            if best is None or len(local) > len(best[0]):
                best = (local, remote)
    if best is None:
        return None
    return best[1] + path[len(best[0]):]


def refused_upload(path: str, facts: LocalFacts) -> str | None:
    real = os.path.realpath(path)
    repo = os.path.realpath(facts.repository_root)
    home = os.path.realpath(facts.home)
    if real == "/" or real == home:
        return "is the filesystem root or the home directory"
    if repo == real or repo.startswith(real.rstrip("/") + "/"):
        return "contains the repository"
    if real.startswith(repo + "/"):
        return "is inside the repository (it travels with the source)"
    return None


def compile_sources(
        sources: list[Source],
        sessions: list[dict],
        profile: Profile,
        facts: LocalFacts,
        environment_key: str | None,
        code_identity: Any,
        problems: Problems,
        placed_by_host: PlacedByHost,
) -> DataResult:
    result = DataResult([], {}, [], {}, [], [])
    for source in sources:
        values: dict[str, list[int]] = {}
        for index, session in enumerate(sessions):
            problem = addresses.check_target(source.address, session)
            if problem:
                problems.add(f"data source '{source.name}': {problem}")
                break
            value = addresses.read(session, source.address)
            if addresses.is_missing(value):
                problems.add(
                    f"data source '{source.name}': {source.address.describe()} "
                    f"has no value in experiment {index}"
                )
                break
            if not isinstance(value, str):
                problems.add(
                    f"data source '{source.name}': {source.address.describe()} "
                    f"must hold a path string; got {value!r}"
                )
                break
            if placed_by_host(index, source.address):
                problems.add(
                    f"data source '{source.name}': {source.address.describe()} is at a "
                    "named path of the host in the session config; a data source says where "
                    "the data is too. Remove the source, or write the path without a name"
                )
                break
            values.setdefault(value, []).append(index)
        else:
            handler = {"upload": _upload, "cluster": _cluster, "prepare": _prepare}[source.kind]
            handler(source, values, profile, facts, environment_key, code_identity, problems, result)
    return result


def _rewrite(result: DataResult, indices, address, path):
    for index in indices:
        result.rewrites.setdefault(index, {})[address] = path


def _upload(source, values, profile, facts, _env, _code, problems, result):
    for value, indices in sorted(values.items()):
        destination = map_path(value, profile)
        cache_directory = profile.roots["data"]
        if destination is None and cache_directory is None:
            problems.add(f"data source '{source.name}': host '{profile.name}' must set "
                         "datasets_directory for legacy uploads without a mapped destination")
            continue
        artifact = _upload_artifact(
            source.name, value, facts, problems, f"data source '{source.name}'",
            destination=destination, cache_directory=cache_directory, version=source.spec.get("version"),
        )
        if artifact is not None and record_upload(result, artifact, problems):
            _rewrite(result, indices, source.address, artifact.location)
            options = {"source": value}
            options.update({"destination": destination} if destination is not None else {
                "cache_directory": cache_directory,
            })
            review = ("This legacy copy uses a declared content version. Named copies use a content key. "
                      "Choose a fresh destination before migrating." if source.spec.get("version") else None)
            result.legacy.append(LegacyDelivery(source.name, source.address, artifact.location,
                                                {"copy_from_here": options}, review=review))


def _upload_artifact(name: str, value: str, facts: LocalFacts, problems: Problems, where: str, *,
                     destination: str | None, cache_directory: str | None, version: str | None = None) -> Artifact | None:
    if not posixpath.isabs(value) or not facts.exists(value):
        problems.add(f"{where}: upload value {value!r} must be an absolute path that exists on this machine")
        return None
    if reason := refused_upload(value, facts):
        problems.add(f"{where}: {value} {reason}; refused")
        return None
    if version is not None:
        key = hash_value({"source_name": name, "version": version})
        details = {"local": value, "version": version, "declared": True}
    else:
        # Worked out from its files when it is launched (`resolve_upload_contents`).
        key = None
        details = {"local": value, "files": None, "size": None, "declared": False}
    if destination is not None:
        return Artifact("upload", name, key, destination, "user-chosen", details)
    assert cache_directory is not None
    if key is None:
        return Artifact("upload", name, None, cache_location(cache_directory, CONTENT_KEY_AT_LAUNCH, value),
                        CONTENT_KEYED, {**details, "cache_directory": cache_directory})
    return Artifact("upload", name, key, cache_location(cache_directory, key, value), "key-derived", details)


def cache_location(cache_directory: str, key: str, local: str) -> str:
    """Where a datasets cache keeps the copy of `local` whose content key is `key`."""
    return f"{cache_directory.rstrip('/')}/{key}{posixpath.normpath(local)}"


def shown_location(location: str) -> str:
    """`location` as people read it: a content key still to be worked out
    shown as `<content key>`."""
    return location.replace(CONTENT_KEY_AT_LAUNCH, CONTENT_KEY_SHOWN)


def plan_dataset_copy(name: str, copy: DatasetCopy, profile: Profile, facts: LocalFacts,
                      problems: Problems) -> Artifact | None:
    where = f"hosts.{profile.name}.datasets.{name}.copy_from_here"
    artifact = _upload_artifact(name, copy.source, facts, problems, where,
                                destination=copy.destination, cache_directory=copy.cache_directory)
    if artifact is not None and profile.local:
        source, destination = os.path.realpath(copy.source), os.path.realpath(artifact.location)
        if os.path.commonpath((source, destination)) in (source, destination):
            problems.add(f"{where}: the local source {source} overlaps the copy destination {destination}")
            return None
    return artifact


#: The detail of an upload that is a checkpoint copy (`plan_checkpoint_copy`):
#: {host: the host the checkpoint is held on (`Target.as_json()`),
#: checkpoint: its path there}.
COPIED_FROM = "copied_from"
#: A checkpoint copy's detail: which checkpoint of which mission it is
#: {mission, experiment, iteration, path: its folder relative to the
#: mission's, the same on its host, in the fetched copy here and in the
#: copy's place}.
IN_MISSION = "in_mission"
#: A checkpoint copy's detail once its content is worked out: the SHA-256 of
#: each of `CHECKPOINT_KEY_FILES` (its content key is made of them).
SHA256 = "sha256"
#: The files of a checkpoint its content key is made of: its manifest, which
#: records every component file's SHA-256, and the one file the manifest does
#: not cover (`naavik.session.checkpoint_format` MANIFEST_FILE, SESSION_FILE;
#: not imported, as it needs torch).
CHECKPOINT_KEY_FILES = ("manifest.json", "session.pt")


@dataclass(frozen=True)
class CheckpointContent:
    """What a checkpoint holds, as a checkpoint copy's content key sees it:
    the SHA-256 of each of `CHECKPOINT_KEY_FILES`; and its file count and size."""

    sha256: Mapping[str, str]
    files: int
    size: int

    @property
    def key(self) -> str:
        """The content key: the same checkpoint has it wherever it is read."""
        return hash_value({"checkpoint_files_sha256": {name: self.sha256[name] for name in CHECKPOINT_KEY_FILES}})


#: The place of a checkpoint copy that is its mission's fetched copy on this
#: machine (an analysis on this machine): made by fetching it, nothing sent.
FETCHED_COPY = "fetched-copy"


def plan_checkpoint_copy(mission: str, experiment: str, iteration: int, checkpoint: str, held_on: HeldOn,
                         profile: Profile) -> Artifact:
    """The checkpoint copy of `checkpoint`, a checkpoint of `mission`'s
    `experiment` at `iteration` held on another host (`held_on`), to the host
    `profile` names: an upload from this machine (the mission's fetched copy,
    `held_on.fetched_copy`, which it is first fetched into; or the checkpoint
    itself when it is on this machine) into the host's
    `checkpoint_copies_directory`, at
    `<directory>/<content key>/<mission>/<its path in the mission>`. Its
    content key is worked out when the mission is launched (its place holds
    `CONTENT_KEY_AT_LAUNCH` until then). For a host that is this machine the
    fetched copy is the copy (`FETCHED_COPY`): its place is the folder it is
    fetched into."""
    inside = held_on.mission_dir.rstrip("/") + "/"
    if not checkpoint.startswith(inside):
        raise ValueError(f"checkpoint {checkpoint} is not in its mission's folder {held_on.mission_dir}")
    relative = posixpath.normpath(checkpoint[len(inside):])
    local = (checkpoint if held_on.fetched_copy is None
             else os.path.join(held_on.fetched_copy, *relative.split("/")))
    if profile.local:
        if held_on.fetched_copy is None:
            raise ValueError(f"checkpoint {checkpoint} is on this machine, where the mission runs: it is no copy")
        location, location_kind = local, FETCHED_COPY
    else:
        location = f"{profile.roots['checkpoint_copies'].rstrip('/')}/{CONTENT_KEY_AT_LAUNCH}/{mission}/{relative}"
        location_kind = CONTENT_KEYED
    return Artifact(
        "upload", f"{experiment} at iteration {iteration} of {mission}", None, location, location_kind,
        {"local": local, "files": None, "size": None, "declared": False,
         COPIED_FROM: {"host": dict(held_on.host), "checkpoint": checkpoint},
         IN_MISSION: {"mission": mission, "experiment": experiment, "iteration": iteration, "path": relative}})


def upload_name(artifact: Artifact) -> str:
    """An upload as messages name it: a data source, or a checkpoint copy."""
    if COPIED_FROM in artifact.details:
        return f"checkpoint copy of {artifact.source}"
    return f"data source '{artifact.source}'"


def record_upload(result: DataResult, artifact: Artifact, problems: Problems) -> bool:
    details = artifact.details
    location = artifact.location
    shared = next((a for a in result.artifacts
                   if a.kind == "upload" and a.location == location), None)
    if (shared is not None and shared.key is None and artifact.key is None
            and shared.details["local"] != details["local"]):
        # Two local paths into one destination: allowed when their content is
        # the same, which only the launch knows (`resolve_upload_contents`).
        shared = None
    elif shared is not None and shared.key != artifact.key:
        # The same versioned legacy source can be listed under several names.
        if not (details.get("declared") and shared.details.get("declared")
                and shared.details["local"] == details["local"]
                and shared.details["version"] == details["version"]):
            problems.add(f"data sources '{shared.source}' and '{artifact.source}' would upload "
                         f"different content to the same location {location}")
            return False
    if shared is None:
        result.artifacts.append(artifact)
    size = details.get("size")
    result.rows.append({
        "source": artifact.source, "value": details["local"], "location": artifact.location,
        "size": "" if shared is not None or size is None else str(size),
        "kind": "upload" if shared is None else f"upload (shared with {shared.source})",
    })
    return True


def refuse_named_destination_conflicts(
        artifacts: list[Artifact], destinations: Iterable[tuple[str, str]], problems: Problems,
) -> None:
    """A named dataset writer owns its destination, including its contents."""
    writers = {(kind, posixpath.normpath(path)) for kind, path in destinations}
    if not writers:
        return
    for first in artifacts:
        first_path = posixpath.normpath(first.location)
        if (first.kind, first_path) not in writers:
            continue
        for second in artifacts:
            if second is first or (first.kind == second.kind == "upload" and first.key is second.key is None
                                   and first.location == second.location):
                # Copies into one destination, their content compared at launch.
                continue
            second_path = posixpath.normpath(second.location)
            if ((second.kind, second_path) in writers
                    and (second_path, second.kind, second.location) < (first_path, first.kind, first.location)):
                continue
            if first_path == second_path or (second.kind != "cluster" and
                    posixpath.commonpath((first_path, second_path)) in (first_path, second_path)):
                problems.add(f"data sources '{first.source}' and '{second.source}' have conflicting "
                             f"destinations at {first_path} and {second_path}")


def _cluster(source, values, profile, _facts, _env, _code, problems, result):
    for value, indices in sorted(values.items()):
        if "path" in source.spec:
            location = source.spec["path"]
        else:
            location = map_path(value, profile) or value
        if not posixpath.isabs(location):
            problems.add(
                f"data source '{source.name}': cluster path {location!r} is "
                "not absolute"
            )
            continue
        _rewrite(result, indices, source.address, location)
        record_existing_dataset(result, source.name, value, location)
        result.legacy.append(LegacyDelivery(source.name, source.address, location,
                                            {"already_on_host": {"root": location}}))


def record_existing_dataset(result: DataResult, name: str, value: str, location: str) -> None:
    if location in result.cluster_paths:
        return
    result.cluster_paths.append(location)
    result.artifacts.append(Artifact("cluster", name, None, location, "given", {"value": value}))
    result.rows.append({
        "source": name, "value": value, "location": location,
        "size": "", "kind": "cluster",
    })


def _prepare(source, values, profile, _facts, environment_key, code_identity, problems, result):
    paths: dict[str, set[int]] = {}
    for value, indices in values.items():
        location = map_path(value, profile) or value
        if not posixpath.isabs(location):
            problems.add(
                f"data source '{source.name}': prepare path {location!r} is "
                "not absolute"
            )
            continue
        paths.setdefault(location, set()).update(indices)
    for number, (location, indices) in enumerate(sorted(paths.items())):
        inputs = source.spec.get("inputs")
        recipe = PreparationRecipe(tuple(source.spec["command"]), source.spec["version"],
                                   tuple(inputs) if inputs is not None else None)
        artifact = _preparation_artifact(source.name, source.name, location, recipe, profile,
                                         environment_key, code_identity(inputs))
        node_id = f"prepare-{source.name}-{number}"
        _record_preparation(result, PrepareStep(node_id, artifact, profile.prepare_location, source.resources), indices)
        _rewrite(result, indices, source.address, location)
        runs_on, review = placement(profile.prepare_location, source.resources)
        recipe_config = {"command": list(recipe.command), "content_version": recipe.content_version}
        if inputs:
            recipe_config["rerun_when_changed"] = inputs
        result.legacy.append(LegacyDelivery(
            source.name, source.address, location,
            {"prepare_on_host": {"root": location, "recipe": source.name, "runs_on": runs_on}},
            recipe_config,
            review or (None if inputs else "This recipe tracks the whole commit. Migrating changes the cache key."),
        ))


def _preparation_artifact(name: str, recipe_name: str, location: str, recipe: PreparationRecipe,
                          profile: Profile, environment_key: str | None, revision: Mapping) -> Artifact:
    command = list(recipe.command)
    key = hash_value({
        "name": recipe_name,
        "version": recipe.content_version,
        "command": command,
        "environment": environment_key,
        "hooks": [list(profile.hooks["common"]), list(profile.hooks["prepare"])],
        "code": revision,
    })
    return Artifact("prepare", name, key, location, "user-chosen", {
        "command": command,
        "version": recipe.content_version,
        "inputs": list(recipe.rerun_when_changed) if recipe.rerun_when_changed is not None else None,
    })


def _record_preparation(result: DataResult, step: PrepareStep, indices: set[int]) -> None:
    artifact = step.artifact
    result.artifacts.append(artifact)
    result.prepare_nodes.append(step)
    result.users[step.id] = indices
    result.rows.append({"source": artifact.source, "value": artifact.location, "location": artifact.location,
                        "size": "", "kind": "prepare"})


def record_named_preparations(
        consumers: Mapping[str, set[int]], profile: Profile, recipes: Mapping[str, PreparationRecipe],
        recipes_file: str, environment_key: str | None, code_identity: Callable, result: DataResult,
        problems: Problems,
) -> list[str]:
    names = {row["source"] for row in result.rows}
    nodes = {(step.artifact.location, step.artifact.key): step for step in result.prepare_nodes}
    locations = []
    for name, indices in sorted(consumers.items()):
        placement = profile.datasets[name]
        assert isinstance(placement, DatasetPreparation)
        host_key = f"hosts.{profile.name}.datasets.{name}.prepare_on_host"
        project_key = f"{recipes_file}.dataset_preparations.{placement.recipe}"
        recipe = recipes.get(placement.recipe)
        if recipe is None:
            problems.add(f"{host_key}.recipe refers to missing {project_key}")
            continue
        revision = code_identity(recipe.rerun_when_changed, where=f"{project_key}.rerun_when_changed")
        source = _unique_source_name(name, names)
        artifact = _preparation_artifact(source, placement.recipe, placement.root, recipe, profile,
                                         environment_key, revision)
        locations.append(artifact.location)
        identity = (artifact.location, artifact.key)
        if (shared := nodes.get(identity)) is not None:
            if (shared.runs_on, shared.resources) != (placement.runs_on, placement.resources):
                problems.add(f"{host_key} uses different preparation settings than '{shared.artifact.source}' "
                             f"for the shared destination {artifact.location}")
            else:
                result.users[shared.id].update(indices)
            continue
        step = PrepareStep(f"prepare-{source}-0", artifact, placement.runs_on, placement.resources)
        _record_preparation(result, step, indices)
        nodes[identity] = step
    return locations


def expand_command(command: list[str], path: str) -> list[str]:
    def substitute(part: str) -> str:
        return PREPARATION_TOKEN.sub(
            lambda match: {"{path}": path, "{{": "{", "}}": "}"}[match.group(0)],
            part,
        )
    return [substitute(part) for part in command]


# Suggestion helper ---------------------------------------------------------


def _entry_paths(session: Mapping) -> dict[tuple, str]:
    """Session-level path prefix of every listed component -> its name."""
    reserved = framework.reserved_names(session.get("session_type"))
    prefixes = {}
    for key, value in session.items():
        if key in framework.COMPONENT_GROUPS and isinstance(value, Mapping):
            for name in value:
                prefixes[(key, name)] = name
        elif key not in reserved:
            prefixes[(key,)] = key
    return prefixes


def _scan(value, path, found):
    if isinstance(value, str):
        found.append((path, value))
    elif isinstance(value, Mapping):
        for key, item in value.items():
            _scan(item, path + (str(key),), found)
    elif isinstance(value, list):
        for position, item in enumerate(value):
            _scan(item, path + (str(position),), found)


def suggest_sources(
        sessions: list[dict],
        sources: list[Source],
        facts: LocalFacts,
        not_data: list | None = None,
) -> list[dict]:
    """`upload: {}` entries for absolute local paths not yet covered.
    `not_data`: per session, an address whose value is not data (the
    checkpoint `from_mission` writes), or None."""
    suggestions: dict[tuple, dict] = {}
    taken = {source.name for source in sources}
    for index, session in enumerate(sessions):
        prefixes = _entry_paths(session)
        claimed = set()
        addresses = [source.address for source in sources]
        if not_data is not None and not_data[index] is not None:
            addresses.append(not_data[index])
        for address in addresses:
            if address.component is None:
                claimed.add(address.path)
            else:
                for prefix, name in prefixes.items():
                    if name == address.component:
                        claimed.add(prefix + address.path)
        found: list[tuple[tuple, str]] = []
        _scan(session, (), found)
        for path, value in found:
            if path[:2] == ("session_config", "sessions_dir") or path in claimed:
                continue
            if not posixpath.isabs(value) or not facts.exists(value):
                continue
            if refused_upload(value, facts):
                continue
            target = None
            for prefix, name in prefixes.items():
                if path[:len(prefix)] == prefix and len(path) > len(prefix):
                    target = {"component": name, "path": list(path[len(prefix):])}
                    break
            if target is None:
                target = {"path": list(path)}
            if path not in suggestions:
                suggestions[path] = {"name": _suggested_name(path, taken), "address": target,
                                     "copy_from_here": {}}
    return list(suggestions.values())


_UNSAFE_NAME_CHARACTERS = re.compile(r"[^A-Za-z0-9_-]+")


def _suggested_name(path: tuple, taken: set[str]) -> str:
    """A valid source name from the last keys of `path` (component instances
    such as `imagenet#train` contain characters names may not), unique among
    `taken`, which it extends."""
    base = "_".join(part for part in path[-2:] if not part.isdigit())
    base = _UNSAFE_NAME_CHARACTERS.sub("_", base).strip("_") or "data"
    name, number = base, 2
    while name in taken:
        name, number = f"{base}_{number}", number + 1
    taken.add(name)
    return name


# Data requirements (declared by components) ----------------------------------


def _literal(part: str) -> str:
    """A command part `expand_command` leaves as it is (JSON has braces)."""
    return part.replace("{", "{{").replace("}", "}}")


def fetch_command(class_path: str, entry: Mapping, requirement: str) -> list[str]:
    """The prepare step that fetches one requirement on the target (the step
    holds the lease on the location, so the command takes none)."""
    from naavik.launcher import DATA_MODULES, EXECUTION_PROTOCOL_VERSION

    return ["python", "-m", DATA_MODULES[EXECUTION_PROTOCOL_VERSION], "fetch", "--component", class_path,
            "--config", _literal(sorted_json(entry, default=str)),
            "--requirement", requirement, "--under-lease"]


def queue_download(downloads: dict[str, PlannedDownload], item: PlannedDownload, address: Address,
                   task: int, problems: Problems) -> None:
    location = item.location
    was_legacy = not item.named
    known = downloads.setdefault(location, item)
    if requirement_key(known.requirement) != requirement_key(item.requirement):
        problems.add(f"data '{item.name}' and '{known.name}' would be fetched "
                     f"into the same location {location} with different content")
        return
    if (known.runs_on, known.resources) != (item.runs_on, item.resources):
        problems.add(f"data '{item.name}' and '{known.name}' use different preparation settings "
                     f"for the shared destination {location}")
        return
    known.named |= item.named
    known.consumers.setdefault((address, item.root), set()).add(task)
    if was_legacy:
        known.legacy_consumers.add((address, item.root, item.name))


def _unique_source_name(name: str, taken: set[str]) -> str:
    chosen, number = name, 2
    while chosen in taken:
        chosen, number = f"{name}-{number}", number + 1
    taken.add(chosen)
    return chosen


def record_downloads(downloads: dict[str, PlannedDownload], sources: list[Source], result: DataResult) -> None:
    names = {source.name for source in sources} | {row["source"] for row in result.rows}
    for number, (location, download) in enumerate(sorted(downloads.items())):
        name = _unique_source_name(download.name, names)
        requirement = download.requirement
        artifact = Artifact("prepare", name, requirement_key(requirement), location, "user-chosen", {
            "command": fetch_command(download.class_path, download.entry, requirement.name),
            "requirement": requirement.as_json(), "component": download.class_path,
        })
        node_id = f"fetch-{name}-{number}"
        result.artifacts.append(artifact)
        result.prepare_nodes.append(PrepareStep(node_id, artifact, download.runs_on, download.resources))
        users = result.users[node_id] = set()
        for (address, root), indices in download.consumers.items():
            users.update(indices)
            _rewrite(result, indices, address, root)
        if download.legacy_consumers:
            runs_on, review = placement(download.runs_on, download.resources)
            for address, root, legacy_name in sorted(download.legacy_consumers,
                                                     key=lambda entry: (entry[2], entry[0].describe(), entry[1])):
                result.legacy.append(LegacyDelivery(legacy_name, address, location,
                                                    {"download_on_host": {"root": root, "runs_on": runs_on}},
                                                    review=review))
        result.rows.append({"source": name, "value": location, "location": location,
                            "size": "" if requirement.size_hint is None else str(requirement.size_hint),
                            "kind": f"fetch ({requirement.name} {requirement.version})"})


def refuse_copies_placed_by_host(
        per_task: list[tuple],
        profile: Profile,
        problems: Problems,
        placed_by_host: PlacedByHost,
) -> None:
    """Data the host has copied from this machine, at a path of the host:
    there is nothing here to copy (nor may it be fetched to here)."""
    refused = set()
    for index, requirements in enumerate(per_task):
        for item in requirements:
            name = item.requirement["name"]
            if (profile.data.mode(name) != "upload" or (name, item.component) in refused
                    or not placed_by_host(index, Address(item.component, (item.requirement["path"],)))):
                continue
            refused.add((name, item.component))
            problems.add(
                f"data '{name}' ({item.component}) is at a named path of the host in the session "
                f"config, so it cannot be copied from this machine; on host '{profile.name}' set "
                f"dataset_delivery: {{{name}: already_on_host}} or {{{name}: download_on_host}}")


def compile_requirements(
        per_task: list[tuple],
        sessions: list[dict],
        sources: list[Source],
        profile: Profile,
        facts: LocalFacts,
        problems: Problems,
        result: DataResult,
        placed_by_host: PlacedByHost,
        downloads: dict[str, PlannedDownload],
) -> None:
    """Data requirements (`TaskRequirement`, per task index) as data on the
    target, by the profile's `data_modes`: `fetch` (a prepare step at the
    config's path, mapped), `upload` (the content-keyed upload of the
    config's path here), `present` (a given path, as `cluster`). An address a
    hand-written source already covers is left to it. What the host gives
    the place of is used as it is, not mapped."""
    covered = {source.address for source in sources}
    names = {source.name for source in sources} | {row["source"] for row in result.rows}
    # (mode, address, requirement name, the path the host gives or None)
    # -> {value: task indices}  (upload, present)
    plain: dict[tuple, dict[str, list[int]]] = {}
    for index, requirements in enumerate(per_task):
        for item in requirements:
            requirement = DataRequirement(**item.requirement)
            address = Address(item.component, (requirement.path,))
            if address in covered:
                continue
            mode = profile.data.mode(requirement.name)
            placed = placed_by_host(index, address)
            if mode == "upload" and not facts.exists(item.path):
                problems.add(
                    f"data '{requirement.name}' ({item.component}) is uploaded from this "
                    f"machine but is not at {item.path} yet; "
                    + ("`naavik launch` fetches it here first" if requirement.fetchable
                       else "it is obtained by hand: place it there"))
                continue
            if mode != "fetch":
                plain.setdefault((mode, address, requirement.name, item.path if placed else None), {}).setdefault(
                    item.path, []).append(index)
                continue
            if not requirement.fetchable:
                problems.add(
                    f"data '{requirement.name}' ({item.component}) cannot be fetched: it is "
                    f"obtained by hand; on host '{profile.name}' set dataset_delivery: "
                    f"{{{requirement.name}: copy_from_here}} or "
                    f"{{{requirement.name}: already_on_host}}")
                continue
            mapped = item.path if placed else map_path(item.path, profile) or item.path
            if not posixpath.isabs(mapped):
                problems.add(f"data '{requirement.name}' ({item.component}): {item.path!r} is "
                             "not an absolute path on the host")
                continue
            entry = {**framework.component_entry_of(sessions[index], item.component), requirement.path: mapped}
            resources = profile.preparation_resources if profile.prepare_location == "job" else None
            queue_download(downloads, PlannedDownload(requirement.name, requirement, item.class_path, entry,
                                                      mapped, profile.prepare_location, resources),
                           address, index, problems)

    for (mode, address, name, given), values in plain.items():
        source = Source(_unique_source_name(name, names), address, "upload" if mode == "upload" else "cluster",
                        {} if given is None else {"path": given})
        (_upload if mode == "upload" else _cluster)(
            source, values, profile, facts, None, None, problems, result)


def resolve_upload_contents(plan: ExecutionPlan, content_of: Callable[[str], ContentSummary],
                            checkpoint_contents: Callable[[list[Artifact]], Mapping[str, CheckpointContent]]
                            | None = None) -> ExecutionPlan:
    """`plan` with the content of each copy worked out: `content_of(local
    path)` (a walk of its files) once per local path of a copy from this
    machine; `checkpoint_contents(checkpoint copies)` once for all checkpoint
    copies, read where each checkpoint is ({location: CheckpointContent};
    HpcError when the plan has some and it is None). Each copy's key, file
    count and size go in its artifact, and a copy whose place holds
    `CONTENT_KEY_AT_LAUNCH` moves to its key wherever the compiler placed it
    (anywhere in the plan: a task's config, whose hash follows, its source,
    the checkpoints it took by reference; the preflight's paths). Copies of
    different content into one destination are refused (HpcError). HpcError
    too when the plan still names `CONTENT_KEY_AT_LAUNCH` after."""
    unchecked = [artifact for artifact in plan.artifacts if artifact.kind == "upload" and artifact.key is None]
    if not unchecked:
        return plan
    copies = [artifact for artifact in unchecked if COPIED_FROM in artifact.details]
    if copies and checkpoint_contents is None:
        raise HpcError(f"{upload_name(copies[0])}: its content is read where its checkpoint is, "
                       "which this step was not given a way to do")
    # A copy's content by its place (each checkpoint is read once, whichever
    # recipes chose it); a copy from this machine's by its local path.
    of_copies: dict[str, CheckpointContent] = dict(checkpoint_contents(copies)) if copies else {}
    if missing := [artifact for artifact in copies if artifact.location not in of_copies]:
        raise HpcError(f"{upload_name(missing[0])}: its content was not read")
    summaries: dict[str, ContentSummary] = {}
    for artifact in unchecked:
        local = artifact.details["local"]
        if COPIED_FROM in artifact.details or local in summaries:
            continue
        try:
            summaries[local] = content_of(local)
        except (OSError, ValueError) as error:
            raise HpcError(f"{upload_name(artifact)}: {error}") from error
    moved: dict[str, str] = {}
    artifacts: list[Artifact] = []
    checked: dict[str, Artifact] = {}
    for artifact in plan.artifacts:
        if artifact.kind != "upload" or artifact.key is not None:
            artifacts.append(artifact)
            continue
        details = {name: value for name, value in artifact.details.items() if name != "cache_directory"}
        summary: ContentSummary | CheckpointContent
        if COPIED_FROM in artifact.details:
            summary = of_copies[artifact.location]
            details[SHA256] = dict(summary.sha256)
        else:
            summary = summaries[artifact.details["local"]]
        details.update(files=summary.files, size=summary.size)
        location, location_kind = artifact.location, artifact.location_kind
        if location_kind == CONTENT_KEYED:
            # The compiler put the placeholder where the key goes (a datasets
            # cache: `cache_location`; checkpoint copies: `plan_checkpoint_copy`).
            location = location.replace(CONTENT_KEY_AT_LAUNCH, summary.key, 1)
            location_kind = "key-derived"
            moved[artifact.location] = location
        resolved = Artifact("upload", artifact.source, summary.key, location, location_kind, details)
        same_place = checked.get(location)
        if same_place is None:
            checked[location] = resolved
            artifacts.append(resolved)
        elif same_place.key != resolved.key:
            raise HpcError(f"{upload_name(same_place)} and {upload_name(resolved)} would upload "
                           f"different content to the same location {location}")

    def moved_in(value):
        if isinstance(value, str):
            for before, after in moved.items():
                value = value.replace(before, after)
            return value
        if isinstance(value, dict):
            return {name: moved_in(item) for name, item in value.items()}
        if isinstance(value, (list, tuple)):
            return type(value)(moved_in(item) for item in value)
        if dataclasses.is_dataclass(value) and not isinstance(value, type):
            # A record in the plan (a job node, its context): each of its fields.
            return dataclasses.replace(value, **{item.name: moved_in(getattr(value, item.name))
                                                 for item in dataclasses.fields(value) if item.init})
        return value

    tasks = []
    for task in plan.tasks:
        # Every field: the placeholder may be wherever a task holds a path (its
        # config, source, checkpoints taken by reference, the settings it fixes).
        moved_task = {item.name: moved_in(getattr(task, item.name)) for item in dataclasses.fields(task)
                      if item.name != "config_hash"}
        tasks.append(dataclasses.replace(task, **moved_task, config_hash=hash_value(moved_task["config"])))
    # Every other field of the plan too (the preflight's paths, and any field
    # that comes to hold one); its tasks and copies are rebuilt above.
    moved_plan = {item.name: moved_in(getattr(plan, item.name)) for item in dataclasses.fields(plan)
                  if item.name not in ("tasks", "artifacts")}
    resolved_plan = dataclasses.replace(plan, **moved_plan, tasks=tuple(tasks), artifacts=tuple(artifacts))
    if left := unresolved_places(resolved_plan):
        raise HpcError(f"the mission still names {CONTENT_KEY_AT_LAUNCH} after its uploads were checked, "
                       f"at {', '.join(left)}")
    return resolved_plan


def unresolved_places(plan: ExecutionPlan) -> list[str]:
    """Where `plan` still names `CONTENT_KEY_AT_LAUNCH` (a key worked out only
    at launch), or a copy without its content key; empty when nowhere."""
    places = [f"{upload_name(artifact)} (content key not worked out)"
              for artifact in plan.artifacts if artifact.kind == "upload" and artifact.key is None]

    def look(value, where: str) -> None:
        if isinstance(value, str):
            if CONTENT_KEY_AT_LAUNCH in value:
                places.append(where)
        elif isinstance(value, dict):
            for name, item in value.items():
                look(item, f"{where}.{name}")
        elif isinstance(value, (list, tuple)):
            for index, item in enumerate(value):
                look(item, f"{where}[{index}]")

    look(plan.as_json(), "plan")
    for task in plan.tasks:
        look(task.config, f"{task.name} config")
    return places
