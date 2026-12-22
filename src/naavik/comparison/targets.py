"""What to compare, as `naavik compare` and the bridge name it: an
experiment (its graph id), a launch (its experiments), or a tag (the
experiments it selects in the checkout's graph)."""

from __future__ import annotations

import os
from pathlib import Path
from typing import Iterable

from naavik.comparison.effective import ComparisonError, parts_of


def experiments_of(targets: Iterable[str], *, root: str | os.PathLike | None = None,
                   receipts_dir: str | Path | None = None) -> tuple[str, ...]:
    """The experiments `targets` name, each once, in order: `experiment:<launch id>/<name>`;
    `launch:<id>` (or the id alone), every experiment its receipt records;
    `tag:<name>`, every experiment the tag selects in the checkout at `root`."""
    found: dict[str, None] = {}
    for target in targets:
        for experiment in _experiments(target, root, receipts_dir):
            found.setdefault(experiment)
    return tuple(found)


def _experiments(target: str, root, receipts_dir) -> tuple[str, ...]:
    from naavik.launcher.actions.file_and_launch_graph import experiment_node
    from naavik.launcher.actions.receipts import load_receipt
    from naavik.launcher.names import check_mission_id
    from naavik.launcher.services.receipt import recorded_experiments

    if target.startswith("experiment:"):
        parts_of(target)
        return (target,)
    if target.startswith("tag:"):
        from naavik.tags import members

        if root is None:
            raise ComparisonError(f"{target}: a tag is a checkout's; name the checkout")
        return tuple(item.node for item in members(root, target.removeprefix("tag:"), of="experiment"))
    launch = target.removeprefix("launch:")
    if check_mission_id(launch, "a launch") is not None:
        raise ComparisonError(f"{target!r} names no experiment, launch or tag (experiment:<launch id>/<name>, "
                              f"launch:<id>, tag:<name>)")
    _, receipt = load_receipt(launch, Path(receipts_dir) if receipts_dir is not None else None)
    names = recorded_experiments(receipt)
    if not names:
        raise ComparisonError(f"{launch} was launched before receipts recorded its experiments' sessions: "
                              f"there is nothing of it to compare")
    return tuple(experiment_node(launch, name) for name in names)
