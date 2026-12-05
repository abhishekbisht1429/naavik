"""What of a settings file may be changed for you (`Safe`), and what is
changed by hand only (`ByHand`): declared by the settings' owners (the
hosts file's own keys in `actions.settings`, each scheduler's in its
bundle) and shown and checked by `actions.settings`. Imports nothing of
naavik, so any owner may declare entries."""

from __future__ import annotations

from collections.abc import Callable
from dataclasses import dataclass
from typing import Any


@dataclass(frozen=True)
class ByHandValues:
    """Values of a safe entry that are not: `is_one`, why, and an example."""

    is_one: Callable[[Any], bool]
    reason: str
    example: str


@dataclass(frozen=True)
class Safe:
    """An entry that may be changed: its keys from the settings' top, the
    choice it belongs to (shown only where the file makes it; None: always),
    and what holds where the file does not set it: the value `default`, as
    the file would write it, or (None: no value stands for it) what
    `unset_means`. `by_hand`: values of it that are changed by hand only."""

    path: tuple[str, ...]
    within: tuple[str, ...] | None = None
    default: Any = None
    unset_means: str | None = None
    by_hand: ByHandValues | None = None


@dataclass(frozen=True)
class ByHand:
    """How an entry is changed by hand: why it is not changed here, an
    example of it (YAML), and a command that gives its value, if one does."""

    path: tuple[str, ...]
    reason: str
    example: str
    command: str | None = None
    #: The choice it belongs to (None: always).
    within: tuple[str, ...] | None = None


__all__ = ["ByHand", "ByHandValues", "Safe"]
