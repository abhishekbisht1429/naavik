"""`naavik.events`: one subsystem through which everything long-running is
observed (operations, missions, sessions, their output).

A producer owns a writer (`EventWriter`) over a store (`EventStore`, the one
abstraction for writing and reading); anyone else reads that store
(`EventReader`). The module that owns a kind of events says where their store is,
once, for its writer and readers alike. Events notify; they never decide
state.

Standalone: this package imports no other naavik module (a test enforces
it); the modules that use it hold the glue.
"""

from naavik.events.event import (
    DERIVED, RECORDED, Cursor, Durability, Event, Guarantees, ReadResult,
)
from naavik.events.event_types import (
    Delivery, EventTypeInfo, WriterAbandoned, WriterClosed, WriterConflicting, WriterOpened,
    LogMessage, StoreRepaired, OutputText, decode, event_type, event_types, type_info, whole_type_names,
)
from naavik.events.byte_sources import (ByteSource, ByteSourceBatch, FetchedFile, FileRead, LocalByteSource,
                                        LocalByteSourceBatch, RemoteByteSourceBatch)
from naavik.events.writer import EventWriter
from naavik.events.log_messages import LOG_MESSAGE_ORIGINS, LogMessageHandler
from naavik.events.reader import EventReader, Snapshot, Subscription
from naavik.events.file_formats import JSON_LINES, EventFileFormat, JsonLinesFormat
from naavik.events.stores import (
    EventStore, FileStore, MemoryStore, ReadOnlyStore, ResumePoint, TeeStore, TextOutputStore, summary_name,
)

__all__ = [
    "EventFileFormat", "JSON_LINES", "JsonLinesFormat",
    "ByteSource", "ByteSourceBatch", "summary_name", "Cursor", "FetchedFile", "FileRead", "LocalByteSourceBatch", "RemoteByteSourceBatch", "DERIVED", "Delivery", "Durability", "Event", "EventWriter", "EventReader",
    "EventStore", "EventTypeInfo", "FileStore", "LOG_MESSAGE_ORIGINS", "LocalByteSource", "LogMessageHandler", "Guarantees", "WriterAbandoned", "WriterClosed",
    "WriterConflicting", "WriterOpened", "LogMessage", "StoreRepaired", "MemoryStore",
    "OutputText", "RECORDED", "ReadOnlyStore", "ReadResult", "ResumePoint", "Snapshot",
    "Subscription", "TeeStore", "TextOutputStore", "decode", "event_type", "event_types",
    "type_info", "whole_type_names",
]
