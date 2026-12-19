"""What the bridge is: its naavik version and API version."""

from __future__ import annotations

from fastapi import APIRouter, Request

from naavik.bridge.api.model import ApiModel

router = APIRouter(tags=["meta"])


class Meta(ApiModel):
    """The bridge a client talks to."""

    naavik_version: str
    api_version: int
    repository: str


@router.get("/meta", response_model=Meta)
def read_meta(request: Request) -> Meta:
    from naavik.bridge.api.app import API_VERSION

    return Meta(naavik_version=request.app.version, api_version=API_VERSION,
                repository=str(request.app.state.settings.repository))
