"""The bridge's API, usable alone: `create_app` builds it, and
`openapi_document` gives its contract without a running server."""

from naavik.bridge.api.app import API_VERSION, BridgeSettings, create_app


def openapi_document() -> dict:
    """The API's OpenAPI description, as a client is generated from it
    (`bridge-ui/openapi.json`; `python -m naavik.bridge.api openapi`). Its
    version is the API's (`API_VERSION`), not naavik's, so it changes only
    when the API does."""
    from pathlib import Path

    document = create_app(BridgeSettings(repository=Path(".")), token="unused", port=0).openapi()
    return {**document, "info": {**document["info"], "version": str(API_VERSION)}}


__all__ = ["API_VERSION", "BridgeSettings", "create_app", "openapi_document"]
