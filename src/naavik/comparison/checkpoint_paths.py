"""Which launch, experiment and checkpoint a setting's value is the path of.

A run's checkpoints are saved under its launch's folder (`<batch_dir>/tasks/<group>/<recipe>/<NNN>/sessions/
<session>/checkpoints/<checkpoint>`), so a value that is such a path (a checkpoint a later launch started from, by
`from_mission`, a checkpoint reference resolved, or written out) names them, whichever way it was set: told by the
folders of the launches known here. A checkpoint copied to another host, or fetched, is under a folder of its launch's
name there: told by that name. `started_from` is every checkpoint an experiment's session names so."""

from __future__ import annotations

from collections.abc import Iterable, Mapping
from dataclasses import dataclass, replace
from typing import TYPE_CHECKING, Any

if TYPE_CHECKING:
    from naavik.comparison.effective import EffectiveConfig

#: Where a launch's folder keeps its experiments.
TASKS = "tasks"


@dataclass(frozen=True)
class CheckpointSource:
    """The checkpoint a value is the path of: its launch, its experiment (`group/recipe/NNN`), the iteration when
    its folder is named by it (None: by when it was saved), and its folder's name."""

    launch: str
    experiment: str
    iteration: int | None
    checkpoint: str


def launch_folders(views: Iterable) -> dict[str, str]:
    """Each launch's folder (`batch_dir`), by folder, of `views` (`services.batches.BatchView`s)."""
    return {view.batch_dir.rstrip("/"): view.batch_id for view in views
            if isinstance(getattr(view, "batch_dir", None), str) and view.batch_dir.strip("/")}


def checkpoint_of(value: Any, folders: Mapping[str, str]) -> CheckpointSource | None:
    """The checkpoint `value` is the path of, when it is a path to an experiment's checkpoint under one of `folders`
    (by folder, the launch it holds), or under a copy of one, a folder of its launch's name; else None."""
    if not isinstance(value, str) or f"/{TASKS}/" not in value:
        return None
    found = _in_folder(value, folders) or _in_copy(value, set(folders.values()))
    if found is None:
        return None
    launch, inside = found
    parts = [part for part in inside.split("/") if part]
    if len(parts) < 4:
        return None
    last = parts[-1]
    iteration = int(last) if last.isdigit() and "checkpoints" in parts[3:-1] else None
    return CheckpointSource(launch, "/".join(parts[:3]), iteration, last)


def _in_folder(value: str, folders: Mapping[str, str]) -> tuple[str, str] | None:
    """(the launch whose folder `value` is under, the rest of it past its experiments' folder), the deepest."""
    for folder in sorted(folders, key=len, reverse=True):
        if value.startswith(prefix := f"{folder}/{TASKS}/"):
            return folders[folder], value[len(prefix):]
    return None


def _in_copy(value: str, launches: set[str]) -> tuple[str, str] | None:
    """As `_in_folder`, by a folder named as one of `launches` is, wherever it is (a launch's id is its own)."""
    head, _, inside = value.partition(f"/{TASKS}/")
    launch = head.rpartition("/")[2]
    return (launch, inside) if launch in launches else None


@dataclass(frozen=True)
class StartedFrom:
    """A checkpoint an experiment was given: the setting that names it (`at`, its address), its path as the session
    has it, and which it is."""

    at: str
    path: str
    source: CheckpointSource


def started_from(config: EffectiveConfig, folders: Mapping[str, str],
                 recorded: Mapping[str, Any] | None = None) -> tuple[StartedFrom, ...]:
    """Every checkpoint of a launch in `folders` that the experiment `config` was given, in its session's order (a
    training may import from several; an analysis's is the one it analyses). A checkpoint whose folder does not say
    its iteration has the one known otherwise: the reference it was written as, or `recorded` (what the receipt
    keeps of the checkpoint a `from_mission` gave it: `{mission, experiment, iteration}`)."""
    from naavik.launcher.services.origins import leaves

    found = []
    for place, value in leaves(config.session or {}):
        source = checkpoint_of(value, folders)
        if source is None:
            continue
        if source.iteration is None:
            source = replace(source, iteration=_iteration_known(source, config.origin_of(place), recorded or {}))
        found.append(StartedFrom(_address(config.session, place), value, source))
    return tuple(found)


def _iteration_known(source: CheckpointSource, origin: Any, recorded: Mapping[str, Any]) -> int | None:
    from naavik.session.checkpoint_references import is_reference, parse_reference

    written = getattr(origin, "as_written", None)
    if is_reference(written):
        try:
            return parse_reference(written).iteration
        except ValueError:
            return None
    if (recorded.get("mission"), recorded.get("experiment")) == (source.launch, source.experiment):
        return recorded.get("iteration")
    return None


def _address(session: Mapping[str, Any], place: tuple) -> str:
    """The setting at `place` of `session`, as settings are named everywhere (`config.Fact.address`)."""
    from naavik.config_files.address import Address
    from naavik.launcher.framework import COMPONENT_GROUPS, session_only_keys

    keys = tuple(str(key) for key in place)
    if keys[0] in session_only_keys(session):
        return Address(None, keys).describe()
    name, *within = keys[1:] if keys[0] in COMPONENT_GROUPS and len(keys) > 1 else keys
    return Address(name, tuple(within)).describe()


__all__ = ["CheckpointSource", "StartedFrom", "checkpoint_of", "launch_folders", "started_from"]
