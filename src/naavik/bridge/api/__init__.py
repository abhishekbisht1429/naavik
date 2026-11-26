"""The bridge's API, usable alone: `create_app` builds it."""

from naavik.bridge.api.app import BridgeSettings, create_app

__all__ = ["BridgeSettings", "create_app"]
