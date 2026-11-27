"""The one error shape every API error has: `{code, message, problems}`
(laid out like RFC 9457 problem details, `problems` its extension), each
problem `{kind, message, location}` as `naavik.launcher.errors.Problem`
writes it."""

from __future__ import annotations

from collections.abc import Sequence

from fastapi import FastAPI, Request
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse
from pydantic import BaseModel
from starlette.exceptions import HTTPException as StarletteHTTPException

from naavik.components.isolated_catalog import CatalogError, CatalogTimeout
from naavik.launcher.errors import (
    Ambiguous,
    HpcError,
    Item,
    Location,
    NotFound,
    PlanError,
    Problem,
    ProblemKind,
)


class ApiError(Exception):
    """An error a route raises: HTTP `status`, a stable `code` (a client
    branches on it, never on the message), and the problems behind it."""

    def __init__(self, status: int, code: str, message: str, problems: Sequence[Problem] = ()) -> None:
        super().__init__(message)
        self.status, self.code, self.message, self.problems = status, code, message, tuple(problems)


class ErrorLocation(BaseModel):
    """Where a problem is (`naavik.launcher.errors.Location`): a file, and
    the path of keys and list indices in it."""

    file: str | None
    path: list[str | int]


class ErrorProblem(BaseModel):
    """One problem (`naavik.launcher.errors.Problem`)."""

    message: str
    kind: str
    location: ErrorLocation | None


class ErrorBody(BaseModel):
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

    # A domain error by its type (the most specific handler is used),
    # never by its message.
    @app.exception_handler(HpcError)
    async def _failed(request: Request, error: HpcError) -> JSONResponse:
        from naavik.launcher.ports.ssh import TransportError

        if isinstance(error, NotFound):
            return error_response(404, "not_found", str(error), [Problem(str(error))])
        if isinstance(error, Ambiguous):
            return error_response(409, "ambiguous", str(error), [Problem(str(error))])
        if isinstance(error, TransportError):
            return error_response(502, "host_unreachable", str(error), [Problem(str(error))])
        if isinstance(error, PlanError):
            return error_response(422, "invalid", str(error), error.located)
        return error_response(400, "failed", str(error), [Problem(str(error))])

    @app.exception_handler(CatalogError)
    async def _no_catalog(request: Request, error: CatalogError) -> JSONResponse:
        if isinstance(error, CatalogTimeout):
            return error_response(504, "catalog_timeout", str(error), [Problem(str(error))])
        return error_response(422, "catalog_failed", str(error), [Problem(str(error))])

    @app.exception_handler(StarletteHTTPException)
    async def _http(request: Request, error: StarletteHTTPException) -> JSONResponse:
        code = _HTTP_CODES.get(error.status_code, f"http_{error.status_code}")
        return error_response(error.status_code, code, str(error.detail))
