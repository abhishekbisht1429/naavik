"""Stopping an action while it runs: its client (the bridge, for an
operation it runs on a thread) calls `Cancellation.cancel`; the action
checks it between its steps (`check`) and stops there, raising
`OperationCancelled`. A step already started (a copy, a job submitted) is
never cut short: threads cannot be stopped from outside, and a half-done
step would leave the mission in a state nothing records.
"""

from __future__ import annotations

import threading

from naavik.launcher.errors import HpcError


class OperationCancelled(HpcError):
    """The action stopped between two steps because it was cancelled."""


class Cancellation:
    """Asked for once (`cancel`), seen by the action at its next `check`."""

    def __init__(self) -> None:
        self._asked = threading.Event()

    def cancel(self) -> None:
        self._asked.set()

    @property
    def cancelled(self) -> bool:
        return self._asked.is_set()


def check(cancellation: Cancellation | None, before: str) -> None:
    """Stop (OperationCancelled) when `cancellation` was asked for: the
    action is about to do `before` ("submitting the jobs")."""
    if cancellation is not None and cancellation.cancelled:
        raise OperationCancelled(f"cancelled before {before}")
