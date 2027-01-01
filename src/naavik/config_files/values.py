"""Config values compared."""

from __future__ import annotations

from collections.abc import Mapping
from typing import Any


def equal_by_type(left: Any, right: Any) -> bool:
    """Equal and of one type, inside lists and maps too: `1` is not `1.0` nor
    `true`, `[1]` is not `[1.0]`; a `.nan` is another. How receipts tell
    values apart (`reporting.config_paths.same_value` is how settings are
    compared for a reader: there `1` and `1.0` are the same)."""
    if type(left) is not type(right):
        return False
    if isinstance(left, Mapping):
        return left.keys() == right.keys() and all(equal_by_type(left[key], right[key]) for key in left)
    if isinstance(left, (list, tuple)):
        return len(left) == len(right) and all(map(equal_by_type, left, right))
    return left == right or (left != left and right != right)
