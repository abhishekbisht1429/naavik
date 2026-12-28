"""The one error shape every API error has: `{code, message, problems}`
(laid out like RFC 9457 problem details, `problems` its extension), each
problem `{kind, message, location}` as `naavik.launcher.errors.Problem`
writes it."""

from __future__ import annotations

from collections.abc import Sequence

from fastapi import FastAPI, Request
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse

from starlette.exceptions import HTTPException as StarletteHTTPException

from naavik.bridge.api.model import ApiModel
from naavik.components.isolated_project import CatalogError, CatalogTimeout, ProjectCodeError, ProjectCodeTimeout
from naavik.launcher.errors import (
    Ambiguous,
    HpcError,
    Item,
    Location,
    NotFound,
    PlanChanged,
    PlanError,
    Problem,
    ProblemKind,
    RegistryOff,
    SessionFileTooLarge,
)


class ApiError(Exception):
    """An error a route raises: HTTP `status`, a stable `code` (a client
    branches on it, never on the message), and the problems behind it."""

    def __init__(self, status: int, code: str, message: str, problems: Sequence[Problem] = ()) -> None:
        super().__init__(message)
        self.status, self.code, self.message, self.problems = status, code, message, tuple(problems)


class ErrorLocation(ApiModel):
    """Where a problem is (`naavik.launcher.errors.Location`): a file, and
    the path of keys and list indices in it."""

    file: str | None
    path: list[str | int]


class ErrorProblem(ApiModel):
    """One problem (`naavik.launcher.errors.Problem`)."""

    message: str
    kind: str
    location: ErrorLocation | None


class ErrorBody(ApiModel):
    """Every error the API answers (`error_body`), as its contract says."""

    code: str
    message: str
    problems: list[ErrorProblem]


#: Every route's error response, in the contract.
ERROR_RESPONSES = {"default": {"model": ErrorBody, "description": "an error, in the one shape"}}


def error_body(code: str, message: str, problems: Sequence[Problem] = ()) -> dict:
    return {"code": code, "message": message, "problems": [problem.as_json() for problem in problems]}


def error_response(status: int, code: str, message: str, problems: Sequence[Problem] = ()) -> JSONResponse:
    return JSONResponse(error_body(code, message, problems), status_code=status)


def domain_error(error: BaseException) -> tuple[int, str, str, tuple[Problem, ...]]:
    """A domain error as the API answers it: (HTTP status, code, message,
    problems), by its type (the most specific first), never by its message.
    An operation's failure is recorded in the same shape."""
    from naavik.bridge.operations import OperationEnded, PreparedGone
    from naavik.config_files import ConfigFileError
    from naavik.launcher.actions.cancellation import OperationCancelled
    from naavik.launcher.compile.workstation_data import WorkstationDownloadsRequired
    from naavik.config_files.edits import UnreadableEdit
    from naavik.launcher.ports.ssh import TransportError
    from naavik.launcher.services.mission_lock import MissionLocked
    from naavik.presentation import CombineNotChosen, NotFetched as LaunchesNotFetched, PresentationError
    from naavik.reporting.sessions import ReportError
    from naavik.reporting.sources import NotFetched
    from naavik.runs.__main__ import RunsError

    from naavik.config_files.versions import HistoryUnavailable, NothingToUndoOrRedo

    # A domain refusal's headline, its reasons apart (`HpcError.problems`).
    message = error.headline if isinstance(error, HpcError) else str(error)
    if isinstance(error, UnreadableEdit):
        return 422, "invalid_request", message, error.problems or (Problem(message, ProblemKind.INVALID_VALUE),)
    if isinstance(error, NotFetched):
        # Each mission to fetch first, located at its place in the request's `mission`s.
        return 409, "not_fetched", message, tuple(
            Problem(copy.message, ProblemKind.MISSING_REFERENCE, Location(path=("mission", Item(copy.index))))
            for copy in error.missing)
    if isinstance(error, LaunchesNotFetched):
        return 409, "not_fetched", message, tuple(
            Problem(launch.message, ProblemKind.MISSING_REFERENCE, Location(path=("mission", Item(launch.index))))
            for launch in error.missing)
    if isinstance(error, PlanError):
        if any(problem.kind is ProblemKind.CONFLICT for problem in error.located):
            return 409, "conflict", message, tuple(error.located)
        return 422, "invalid", message, tuple(error.located)
    by_type = [
        (HistoryUnavailable, 503, "history_unavailable"),
        (NothingToUndoOrRedo, 409, "nothing_to_undo"),
        (PreparedGone, 410, "prepared_gone"),
        (RegistryOff, 404, "registry_off"),
        (NotFound, 404, "not_found"),
        (SessionFileTooLarge, 413, "too_large"),
        (Ambiguous, 409, "ambiguous"),
        (PlanChanged, 409, "plan_changed"),
        (WorkstationDownloadsRequired, 409, "dataset_fetch_required"),
        (MissionLocked, 409, "mission_locked"),
        (OperationEnded, 409, "operation_ended"),
        (OperationCancelled, 409, "cancelled"),
        (TransportError, 502, "host_unreachable"),
        (HpcError, 400, "failed"),
        (RunsError, 400, "failed"),
        (ConfigFileError, 422, "invalid_config"),
        (ReportError, 422, "invalid"),
        (CombineNotChosen, 422, "combine_not_chosen"),
        (PresentationError, 422, "invalid"),
    ]
    located = tuple(error.located) if isinstance(error, HpcError) else ()
    for kind, status, code in by_type:
        if isinstance(error, kind):
            return status, code, message, located or (Problem(message),)
    # Not a domain error: a fault of the bridge, said as what it is.
    message = f"{type(error).__name__}: {error}"
    return 500, "internal", message, (Problem(message),)


#: HTTP statuses Starlette raises itself, by the code a client sees.
_HTTP_CODES = {404: "not_found", 405: "method_not_allowed"}


def install(app: FastAPI) -> None:
    """Make every error the app returns take the one shape."""

    @app.exception_handler(ApiError)
    async def _api_error(request: Request, error: ApiError) -> JSONResponse:
        return error_response(error.status, error.code, error.message, error.problems)

    @app.exception_handler(RequestValidationError)
    async def _invalid(request: Request, error: RequestValidationError) -> JSONResponse:
        problems = [
            Problem(item["msg"], ProblemKind.INVALID_VALUE, Location(path=tuple(
                Item(part) if isinstance(part, int) else str(part) for part in item["loc"])))
            for item in error.errors()
        ]
        return error_response(422, "invalid_request", "the request is not valid", problems)

    @app.exception_handler(HpcError)
    async def _failed(request: Request, error: HpcError) -> JSONResponse:
        return error_response(*domain_error(error))

    from naavik.config_files import ConfigFileError
    from naavik.config_files.edits import UnreadableEdit
    from naavik.presentation import PresentationError
    from naavik.reporting.sessions import ReportError
    from naavik.runs.__main__ import RunsError

    # Domain errors that are not HpcErrors, answered the same way.
    async def _domain_failed(request: Request, error: Exception) -> JSONResponse:
        return error_response(*domain_error(error))

    for kind in (RunsError, ConfigFileError, UnreadableEdit, ReportError, PresentationError):
        app.add_exception_handler(kind, _domain_failed)

    @app.exception_handler(CatalogError)
    async def _no_catalog(request: Request, error: CatalogError) -> JSONResponse:
        if isinstance(error, CatalogTimeout):
            return error_response(504, "catalog_timeout", str(error), [Problem(str(error))])
        return error_response(422, "catalog_failed", str(error), [Problem(str(error))])

    @app.exception_handler(ProjectCodeError)
    async def _no_project_code(request: Request, error: ProjectCodeError) -> JSONResponse:
        """The repository's code could not answer (`isolated_project`)."""
        if isinstance(error, ProjectCodeTimeout):
            return error_response(504, "project_code_timeout", str(error), [Problem(str(error))])
        return error_response(422, "project_code_failed", str(error), [Problem(str(error))])

    @app.exception_handler(StarletteHTTPException)
    async def _http(request: Request, error: StarletteHTTPException) -> JSONResponse:
        code = _HTTP_CODES.get(error.status_code, f"http_{error.status_code}")
        return error_response(error.status_code, code, str(error.detail))
