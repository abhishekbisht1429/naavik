"""The API app: versioned routers behind the guard (token, Host, Origin,
headers), every error in the one shape."""

from __future__ import annotations

from dataclasses import dataclass
from importlib import metadata
from pathlib import Path

from fastapi import FastAPI

from naavik.bridge.api import errors
from naavik.bridge.api.auth import Guard
from naavik.bridge.api.v1 import (annotations, campaigns, catalog, comparisons, config_versions, configs, deletions,
                                   graphs, hosts, meta, mission_files, missions, operations, overview, presentation, runs, safe_settings,
                                   sessions, sides, tags)

#: The API's version: its routes are under `/api/v<API_VERSION>`.
API_VERSION = 1


@dataclass(frozen=True)
class BridgeSettings:
    """What one bridge serves: the repository it was started in."""

    repository: Path


def create_app(settings: BridgeSettings, *, token: str, port: int) -> FastAPI:
    """The API app for one start of the bridge on `port`."""
    try:
        version = metadata.version("naavik")
    except metadata.PackageNotFoundError:
        version = "unknown"
    app = FastAPI(title="naavik bridge", version=version, docs_url=None, redoc_url=None,
                  openapi_url=f"/api/v{API_VERSION}/openapi.json")
    app.state.settings = settings
    errors.install(app)
    for router in (meta.router, overview.router, missions.router, runs.router, comparisons.router, hosts.router, safe_settings.router, catalog.router,
                   configs.router, sessions.router, mission_files.router, operations.router,
                   annotations.router, campaigns.router, config_versions.router, deletions.router, graphs.router,
                   presentation.router, tags.router, sides.router):
        app.include_router(router, prefix=f"/api/v{API_VERSION}", responses=errors.ERROR_RESPONSES)
    app.add_middleware(Guard, token=token, port=port)
    return app
