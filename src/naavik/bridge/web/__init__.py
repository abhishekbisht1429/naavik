"""The control room's UI, as `naavik bridge` serves it beside its API.

`bridge-ui/` builds into `STATIC` (`npm run build`, or `NAAVIK_BUILD_UI=1
pip install .`). Its files are served at `/assets/...`; every other address
outside `/api/` is the page itself (`index.html`), so an address in the UI
(`/missions/...`) can be opened or reloaded. Not built, every such address
is a page saying how to build it (the API is served either way). Each page carries a nonce of
its own, in its Content-Security-Policy and in `<meta name="csp-nonce">`,
from which the UI's style elements take theirs: no other style element and
no script but the bundle's runs.
"""

from __future__ import annotations

import html
import secrets
from pathlib import Path

from fastapi import FastAPI, Request
from fastapi.responses import HTMLResponse
from fastapi.staticfiles import StaticFiles

from naavik.bridge.api.auth import API_PREFIX
from naavik.bridge.api.errors import error_response

#: Where the built UI is.
STATIC = Path(__file__).parent / "static"

#: How to build it, for a bridge that finds it missing.
BUILD_COMMAND = "cd bridge-ui && npm ci && npm run build (or: NAAVIK_BUILD_UI=1 pip install .)"


def built(static: Path = STATIC) -> bool:
    """Whether the UI is built at `static`."""
    return (static / "index.html").is_file()


def page_policy(nonce: str) -> str:
    """The page's Content-Security-Policy: everything from the bridge only,
    and of style elements only those with the page's `nonce`."""
    return (f"default-src 'self'; style-src 'self' 'nonce-{nonce}'; "
            "frame-ancestors 'none'; base-uri 'none'; form-action 'none'")


#: The page in place of the UI when it is not built.
NOT_BUILT_PAGE = """<!doctype html>
<html lang="en">
  <head>
    <meta charset="UTF-8" />
    <title>naavik control room: not built</title>
  </head>
  <body>
    <h1>The control room's UI is not built</h1>
    <p>Build it, then reload this page:</p>
    <pre>{command}</pre>
    <p>The bridge's API is served meanwhile, at <code>/api/v1/</code>.</p>
  </body>
</html>
"""


def mount(app: FastAPI, static: Path = STATIC) -> None:
    """Serve the UI built at `static` from `app`, beside its API (or, not
    built, a page saying how to build it)."""
    if built(static):
        page = (static / "index.html").read_text(encoding="utf-8")
        if "<head>" not in page:
            raise ValueError(f"{static / 'index.html'} has no <head> to put the page's nonce in")
        if (static / "assets").is_dir():
            app.mount("/assets", StaticFiles(directory=static / "assets"), name="assets")
    else:
        page = NOT_BUILT_PAGE.format(command=html.escape(BUILD_COMMAND))

    @app.get("/{address:path}", include_in_schema=False)
    def the_page(address: str, request: Request):
        if request.url.path.startswith(API_PREFIX):         # an API address no route has
            return error_response(404, "not_found", f"no {request.url.path} in the API")
        nonce = secrets.token_urlsafe(16)
        with_nonce = page.replace("<head>", f'<head>\n    <meta name="csp-nonce" content="{nonce}" />', 1)
        return HTMLResponse(with_nonce, headers={"content-security-policy": page_policy(nonce)})


__all__ = ["BUILD_COMMAND", "NOT_BUILT_PAGE", "STATIC", "built", "mount", "page_policy"]
