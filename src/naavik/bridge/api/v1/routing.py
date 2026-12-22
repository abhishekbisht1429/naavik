"""How a route serves a domain function: the templates every route uses,
and what such routes share.

A route is a function that calls a domain function and returns what it
gave, registered with one of four templates:
- `domain_route`: the result (an object, a list of them, or a mapping of
  them) served as the route's response model, which reads the domain
  objects by their attributes (`FromDomain`);
- `domain_stream`: the result is an event store (`naavik.events`), or a
  `StreamFrom` (a store and where its stream starts), served as a stream
  of its events (SSE), and as a snapshot at `.../snapshot`;
- `domain_operation`: the result is an action's prepared plan, served as
  what it would do (its summary) and kept until a client confirms it,
  which runs it as an operation (`naavik.bridge.operations`);
- `domain_file`: the result is a file (its `path` and `content`), served
  as its bytes.
Errors are domain exceptions, answered by `errors.install` by their type;
a route catches nothing.
"""

from __future__ import annotations

import fnmatch
import functools
import inspect
import threading
import urllib.parse
from datetime import datetime
from collections.abc import Callable
from typing import Annotated, Any, Generic, Literal, NamedTuple, TypeVar

from fastapi import APIRouter, Depends, Header, Request, params
from fastapi.responses import Response, StreamingResponse
from pydantic import BeforeValidator, ConfigDict, TypeAdapter
from pydantic_core import to_json

from starlette.concurrency import run_in_threadpool

from naavik.bridge.api.errors import ApiError
from naavik.bridge.api.model import ApiModel
from naavik.bridge.api.paging import opaque, revealed
from naavik.components.catalog import SESSION_TYPES
from naavik.session.config import TRAINING_SESSION_TYPE

Item = TypeVar("Item")


class FromDomain(ApiModel):
    """A response model built from a domain object's attributes."""

    model_config = ConfigDict(from_attributes=True)


class Reported(FromDomain):
    """A response that carries what its domain call warned about."""

    warnings: list[str] = []


class Page(FromDomain, Generic[Item]):
    """One page of a listing; `next_cursor` asks for the next (None: last)."""

    items: list[Item]
    next_cursor: str | None


class Reading:
    """What a domain read of missions needs (a route's dependency): the
    default host selection and receipts, and a reporter keeping its
    warnings for the response (`Reported`)."""

    def __init__(self) -> None:
        from naavik.launcher.actions.hosts import HostSelection
        from naavik.launcher.actions.reporting import OperationReporter, OperationWarning

        self.warnings: list[str] = []

        def keep(data) -> None:
            if isinstance(data, OperationWarning):
                self.warnings.append(data.text)

        self.arguments = {"receipts_dir": None, "selection": HostSelection(),
                          "report": OperationReporter(listeners=[keep])}


def domain_route(router: APIRouter, path: str, response_model: Any, **options) -> Callable:
    """Register the decorated function as `GET path`: it returns a domain
    result, served as `response_model` (read from the result's attributes;
    a `Reported` one also gets the warnings of the route's `Reading`). A
    function with parameters read from the request's body (`Body`, each with
    a default) is served as `POST path` too, with them: as `GET` without them,
    each then its default."""
    adapter = TypeAdapter(response_model)

    def register(function: Callable) -> Callable:
        @functools.wraps(function)
        def route(*args, **kwargs):
            served = adapter.validate_python(function(*args, **kwargs), from_attributes=True)
            reading = next((value for value in kwargs.values() if isinstance(value, Reading)), None)
            if reading is not None and isinstance(served, Reported):
                served = served.model_copy(update={"warnings": reading.warnings})
            return served

        signature = inspect.signature(function, eval_str=True)          # its types, wherever it was written
        posted = {name: parameter.default for name, parameter in signature.parameters.items()
                  if isinstance(parameter.default, params.Body)}
        if not posted:
            router.get(path, response_model=response_model, **options)(route)
            return function
        required = [name for name, body in posted.items() if body.is_required()]
        if required:
            raise TypeError(f"{path}: a parameter read from the body has a default, for the route served by GET "
                            f"without it; {', '.join(required)} has none")
        router.post(path, response_model=response_model, **options)(route)

        @functools.wraps(function)
        def got(*args, **kwargs):
            return route(*args, **kwargs, **{name: body.get_default(call_default_factory=True) for name, body in posted.items()})

        got.__signature__ = signature.replace(parameters=[parameter for name, parameter in signature.parameters.items()
                                                          if name not in posted])
        router.get(path, response_model=response_model, **options)(got)
        return function

    return register


#: The files a page may show, by extension, as what; any other is downloaded.
SHOWN_FILE_TYPES = {
    "png": "image/png", "jpg": "image/jpeg", "jpeg": "image/jpeg", "gif": "image/gif",
    "webp": "image/webp", "svg": "image/svg+xml",
    "txt": "text/plain; charset=utf-8", "log": "text/plain; charset=utf-8",
    "out": "text/plain; charset=utf-8", "md": "text/markdown; charset=utf-8",
    "yaml": "text/plain; charset=utf-8", "yml": "text/plain; charset=utf-8",
    "csv": "text/csv; charset=utf-8", "json": "application/json",
}
#: What every served file is sent with: its type is never guessed from its
#: bytes, and opened on its own it runs nothing (an SVG's or HTML's script).
_FILE_HEADERS = {"X-Content-Type-Options": "nosniff", "Content-Security-Policy": "sandbox"}


def domain_file(router: APIRouter, path: str, **options) -> Callable:
    """Register the decorated function as `GET path`: it returns a domain
    file (`path`, `content`), served as its bytes -- as its type when
    `SHOWN_FILE_TYPES` has it, else as a download."""

    def register(function: Callable) -> Callable:
        @functools.wraps(function)
        def route(*args, **kwargs):
            found = function(*args, **kwargs)
            name = found.path.rsplit("/", 1)[-1]
            shown = SHOWN_FILE_TYPES.get(name.rsplit(".", 1)[-1].lower()) if "." in name else None
            headers = dict(_FILE_HEADERS)
            if shown is None:
                headers["Content-Disposition"] = f"attachment; filename*=UTF-8''{urllib.parse.quote(name)}"
            return Response(found.content, media_type=shown or "application/octet-stream", headers=headers)

        router.get(path, response_class=Response, responses={
            200: {"description": "The file's bytes.", "content": {"application/octet-stream": {}}}},
            **options)(route)
        return function

    return register


def run_registry():
    """The run registry of this machine (a route's dependency)."""
    from naavik.runs.registry import registry_dir

    root = registry_dir()
    if root is None:
        raise ApiError(404, "registry_off", "the run registry is turned off on this machine")
    return root


def repository_catalog(request: Request,
                       session_type: Literal[SESSION_TYPES] = TRAINING_SESSION_TYPE,
                       components_package: str | None = None):
    """The catalog of the bridge's repository for `session_type`, with a
    project's `components_package` imported first (a route's dependency),
    read in a separate process: `isolated_project.read_catalog`."""
    from naavik.components.isolated_project import read_catalog

    return read_catalog(request.app.state.settings.repository, session_type=session_type,
                        components_package=components_package)


# -- streams -------------------------------------------------------------------------------

#: Events read at most at once, and the seconds a read waits for more
#: (each empty wait sends a keep-alive comment).
STREAM_BATCH = 500
STREAM_WAIT = 5.0


def _cursor_text(value):
    """An `events.Cursor` as the opaque string a client holds."""
    return opaque(value.as_json()) if hasattr(value, "as_json") else value


#: A reader's place in a stream, as a client holds it.
OpaqueCursor = Annotated[str, BeforeValidator(_cursor_text)]


class StreamedEvent(FromDomain):
    """One event of a stream (`naavik.events.Event`)."""

    type: str
    version: int
    #: Which writer wrote it, and its place in the store: (epoch, seq).
    epoch: int
    seq: int
    #: UTC, for display only.
    time: str
    source: str
    data: dict[str, Any]


class StreamSnapshot(FromDomain):
    """Where a stream stands (`naavik.events.Snapshot`): the last event of
    each type, whether its writer closed it (and how) or is gone, and the
    cursor a stream continues from."""

    latest: dict[str, StreamedEvent]
    cursor: OpaqueCursor
    closed: str | None
    abandoned: bool
    conflicting_writers: list[int]
    reset: bool


class StreamFrom(NamedTuple):
    """What a stream route may return instead of a bare store: the store,
    and where a stream that brings no cursor of its own starts (a client
    resuming after its `Last-Event-ID` continues from there instead)."""

    store: Any
    start: Any = None


def _from(result) -> StreamFrom:
    return result if isinstance(result, StreamFrom) else StreamFrom(result)


class Following:
    """Where a stream starts and what it sends (a stream route's dependency):
    after `Last-Event-ID` (a reconnecting client's) or `cursor`, else from
    the start; only the events whose type matches one of `types`
    (comma-separated patterns, as `naavik events --type`); and, unless
    `follow` is false, on as events come rather than ending once caught up."""

    def __init__(self, cursor: str | None = None, types: str | None = None, follow: bool = True,
                 last_event_id: str | None = Header(None, alias="Last-Event-ID")) -> None:
        from naavik.events import Cursor

        given = last_event_id or cursor
        try:
            self.cursor = Cursor.from_json(revealed(given)) if given else None
        except ValueError:
            raise ApiError(400, "invalid_cursor", "the cursor is not one this bridge gave; "
                           "start again without it") from None
        self.types = [item.strip() for item in types.split(",") if item.strip()] if types else None
        self.follow = follow

    @property
    def whole_types(self) -> frozenset[str] | None:
        """`types` when each is a whole name: the store then skips the
        others itself (`naavik.events.whole_type_names`)."""
        from naavik.events import whole_type_names

        return whole_type_names(self.types)

    def keeps(self, event) -> bool:
        return self.types is None or any(fnmatch.fnmatchcase(event.type, pattern)
                                         for pattern in self.types)


def _message(kind: str, data: dict, cursor=None) -> bytes:
    """One server-sent event: its cursor (`id`; none for an `error`, which
    is no place to resume from), kind and JSON data. A number that is not
    finite (a NaN loss) is written as the string "NaN", "Infinity" or
    "-Infinity": JSON cannot hold it as a number, a client would refuse the
    whole message, and null already means a value not recorded (`loss=None`:
    no optimizer reports one). A client reads the string back where it
    reads a number."""
    place = "" if cursor is None else f"id: {_cursor_text(cursor)}\n"
    return (f"{place}event: {kind}\n".encode()
            + b"data: " + to_json(data, inf_nan_mode="strings") + b"\n\n")


async def _messages(request: Request, stream: StreamFrom, following: Following):
    """A store's events as server-sent events: each read is one `events`
    message (its events, and `reset` when the place asked for is beyond
    what the store keeps), so a client resuming from its `id` gets no
    event twice. A followed stream goes on until the client leaves: a
    `writer.closed` event is passed on, not an end (a resume or another
    operation writes on); not following, `end` once caught up. A read that
    fails ends the stream with one `error` message: the error in the one
    shape (`domain_error`) and its HTTP status, as a refused request has."""
    from naavik.bridge.api.errors import domain_error, error_body

    store, cursor = stream.store, following.cursor or stream.start
    while not await request.is_disconnected():
        try:
            result = await run_in_threadpool(store.read, cursor, STREAM_BATCH,
                                             STREAM_WAIT if following.follow else 0.0, following.whole_types)
        except Exception as error:      # the response has started: said in the stream
            status, code, message, problems = domain_error(error)
            yield _message("error", {"status": status, **error_body(code, message, problems)})
            return
        cursor = result.cursor
        chosen = [event.as_json() for event in result.events if following.keeps(event)]
        if chosen or result.reset:
            yield _message("events", {"events": chosen, "reset": result.reset}, cursor)
        elif not following.follow and not result.events:
            yield _message("end", {}, cursor)
            return
        else:
            yield b": waiting\n\n"


def domain_stream(router: APIRouter, path: str, *, snapshot: bool = True) -> Callable:
    """Register the decorated function, which returns an event store from a
    domain function (or a `StreamFrom`), as `GET path`: its events as server-sent events
    (`Following` says from where and which); and, with `snapshot`, as `GET
    path/snapshot`: where they stand (`StreamSnapshot`)."""

    def register(function: Callable) -> Callable:
        # Annotations resolved where the route is written (a module with
        # postponed annotations holds them as text).
        signature = inspect.signature(function, eval_str=True)

        async def stream(*args, _request: Request, _following: Following, **kwargs):
            stream = _from(await run_in_threadpool(function, *args, **kwargs))
            return StreamingResponse(_messages(_request, stream, _following),
                                     media_type="text/event-stream")

        stream.__name__, stream.__doc__ = function.__name__, function.__doc__
        stream.__signature__ = signature.replace(parameters=[
            *signature.parameters.values(),
            inspect.Parameter("_request", inspect.Parameter.KEYWORD_ONLY, annotation=Request),
            inspect.Parameter("_following", inspect.Parameter.KEYWORD_ONLY,
                              default=Depends(Following), annotation=Following)])
        router.get(path, response_class=StreamingResponse, **_described(function))(stream)
        if snapshot:
            @functools.wraps(function)
            def stand(*args, **kwargs):
                from naavik.events import EventReader

                return EventReader(_from(function(*args, **kwargs)).store).snapshot()

            stand.__name__ = f"{function.__name__}_snapshot"
            domain_route(router, f"{path}/snapshot", StreamSnapshot)(stand)
        return function

    return register


# -- operations ----------------------------------------------------------------------------


def bridge_operations(request: Request):
    """The bridge's operations (a route's dependency), kept in
    `$XDG_STATE_HOME/naavik/bridge/operations/`: made when first used, so a
    bridge that runs none touches nothing there."""
    from naavik.bridge.operations import Operations
    from naavik.paths import app_dir

    state = request.app.state
    with _operations_made:
        if getattr(state, "operations", None) is None:
            state.operations = Operations(app_dir("state") / "bridge" / "operations")
    return state.operations


_operations_made = threading.Lock()


class Prepared(Reported, Generic[Item]):
    """A prepared operation: what it would do (`summary`), waiting until
    `expires` for its confirmation (`POST /operations/{kind}` with
    `prepared`)."""

    prepared: str
    kind: str
    mission: str | None
    expires: datetime
    summary: Item


class Confirmation(ApiModel):
    """Run the prepared operation `prepared`."""

    prepared: str


def domain_operation(router: APIRouter, kind: str, *, summary: Any, run: Callable[[Any, Any, Any], Any],
                     result: Any, started: Any) -> Callable:
    """Register the decorated function, which prepares an action (a domain
    `prepare_*`) and returns its plan, as `POST /operations/{kind}/prepare`:
    what the plan would do, `summary.of(plan)` (a model with `mission`),
    kept with the plan until confirmed; and `POST /operations/{kind}`
    (`Confirmation`) running it as an operation: `run(plan, report,
    cancellation)`, its result kept as `result.of(...)`; answered with the
    operation as it starts, as `started` (the operation's response model)."""
    from naavik.bridge.api.errors import domain_error, error_body

    def failure(error: BaseException) -> dict:
        _, code, message, problems = domain_error(error)
        return error_body(code, message, problems)

    def register(function: Callable) -> Callable:
        signature = inspect.signature(function, eval_str=True)

        def prepare(*args, _operations, **kwargs):
            plan = function(*args, **kwargs)
            shown = summary.of(plan)
            kept = _operations.prepare(
                kind, mission=shown.mission, summary=shown.model_dump(mode="json"),
                run=lambda report, cancellation: run(plan, report, cancellation),
                outcome=lambda value: result.of(value).model_dump(mode="json"), failure=failure)
            reading = next((value for value in kwargs.values() if isinstance(value, Reading)), None)
            return Prepared[summary](prepared=kept.prepared, kind=kind, mission=kept.mission,
                                     expires=kept.expires, summary=shown,
                                     warnings=reading.warnings if reading else [])

        prepare.__name__, prepare.__doc__ = f"prepare_{kind}", function.__doc__
        prepare.__signature__ = signature.replace(parameters=[
            *signature.parameters.values(),
            inspect.Parameter("_operations", inspect.Parameter.KEYWORD_ONLY,
                              default=Depends(bridge_operations))])
        router.post(f"/operations/{kind}/prepare", response_model=Prepared[summary])(prepare)

        def confirm(confirmation: Confirmation, operations=Depends(bridge_operations)):
            return TypeAdapter(started).validate_python(
                operations.start(confirmation.prepared, kind).as_json())

        confirm.__name__ = f"run_{kind}"
        confirm.__doc__ = (f"Run a prepared {kind} as an operation; follow it at "
                           "`/operations/{operation}/events`.")
        router.post(f"/operations/{kind}", response_model=started, status_code=202)(confirm)
        return function

    return register


def _described(function: Callable) -> dict:
    """OpenAPI's description of a stream route: text/event-stream."""
    return {"responses": {200: {"content": {"text/event-stream": {}},
                                "description": "server-sent events: `events` messages "
                                "(`{events, reset}`); not following, `end` once caught up"}}}
