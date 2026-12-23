"""Which launch, experiment and checkpoint a setting's value is the path of.

A run's checkpoints are saved under its launch's folder (`<batch_dir>/tasks/<group>/<recipe>/<NNN>/sessions/
<session>/checkpoints/<checkpoint>`), so a value that is such a path (a checkpoint a later launch started from, by
`from_mission`, a checkpoint reference resolved, or written out) names them, whichever way it was set: told by the
folders of the launches known here."""

from __future__ import annotations

from collections.abc import Iterable, Mapping
from dataclasses import dataclass
from typing import Any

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
    """The checkpoint `value` is the path of, when it is a path under one of `folders` (by folder, the launch it
    holds) to an experiment's checkpoint; else None."""
    if not isinstance(value, str) or f"/{TASKS}/" not in value:
        return None
    for folder in sorted(folders, key=len, reverse=True):
        prefix = f"{folder}/{TASKS}/"
        if not value.startswith(prefix):
            continue
        parts = [part for part in value[len(prefix):].split("/") if part]
        if len(parts) < 4:
            return None
        last = parts[-1]
        iteration = int(last) if last.isdigit() and "checkpoints" in parts[3:-1] else None
        return CheckpointSource(folders[folder], "/".join(parts[:3]), iteration, last)
    return None


__all__ = ["CheckpointSource", "checkpoint_of", "launch_folders"]
