"""The control room's UI as the bridge serves it: its files, its page at
every address of the UI (each with a nonce of its own in its policy), and
a page saying how to build it when it is not built."""

import re

import pytest

pytest.importorskip("fastapi")

from fastapi.testclient import TestClient  # noqa: E402

from naavik.bridge import web  # noqa: E402
from naavik.bridge.api import BridgeSettings, create_app  # noqa: E402
from tests.bridge.conftest import PORT  # noqa: E402

PAGE = """<!doctype html>
<html>
  <head>
    <title>naavik control room</title>
    <script type="module" src="/assets/index.js"></script>
  </head>
  <body><div id="root"></div></body>
</html>
"""


@pytest.fixture
def built(tmp_path):
    static = tmp_path / "static"
    (static / "assets").mkdir(parents=True)
    (static / "index.html").write_text(PAGE)
    (static / "assets" / "index.js").write_text("console.log('ui')\n")
    (static / "assets" / "index.css").write_text("body{}\n")
    (tmp_path / "secret.txt").write_text("not served")
    return static


def client_for(bridge_repository, static, token="t0ken"):
    app = create_app(BridgeSettings(repository=bridge_repository), token=token, port=PORT)
    web.mount(app, static)
    return TestClient(app, base_url=f"http://127.0.0.1:{PORT}")


def nonce_of(response) -> str:
    (nonce,) = re.findall(r'<meta name="csp-nonce" content="([^"]+)" />', response.text)
    return nonce


@pytest.mark.parametrize("address", ["/", "/missions", "/missions/m-1/experiments/probes/frozen/001",
                                     "/runs/r1/diff/r2?all_keys=1"])
def test_every_address_of_the_ui_is_its_page_without_a_token(bridge_repository, built, address):
    response = client_for(bridge_repository, built).get(address)
    assert response.status_code == 200 and response.headers["content-type"].startswith("text/html")
    assert '<script type="module" src="/assets/index.js">' in response.text


def test_each_page_has_a_nonce_of_its_own_in_its_one_policy(bridge_repository, built):
    client = client_for(bridge_repository, built)
    first, second = client.get("/missions"), client.get("/missions")
    assert nonce_of(first) != nonce_of(second)
    for response in (first, second):
        policies = response.headers.get_list("content-security-policy")
        assert policies == [web.page_policy(nonce_of(response))]
        assert "default-src 'self'" in policies[0] and "frame-ancestors 'none'" in policies[0]
        assert response.headers["x-content-type-options"] == "nosniff"


def test_the_ui_files_are_served_and_nothing_beside_them(bridge_repository, built):
    client = client_for(bridge_repository, built)
    script = client.get("/assets/index.js")
    assert script.status_code == 200 and "javascript" in script.headers["content-type"]
    assert script.headers.get_list("content-security-policy") == ["default-src 'self'; frame-ancestors 'none'"]
    assert client.get("/assets/index.css").headers["content-type"].startswith("text/css")
    assert client.get("/assets/missing.js").status_code == 404
    for escape in ("/assets/../../secret.txt", "/assets/%2e%2e/%2e%2e/secret.txt"):
        assert "not served" not in client.get(escape).text


def test_the_api_beside_the_ui_still_needs_its_token(bridge_repository, built):
    client = client_for(bridge_repository, built, token="t0ken")
    assert client.get("/api/v1/meta").status_code == 401
    unknown = client.get("/api/v1/no-such-route", headers={"Authorization": "Bearer t0ken"})
    assert unknown.status_code == 404 and unknown.json()["code"] == "not_found"
    assert client.get("/api/v1/meta", headers={"Authorization": "Bearer t0ken"}).status_code == 200


def test_the_page_is_served_only_at_the_bridges_own_address(bridge_repository, built):
    client = client_for(bridge_repository, built)
    assert client.get("/missions", headers={"Host": "evil.example:8790"}).status_code == 403


def test_not_built_every_address_says_how_to_build_it(bridge_repository, tmp_path):
    missing = tmp_path / "not-built"
    assert not web.built(missing)
    client = client_for(bridge_repository, missing)
    for address in ("/", "/missions/m-1"):
        response = client.get(address)
        assert response.status_code == 200 and "is not built" in response.text
        assert "npm ci &amp;&amp; npm run build" in response.text
        assert response.headers["content-security-policy"] == web.page_policy(nonce_of(response))
    assert client.get("/api/v1/meta", headers={"Authorization": "Bearer t0ken"}).status_code == 200


def test_a_page_without_a_head_is_refused(bridge_repository, tmp_path):
    static = tmp_path / "static"
    static.mkdir()
    (static / "index.html").write_text("<html><body>no head</body></html>")
    with pytest.raises(ValueError, match="no <head>"):
        client_for(bridge_repository, static)
