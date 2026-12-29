"""Who may call the bridge (security rules 1-4 of the control-room plan).

One ASGI middleware in front of the whole app, streams included:
- `Host` must be `127.0.0.1:PORT` or `localhost:PORT` (DNS rebinding);
- a state-changing call (POST, PUT, PATCH, DELETE) must carry `Origin`, and
  it must be the bridge itself (CSRF); CORS is never enabled;
- every `/api/` request needs `Authorization: Bearer <token>`, the token
  made when the bridge started, compared in constant time; nothing else
  carries it (no query string, no cookie);
- every response gets the page-safety headers; a crash before the
  response started is answered in the one error shape (its traceback goes
  to the log, never to the client).
Plain ASGI rather than Starlette's BaseHTTPMiddleware, so a streamed
response is never buffered.
"""

from __future__ import annotations

import hmac
import json
import logging
import secrets

#: Added to every response that does not set its own.
SECURITY_HEADERS = (
    (b"content-security-policy", b"default-src 'self'; frame-ancestors 'none'"),
    (b"x-content-type-options", b"nosniff"),
    (b"referrer-policy", b"no-referrer"),
    (b"cache-control", b"no-store"),
)
_STATE_CHANGING = {"POST", "PUT", "PATCH", "DELETE"}
#: The prefix of everything that needs the token.
API_PREFIX = "/api/"


def new_token() -> str:
    """A token for one start of the bridge."""
    return secrets.token_urlsafe(32)


class Guard:
    """The ASGI middleware enforcing the rules above for `port` and `token`."""

    def __init__(self, app, *, token: str, port: int) -> None:
        if not token:
            raise ValueError("the bridge needs a token; it never runs without one")
        self.app = app
        self._token = token.encode()
        self._hosts = {f"127.0.0.1:{port}".encode(), f"localhost:{port}".encode()}
        self._origins = {b"http://" + host for host in self._hosts}

    async def __call__(self, scope, receive, send) -> None:
        if scope["type"] not in ("http", "websocket"):
            await self.app(scope, receive, send)
            return
        headers = dict(scope.get("headers") or [])
        refusal = self._refusal(scope, headers)

        async def send_with_headers(message) -> None:
            if message["type"] == "http.response.start":
                # A response that sets one of these itself (the UI's page sets
                # its own Content-Security-Policy, with its styles' nonce) keeps
                # its own: a second policy would be enforced as well.
                headers = message.get("headers", [])
                own = {name.lower() for name, _ in headers}
                message = {**message, "headers": [*headers, *(header for header in SECURITY_HEADERS
                                                              if header[0] not in own)]}
            await send(message)

        if refusal is not None:
            status, code, text = refusal
            await _respond(send_with_headers, status, code, text)
            return
        started = False

        async def send_tracked(message) -> None:
            nonlocal started
            started = started or message["type"] == "http.response.start"
            await send_with_headers(message)

        try:
            await self.app(scope, receive, send_tracked)
        except Exception as error:
            logging.getLogger("naavik.bridge").exception("%s %s failed", scope.get("method"),
                                                         scope["path"])
            if started or scope["type"] != "http":
                raise
            await _respond(send_with_headers, 500, "internal_error",
                           f"the bridge failed: {type(error).__name__}: {error}")

    def _refusal(self, scope, headers: dict) -> tuple[int, str, str] | None:
        if headers.get(b"host") not in self._hosts:
            return 403, "wrong_host", "the bridge answers only at 127.0.0.1 or localhost on its port"
        if scope.get("method") in _STATE_CHANGING:
            if headers.get(b"origin") not in self._origins:
                return 403, "wrong_origin", "a change must come from the bridge's own page"
        if scope["path"].startswith(API_PREFIX):
            given = headers.get(b"authorization", b"")
            scheme, _, token = given.partition(b" ")
            if scheme.lower() != b"bearer" or not hmac.compare_digest(token, self._token):
                return 401, "unauthorized", "missing or wrong token (Authorization: Bearer <token>)"
        return None


async def _respond(send, status: int, code: str, message: str) -> None:
    body = json.dumps({"code": code, "message": message, "problems": []}).encode()
    await send({"type": "http.response.start", "status": status,
                "headers": [(b"content-type", b"application/json"),
                            (b"content-length", str(len(body)).encode())]})
    await send({"type": "http.response.body", "body": body})
