"""Argument types shared by naavik's command-line programs."""

from __future__ import annotations

import argparse
from collections.abc import Callable


def count(minimum: int) -> Callable[[str], int]:
    """An argparse `type` for a whole number of at least `minimum`, so a
    value that would silently mean something else (a negative limit slicing
    off the newest entries) is refused with the reason."""

    def parse(text: str) -> int:
        try:
            value = int(text)
        except ValueError:
            raise argparse.ArgumentTypeError(f"{text!r} is not a whole number") from None
        if value < minimum:
            raise argparse.ArgumentTypeError(f"must be at least {minimum}; got {value}")
        return value

    parse.__name__ = f"count (at least {minimum})"
    return parse
