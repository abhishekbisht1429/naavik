"""A client of the bridge's API for the repository `tmp_path/repo`."""

import subprocess

import pytest

pytest.importorskip("fastapi")

from fastapi.testclient import TestClient  # noqa: E402

from naavik.bridge.api import BridgeSettings, create_app  # noqa: E402
from naavik.bridge.api.auth import new_token  # noqa: E402

PORT = 8790


@pytest.fixture
def bridge_repository(tmp_path):
    folder = tmp_path / "bridge-repo"
    folder.mkdir()
    subprocess.run(["git", "init", "-q", str(folder)], check=True)
    return folder


@pytest.fixture
def api(bridge_repository):
    """A client that sends the token with every request."""
    token = new_token()
    app = create_app(BridgeSettings(repository=bridge_repository), token=token, port=PORT)
    client = TestClient(app, base_url=f"http://127.0.0.1:{PORT}")
    client.headers["Authorization"] = f"Bearer {token}"
    return client
