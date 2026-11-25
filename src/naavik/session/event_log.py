"""Where a session's event log lives: the one place that says so, for its
writer (the engine, or the `events` resource of a session run without it)
and for every reader."""

from __future__ import annotations

from pathlib import Path
from typing import Callable

from naavik import events

#: A session's event log, in its session directory.
SESSION_EVENTS_FILE = "events.jsonl"


def session_event_store(session_dir, on_warning: Callable[[str], None] | None = None
                        ) -> events.EventStore:
    """The store of the session whose directory is `session_dir`."""
    return events.FileStore(Path(session_dir) / SESSION_EVENTS_FILE, on_warning=on_warning)


__all__ = ["SESSION_EVENTS_FILE", "session_event_store"]
