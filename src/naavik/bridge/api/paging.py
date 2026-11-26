"""Cursor pagination over a list in its listing's order: a cursor is an
opaque string naming the last item a page ended with."""

from __future__ import annotations

import base64
from collections.abc import Callable, Sequence
from typing import TypeVar

from naavik.bridge.api.errors import ApiError

Item = TypeVar("Item")
#: The most items a page holds.
MAX_LIMIT = 500


def page(items: Sequence[Item], key: Callable[[Item], str], *, cursor: str | None,
         limit: int) -> tuple[list[Item], str | None]:
    """The `limit` items after `cursor` (from the start without one), and
    the cursor of the next page (None: this is the last). A cursor naming
    no item is refused rather than read as the start."""
    if not 1 <= limit <= MAX_LIMIT:
        raise ApiError(422, "invalid_request", f"limit must be 1 to {MAX_LIMIT}")
    start = 0
    if cursor is not None:
        try:
            after = base64.urlsafe_b64decode(cursor.encode()).decode()
        except (ValueError, UnicodeDecodeError):
            after = None
        keys = [key(item) for item in items]
        if after is None or after not in keys:
            raise ApiError(400, "invalid_cursor", "the cursor names no item of this listing; "
                           "list again from the start")
        start = keys.index(after) + 1
    chosen = list(items[start:start + limit])
    more = start + limit < len(items)
    return chosen, (base64.urlsafe_b64encode(key(chosen[-1]).encode()).decode() if more else None)
