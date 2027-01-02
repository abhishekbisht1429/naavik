"""JSON text with every mapping's keys in order: the same text for the same value, however it was put together."""

from __future__ import annotations

import json
from typing import Any


def sorted_json(value: Any, **options) -> str:
    """`value` as `json.dumps(value, sort_keys=True, **options)` writes it, a
    mapping whose keys have no order of their own too: one mixing texts and
    numbers, as YAML reads `{3: a, name: b}`, is ordered by its keys' text
    (Python cannot compare `3` with `"name"`)."""
    try:
        return json.dumps(value, sort_keys=True, **options)
    except TypeError:       # such keys; or a value that is not JSON, which the second try raises again
        return json.dumps(_in_order(value), **options)


def _in_order(value: Any) -> Any:
    if isinstance(value, dict):
        try:
            keys = sorted(value)
        except TypeError:
            # `3` and `"3"` are two keys with one text: told apart by their type.
            keys = sorted(value, key=lambda key: (str(key), type(key).__name__))
        return {key: _in_order(value[key]) for key in keys}
    if isinstance(value, (list, tuple)):
        return [_in_order(item) for item in value]
    return value
