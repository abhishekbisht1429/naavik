"""What to compare, as `naavik compare` and the bridge name it: an
experiment (its graph id), a launch (its experiments), or a tag (the
experiments it selects in the checkout's graph)."""

from __future__ import annotations

import os
from dataclasses import dataclass, field
from pathlib import Path
from typing import Iterable, Mapping, Sequence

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


@dataclass(frozen=True)
class Chosen:
    """What targets name, by launch (`chosen`)."""

    #: The launches named, in the order they were, each once.
    launches: tuple[str, ...]
    #: Of a launch not named whole (by an experiment or a tag): its experiments named (their names, in order).
    picks: Mapping[str, tuple[str, ...]] = field(default_factory=dict)


def chosen(targets: Iterable[str], *, root: str | os.PathLike | None = None,
           receipts_dir: str | Path | None = None) -> Chosen:
    """`targets` (as `experiments_of` takes them) by launch: a launch named is whole, whatever else names some
    of its experiments."""
    whole: dict[str, None] = {}
    picks: dict[str, dict[str, None]] = {}
    order: dict[str, None] = {}
    for target in targets:
        experiments = experiments_of([target], root=root, receipts_dir=receipts_dir)
        named_whole = not target.startswith(("experiment:", "tag:"))
        for experiment in experiments:
            launch, name = parts_of(experiment)
            order.setdefault(launch)
            if named_whole:
                whole.setdefault(launch)
            else:
                picks.setdefault(launch, {}).setdefault(name)
    return Chosen(tuple(order), {launch: tuple(names) for launch, names in picks.items() if launch not in whole})


def session_globs(found: Chosen, read: Sequence[str]) -> list[str]:
    """The globs of the session ids of what `found` names, among the sessions of the launches `read` (those of
    `found.launches` read together, with any others): as `reporting.discover_sessions` names sessions, an
    experiment's name (and each of its sessions, when it has several), after its launch's when more than one
    launch is read. None: every session read is named."""
    if not any(launch in found.picks for launch in read):
        return []
    several = len(read) > 1
    globs: list[str] = []
    for launch in read:
        if launch not in found.picks:
            globs.append(f"{launch}/*")
            continue
        for name in found.picks[launch]:
            session = f"{launch}/{name}" if several else name
            globs += [session, f"{session}/session_*"]
    return globs
