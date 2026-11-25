"""The `event_emitter` resource: how a component emits the session's events.

Emitting is a contract, so a component that emits declares it
(`@requires_resource("event_emitter")`) and calls `emit` with an instance of a
registered event type (`naavik.events.event_type`); listening needs no
declaration. The resource is on every rank.

Under the engine, each rank emits through its worker's log, which the
engine appends to the session's log (it stays the one writer). A session
run without the engine (built and run directly, e.g. in a notebook) has no
such log: the resource then owns the session's log itself
(`{session_dir}/events.jsonl`) and closes it at teardown, so there is still
one writer. It holds no state, so it is never checkpointed (a restored
sequence would repeat).
"""

from __future__ import annotations

import sys
from typing import TYPE_CHECKING, Any

from naavik import events
from naavik.components import Resource, resource
from naavik.session.event_log import session_event_store

if TYPE_CHECKING:
    from naavik.session import Session

#: How a log the resource owns closes: teardown is not told whether the
#: session failed, so it claims no outcome.
ENDED = "ended"


def _warn(message: str) -> None:
    print(f"warning: session events: {message}", file=sys.stderr, flush=True)


@resource("event_emitter")
class EventEmitter(Resource):
    """Emits the session's events (see the module docstring). It takes no
    config and has no constructor of its own, so a component requiring it
    gets it without a config entry."""

    _log: events.EventLog | None = None
    _owned = False
    _set_up = False

    def setup(self, session: "Session") -> None:
        self._set_up = True
        log = session._event_log
        if log is None:
            try:
                log = events.EventLog(session_event_store(session.session_config.session_dir,
                                                          on_warning=_warn), on_error=_warn)
            except Exception as error:
                # Telemetry never harms its producer: one warning, then the
                # session's events are not recorded.
                _warn(f"cannot open the session's event log ({type(error).__name__}: "
                      f"{error}); its events are not recorded")
                return
            self._owned = True
        self._log = log

    def emit(self, data: Any) -> None:
        """Record `data`, an instance of a registered event type (never
        blocks; a type that is not registered is refused)."""
        if not self._set_up:
            raise RuntimeError("the event_emitter resource emits between its setup and teardown")
        events.type_info(data)               # LookupError: not an event type
        if self._log is not None:
            self._log.emit(data)

    def teardown(self, session: "Session") -> None:
        self._release()

    def rollback_setup(self, session: "Session") -> None:
        self._release()

    def _release(self) -> None:
        log, owned = self._log, self._owned
        self._log, self._owned, self._set_up = None, False, False
        if owned and log is not None:
            log.close(ENDED)


__all__ = ["ENDED", "EventEmitter"]
