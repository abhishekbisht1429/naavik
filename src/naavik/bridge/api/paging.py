"""Opaque cursors, and cursor pagination over a listing.

A client holds a cursor as an opaque string it never parses: a listing's
cursor names the last item a page ended with, a stream's is where its
reader continues (`naavik.events.Cursor`).
"""

from __future__ import annotations

import base64
import json
from collections.abc import Callable, Sequence
from typing import TypeVar

from naavik.bridge.api.errors import ApiError

Item = TypeVar("Item")
#: The most items a page holds.
MAX_LIMIT = 500


def opaque(value) -> str:
    """`value` (JSON) as an opaque cursor."""
    return base64.urlsafe_b64encode(json.dumps(value, separators=(",", ":")).encode()).decode()


def revealed(cursor: str):
    """The JSON value an opaque cursor holds; 400 `invalid_cursor` when it
    holds none."""
    try:
        return json.loads(base64.urlsafe_b64decode(cursor.encode()).decode())
    except (ValueError, UnicodeDecodeError):
        raise ApiError(400, "invalid_cursor", "the cursor is not one this bridge gave; "
                       "start again without it") from None


def page(items: Sequence[Item], key: Callable[[Item], str], *, cursor: str | None,
         limit: int) -> tuple[list[Item], str | None]:
    """The `limit` items after `cursor` (from the start without one), and
    the cursor of the next page (None: this is the last). A cursor naming
    no item is refused rather than read as the start."""
    if not 1 <= limit <= MAX_LIMIT:
        raise ApiError(422, "invalid_request", f"limit must be 1 to {MAX_LIMIT}")
    start = 0
    if cursor is not None:
        after = revealed(cursor)
        keys = [key(item) for item in items]
        if after not in keys:
            raise ApiError(400, "invalid_cursor", "the cursor names no item of this listing; "
                           "list again from the start")
        start = keys.index(after) + 1
    chosen = list(items[start:start + limit])
    more = start + limit < len(items)
    return chosen, (opaque(key(chosen[-1])) if more else None)
