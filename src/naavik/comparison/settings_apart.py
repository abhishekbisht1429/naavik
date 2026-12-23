"""What tells combinations of settings apart, said in short: the settings that name each (those it varies), and
its version (what its code, its config file and the leaves it has or lacks fix).

An analysis's own settings, as the summaries compare them, are every config leaf that differs between its sessions
(`reporting.summary`), its code among them (`code`, `config`), and `absent` for a leaf a session lacks. Analyses run
again after their code or config grew differ in dozens of such leaves at once: those are one change, a new version
(v1, v2, ...), not settings to name each combination by. What still differs within one version is what was varied
(a probe's depth): those name it."""

from __future__ import annotations

import json
from collections.abc import Mapping, Sequence
from dataclasses import dataclass
from typing import Any

from naavik.reporting.summary import ABSENT, CODE_KEY, CONFIG_KEY

#: The facts of a session that make a version by themselves (its code, its config file).
VERSION_KEYS = (CODE_KEY, CONFIG_KEY)


@dataclass(frozen=True)
class Version:
    """A version: the settings it fixes (one value each), and those of them that differ from the version before."""

    settings: tuple[tuple[str, Any], ...]
    differs: tuple[str, ...]


@dataclass(frozen=True)
class Apart:
    """`settings_apart`'s answer: the settings that name the combinations (in order), their versions (none when
    there is one), and each combination's version (None: none)."""

    named: tuple[str, ...]
    versions: tuple[Version, ...]
    version_of: tuple[int | None, ...]

    def named_in(self, combination: Mapping[str, Any]) -> tuple[tuple[str, Any], ...]:
        """The settings that name `combination`: its value of each named setting (`absent` when it has none)."""
        return tuple((name, combination.get(name, ABSENT)) for name in self.named)


def _same(value: Any) -> str:
    """A value as two equal ones share it (1 and 1.0 alike)."""
    if isinstance(value, (int, float)) and not isinstance(value, bool):
        value = float(value)
    return json.dumps(value, sort_keys=True, default=repr)


def settings_apart(combinations: Sequence[Mapping[str, Any]],
                   version_keys: Sequence[str] = VERSION_KEYS) -> Apart:
    """What tells `combinations` (each settings by name; in the order they were first met) apart.

    Settings all share are left out. A version is the values of `version_keys` and which settings are `absent`;
    with more than one, a setting each version fixes (one value within each) is the version's, and the rest, which
    vary within a version, name the combinations. Versions are numbered in the order first met."""
    names = sorted({name for combination in combinations for name in combination})
    value = lambda combination, name: combination.get(name, ABSENT)  # noqa: E731
    varying = [name for name in names if len({_same(value(each, name)) for each in combinations}) > 1]
    keys = [name for name in version_keys if name in varying]

    def base(combination) -> tuple:
        return (tuple(_same(value(combination, name)) for name in keys),
                tuple(name for name in varying if value(combination, name) == ABSENT))

    groups: dict[tuple, list[int]] = {}
    for index, combination in enumerate(combinations):
        groups.setdefault(base(combination), []).append(index)
    if len(groups) <= 1:
        return Apart(tuple(varying), (), tuple(None for _ in combinations))
    members = list(groups.values())
    fixed = [name for name in varying if name in keys or all(
        len({_same(value(combinations[index], name)) for index in group}) == 1 for group in members)]
    versions, version_of = [], [None] * len(combinations)
    for number, group in enumerate(members):
        settings = tuple((name, value(combinations[group[0]], name)) for name in fixed)
        before = dict(versions[-1].settings) if versions else None
        differs = () if before is None else tuple(
            name for name, each in settings if _same(each) != _same(before.get(name, ABSENT)))
        versions.append(Version(settings, differs))
        for index in group:
            version_of[index] = number
    return Apart(tuple(name for name in varying if name not in fixed), tuple(versions), tuple(version_of))


__all__ = ["Apart", "VERSION_KEYS", "Version", "settings_apart"]
