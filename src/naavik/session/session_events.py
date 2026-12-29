"""Where a session's events live: the one place that says so, for its
writer (the engine, or the `event_emitter` resource of a session run without it)
and for every reader; and `session.events`, listening to it."""

from __future__ import annotations

from pathlib import Path
from typing import Callable

from naavik import events

#: A session's events, in its session directory.
SESSION_EVENTS_FILE = "events.jsonl"


def session_event_store(session_dir, on_warning: Callable[[str], None] | None = None
                        ) -> events.EventStore:
    """The store of the session whose directory is `session_dir`."""
    return events.FileStore(Path(session_dir) / SESSION_EVENTS_FILE, on_warning=on_warning)


class SessionEvents(events.EventReader):
    """`session.events`: listening to the session's events, from anywhere that
    has the session. It reads the session's store itself, so it sees every rank's events
    and the engine's; written by another process (the engine), they arrive
    about one flush interval late.

    Listening needs no declaration; emitting does, so `emit` here refuses
    and says how."""

    def emit(self, data) -> None:
        raise TypeError("session.events only listens: a component that emits declares "
                        "@requires_resource(\"event_emitter\") and emits through that resource")


__all__ = ["SESSION_EVENTS_FILE", "SessionEvents", "session_event_store"]
