"""`LogMessageHandler`: Python's `logging` records and `warnings` as
`log.message` events, in any `EventWriter`.

Installed, it records each message once more beside where it already goes:
what reaches stderr today still reaches it, unchanged. Repeats and floods
are left out of the events (never out of stderr), counted, and summed up in
one last `log.message` when it is uninstalled (in the events only).
"""

from __future__ import annotations

import inspect
import logging
import threading
import time
import warnings
from collections.abc import Callable
from typing import Any

from naavik.events.event_types import LOG_MESSAGE_ORIGINS, LogMessage

#: The logger `logging.captureWarnings` sends warnings to: recorded here as
#: warnings already, so its copies are not recorded again.
_CAPTURED_WARNINGS_LOGGER = "py.warnings"
#: The handler's own logger: the summary of what it left out.
SUMMARY_LOGGER = "naavik.events"


class LogMessageHandler(logging.Handler):
    """Records `logging` records (from `record_level` up) and every warning
    shown as `log.message` events in `writer`.

    `install()` adds it to the root logger and wraps `warnings.showwarning`
    (the original still runs first); `uninstall()` undoes both, after
    recording the summary (into the events only: stderr stays as it was). A record no other handler takes is passed on to
    `logging.lastResort`, as it would be without this handler.

    Left out of the events: an exact repeat of a recorded message; messages
    past `burst` at once or past `per_second` sustained; new distinct
    messages once `max_distinct` were recorded (repeats are told apart by
    remembering each one).
    """

    def __init__(self, writer, *, rank: int | None = None, record_level: int = logging.WARNING,
                 burst: int = 100, per_second: float = 20.0, max_distinct: int = 10_000,
                 clock: Callable[[], float] = time.monotonic):
        super().__init__(level=logging.NOTSET)      # stderr's fallback sees every record
        if burst < 1 or per_second <= 0 or max_distinct < 1:
            raise ValueError("burst and max_distinct must be at least 1 and per_second positive")
        self.writer = writer
        self.rank = rank
        self.record_level = record_level
        self._burst, self._per_second, self._max_distinct = burst, per_second, max_distinct
        self._clock = clock
        self._tokens, self._refilled = float(burst), clock()
        self._recorded: set[tuple] = set()
        self._repeated = self._rate_limited = self._past_distinct = 0
        self._record_lock = threading.Lock()
        self._inside = threading.local()            # a message raised while recording one
        self._original_showwarning = None

    # Installing -----------------------------------------------------------------------

    @property
    def installed(self) -> bool:
        return self._original_showwarning is not None

    def install(self) -> "LogMessageHandler":
        if self.installed:
            raise RuntimeError("this LogMessageHandler is already installed")
        self._original_showwarning = warnings.showwarning
        warnings.showwarning = self._show_warning
        logging.getLogger().addHandler(self)
        return self

    def uninstall(self) -> None:
        """Record the summary of what was left out, then stop recording."""
        if not self.installed:
            return
        summary = self.summary()
        if summary:
            here = inspect.currentframe()
            self.writer.emit(LogMessage("logging", self.rank, "WARNING", SUMMARY_LOGGER, summary,
                                        __file__, here.f_lineno if here else 0))
        logging.getLogger().removeHandler(self)
        if warnings.showwarning == self._show_warning:
            warnings.showwarning = self._original_showwarning
        self._original_showwarning = None

    def __enter__(self) -> "LogMessageHandler":
        return self.install()

    def __exit__(self, *exc_info) -> None:
        self.uninstall()

    def summary(self) -> str | None:
        """What was left out of the events so far, or None."""
        parts = [f"{count} {what}" for count, what in (
            (self._repeated, "repeated"),
            (self._rate_limited, "over the rate limit"),
            (self._past_distinct, f"past the limit of {self._max_distinct} distinct messages"),
        ) if count]
        if not parts:
            return None
        return ("log messages left out of the events (all still shown on stderr): "
                + ", ".join(parts))

    # Receiving -------------------------------------------------------------------------

    def emit(self, record: logging.LogRecord) -> None:
        try:
            if record.levelno >= self.record_level and (
                    record.name != _CAPTURED_WARNINGS_LOGGER or not self.installed):
                self._record("logging", record.levelname, record.name, record.getMessage(),
                             record.pathname, record.lineno)
        except Exception:
            self.handleError(record)
        if not _taken_by_another_handler(record, self):
            fallback = logging.lastResort
            if fallback is not None and record.levelno >= fallback.level:
                fallback.handle(record)

    def _show_warning(self, message, category, filename, lineno, file=None, line=None):
        self._original_showwarning(message, category, filename, lineno, file, line)
        try:
            self._record("warnings", "WARNING", category.__name__, str(message),
                         str(filename), int(lineno))
        except Exception:
            self.handleError(None)

    # Recording -------------------------------------------------------------------------

    def _record(self, origin: str, level: str, name: str, message: str,
                filename: str, lineno: int) -> None:
        if getattr(self._inside, "active", False):
            return
        self._inside.active = True
        try:
            data = LogMessage(origin, self.rank, level, name, message, filename, lineno)
            if self._admit((origin, level, name, message, filename, lineno)):
                self.writer.emit(data)
        finally:
            self._inside.active = False

    def _admit(self, key: tuple) -> bool:
        with self._record_lock:
            if key in self._recorded:
                self._repeated += 1
                return False
            now = self._clock()
            self._tokens = min(self._burst, self._tokens + (now - self._refilled) * self._per_second)
            self._refilled = now
            if self._tokens < 1:
                self._rate_limited += 1
                return False
            if len(self._recorded) >= self._max_distinct:
                self._past_distinct += 1
                return False
            self._tokens -= 1
            self._recorded.add(key)
            return True


def _taken_by_another_handler(record: logging.LogRecord, handler: Any) -> bool:
    """Whether a handler other than `handler` is on the record's way up the
    loggers (the rule `logging` uses before falling back to lastResort)."""
    logger: Any = logging.getLogger(record.name)
    while logger is not None:
        if any(other is not handler for other in logger.handlers):
            return True
        if not logger.propagate:
            return False
        logger = logger.parent
    return False


__all__ = ["LOG_MESSAGE_ORIGINS", "LogMessageHandler", "SUMMARY_LOGGER"]
