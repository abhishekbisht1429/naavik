"""Two runs compared, as data: what differs in their code, configs,
environments and devices (`naavik runs diff` prints it; the bridge serves it)."""

from __future__ import annotations

from collections.abc import Mapping
from dataclasses import dataclass
from pathlib import Path
from typing import Any

from naavik.runs.registry import Run


def flatten(value: Any, prefix: str = "") -> dict[str, Any]:
    if isinstance(value, dict):
        flat = {}
        for key, item in value.items():
            flat.update(flatten(item, f"{prefix}.{key}" if prefix else str(key)))
        return flat or {prefix: {}}
    return {prefix: value}


def _ignored(key: str, ignored) -> bool:
    return any(key == item or key.startswith(f"{item}.") for item in ignored)


@dataclass(frozen=True)
class Change:
    """One key that differs between two runs: its value in each, and
    whether each has it at all (`in_left` False: `left` is None, absent)."""

    key: str
    left: Any
    right: Any
    in_left: bool = True
    in_right: bool = True


@dataclass(frozen=True)
class Differences:
    """What differs between run `left` and run `right`."""

    left: str
    right: str
    #: Each run's code identity (its record's `code`), when their commits differ.
    code: tuple[dict, dict] | None
    #: Keys (dotted) of the first session configs.
    config: list[Change]
    environment: list[Change]
    #: The device (name, else device) of each rank, keyed by the rank.
    ranks: list[Change]
    #: Config keys left out (`ignored`) that do differ.
    not_compared: list[str]

    @property
    def any(self) -> bool:
        return bool(self.code or self.config or self.environment or self.ranks)


def _changes(left: Mapping, right: Mapping, keys) -> list[Change]:
    return [Change(str(key), left.get(key), right.get(key), key in left, key in right)
            for key in keys if left.get(key) != right.get(key) or (key in left) != (key in right)]


def run_differences(a: Run, b: Run, root: Path, ignored=()) -> Differences:
    """What differs between runs `a` and `b`, leaving out config keys in
    `ignored` (a key and everything under it): those that differ between
    runs by construction."""
    code_a, code_b = a.record.get("code") or {}, b.record.get("code") or {}
    # A run without a stored config has no keys to compare (not one empty key).
    config_a, config_b = (flatten(config) if config else {} for config in (a.config(root), b.config(root)))
    config = _changes(config_a, config_b, sorted(set(config_a) | set(config_b)))
    env_a, env_b = a.record.get("environment") or {}, b.record.get("environment") or {}

    def device(run: Run, rank: int):
        facts = run.ranks.get(rank) or {}
        return facts.get("name") or facts.get("device")

    ranks = [Change(str(rank), device(a, rank), device(b, rank), rank in a.ranks, rank in b.ranks)
             for rank in sorted(set(a.ranks) | set(b.ranks)) if device(a, rank) != device(b, rank)]
    return Differences(
        a.run_id, b.run_id,
        (code_a, code_b) if code_a.get("sha") != code_b.get("sha") else None,
        [change for change in config if not _ignored(change.key, ignored)],
        [change for change in _changes(env_a, env_b, sorted(set(env_a) | set(env_b)))
         if change.left != change.right],
        ranks,
        sorted(change.key for change in config if _ignored(change.key, ignored)),
    )
