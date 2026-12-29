"""Shared by the event tests: test event types and small waits."""

from __future__ import annotations

import time
from dataclasses import dataclass

from naavik import events


@events.event_type("test.step")
@dataclass(frozen=True)
class Step:
    index: int


@events.event_type("test.progress", delivery="latest", min_interval=60.0)
@dataclass(frozen=True)
class Progress:
    iteration: int


def wait_until(condition, timeout: float = 5.0) -> bool:
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        if condition():
            return True
        time.sleep(0.01)
    return condition()


def read_all(store) -> list[events.Event]:
    collected, cursor = [], None
    while True:
        result = store.read(cursor, 1000)
        collected.extend(result.events)
        cursor = result.cursor
        if not result.events:
            return collected


def types_of(collected) -> list[str]:
    return [event.type for event in collected]
