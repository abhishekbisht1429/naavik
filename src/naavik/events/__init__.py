"""`naavik.events`: one subsystem through which everything long-running is
observed (operations, missions, sessions, their output).

A producer owns a log (`EventLog`) over a store (`EventStore`); anyone else
holds a reference (`EventLogRef`) and opens a reader through a transport
(`events.open(ref, via=...)`). Events notify; they never decide state.

Standalone: this package imports no other naavik module (a test enforces
it); the modules that use it hold the glue.
"""

from naavik.events.event import (
    DERIVED, RECORDED, Cursor, Durability, Event, Guarantees, ReadResult,
)
from naavik.events.event_types import (
    Delivery, EventTypeInfo, LogAbandoned, LogClosed, LogConflictingWriters, LogOpened,
    LogRecord, LogRepaired, OutputText, decode, event_type, event_types, type_info,
)
from naavik.events.log import EventLog
from naavik.events.reader import EventReader, Snapshot, Subscription, open
from naavik.events.refs import (
    EventLogRef, InProcess, LocalFiles, LogMissing, LogNotStarted, LogUnavailable, Transport,
)
from naavik.events.stores import (
    EventStore, FileStore, MemoryStore, ReadOnlyStore, ResumePoint, TeeStore, TextOutputStore,
)

__all__ = [
    "Cursor", "DERIVED", "Delivery", "Durability", "Event", "EventLog", "EventLogRef",
    "EventReader", "EventStore", "EventTypeInfo", "FileStore", "Guarantees", "InProcess",
    "LocalFiles", "LogAbandoned", "LogClosed", "LogConflictingWriters", "LogMissing",
    "LogNotStarted", "LogOpened", "LogRecord", "LogRepaired", "LogUnavailable", "MemoryStore",
    "OutputText", "RECORDED", "ReadOnlyStore", "ReadResult", "ResumePoint", "Snapshot",
    "Subscription", "TeeStore", "TextOutputStore", "Transport", "decode", "event_type",
    "event_types", "open", "type_info",
]
