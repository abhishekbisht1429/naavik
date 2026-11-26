"""The bridge's API app: who may call it, the one error shape, and the
paths it may touch (security rules 1-4 and 7)."""

import os
import re

import pytest

pytest.importorskip("fastapi")

from fastapi.testclient import TestClient  # noqa: E402

from naavik.bridge.api import BridgeSettings, create_app  # noqa: E402
from naavik.bridge.api.auth import API_PREFIX, SECURITY_HEADERS, new_token  # noqa: E402
from naavik.bridge.api.errors import ApiError  # noqa: E402
from naavik.bridge.api.paths import confined  # noqa: E402
from naavik.components.isolated_catalog import CatalogError, CatalogTimeout  # noqa: E402
from naavik.launcher.errors import (  # noqa: E402
    Ambiguous,
    HpcError,
    Location,
    NotFound,
    PlanError,
    Problem,
    ProblemKind,
)
from naavik.launcher.ports.ssh import TransportError  # noqa: E402

PORT = 8790
BASE = f"http://127.0.0.1:{PORT}"
ORIGIN = {"Origin": BASE}


@pytest.fixture
def token():
    return new_token()


@pytest.fixture
def app(tmp_path, token):
    return create_app(BridgeSettings(repository=tmp_path), token=token, port=PORT)


@pytest.fixture
def client(app):
    return TestClient(app, base_url=BASE)


def authorized(token):
    return {"Authorization": f"Bearer {token}"}


def test_meta_answers_with_the_token(client, token, tmp_path):
    response = client.get("/api/v1/meta", headers=authorized(token))
    assert response.status_code == 200
    assert response.json()["api_version"] == 1 and response.json()["repository"] == str(tmp_path)


def test_every_route_refuses_a_request_without_the_right_token(app, client, token):
    routes = [(path, method.upper()) for path, operations in app.openapi()["paths"].items()
              for method in operations]
    assert routes, "the app has no routes to check"
    for path, method in routes:
        assert path.startswith(API_PREFIX), f"{path} is outside {API_PREFIX}, which the token guards"
        path = re.sub(r"\{[^}]+\}", "x", path)
        for headers in ({}, {"Authorization": "Bearer wrong"}, {"Authorization": token},
                        {"Authorization": f"Basic {token}"}):
            response = client.request(method, path, headers={**ORIGIN, **headers})
            assert response.status_code == 401, (method, path, headers)
            assert response.json()["code"] == "unauthorized"
    openapi = client.get("/api/v1/openapi.json")
    assert openapi.status_code == 401


def test_the_token_is_never_taken_from_the_query_or_a_cookie(client, token):
    assert client.get(f"/api/v1/meta?token={token}").status_code == 401
    client.cookies.set("token", token)
    assert client.get("/api/v1/meta").status_code == 401


@pytest.mark.parametrize("host", ["evil.example:8790", "127.0.0.1:9999", "localhost", "0.0.0.0:8790"])
def test_a_request_for_another_host_is_refused(client, token, host):
    response = client.get("/api/v1/meta", headers={**authorized(token), "Host": host})
    assert response.status_code == 403 and response.json()["code"] == "wrong_host"


def test_localhost_is_the_bridge_too(client, token):
    response = client.get("/api/v1/meta", headers={**authorized(token), "Host": f"localhost:{PORT}"})
    assert response.status_code == 200


@pytest.mark.parametrize("origin", [None, "http://evil.example", f"http://127.0.0.1:{PORT + 1}",
                                    f"https://127.0.0.1:{PORT}"])
def test_a_change_from_another_origin_is_refused(client, token, origin):
    headers = authorized(token) | ({"Origin": origin} if origin else {})
    for method in ("POST", "PUT", "PATCH", "DELETE"):
        response = client.request(method, "/api/v1/meta", headers=headers)
        assert response.status_code == 403 and response.json()["code"] == "wrong_origin"


def test_a_change_from_the_bridge_itself_passes_the_guard(client, token):
    response = client.post("/api/v1/meta", headers={**authorized(token), **ORIGIN})
    assert response.status_code == 405 and response.json()["code"] == "method_not_allowed"


def test_every_response_has_the_page_safety_headers(client, token):
    for response in (client.get("/api/v1/meta", headers=authorized(token)),
                     client.get("/api/v1/meta"), client.get("/nowhere", headers=authorized(token))):
        for name, value in SECURITY_HEADERS:
            assert response.headers[name.decode()] == value.decode()
    assert "access-control-allow-origin" not in response.headers


def test_errors_take_the_one_shape(app, client, token):
    @app.get("/api/v1/probe-failure")
    def failing() -> None:
        raise ApiError(409, "conflict", "it changed",
                       [Problem("a.yaml changed", ProblemKind.CONFLICT, Location(file="a.yaml"))])

    @app.get("/api/v1/probe-count")
    def counting(count: int) -> int:
        return count

    response = client.get("/api/v1/probe-failure", headers=authorized(token))
    assert response.status_code == 409
    body = response.json()
    assert body["code"] == "conflict" and body["message"] == "it changed"
    assert body["problems"][0]["kind"] == "conflict" and "a.yaml" in str(body["problems"][0])
    response = client.get("/api/v1/probe-count?count=many", headers=authorized(token))
    assert response.status_code == 422 and response.json()["code"] == "invalid_request"
    assert "count" in str(response.json()["problems"][0]["location"])
    response = client.get("/api/v1/nowhere", headers=authorized(token))
    assert response.status_code == 404 and response.json() == {
        "code": "not_found", "message": "Not Found", "problems": []}


def test_a_crash_is_answered_in_the_one_shape_with_the_headers(app, token, caplog):
    @app.get("/api/v1/probe-crash")
    def crashing() -> None:
        raise ValueError("probe broke")

    client = TestClient(app, base_url=BASE, raise_server_exceptions=False)
    response = client.get("/api/v1/probe-crash", headers=authorized(token))
    assert response.status_code == 500 and response.json() == {
        "code": "internal_error", "message": "the bridge failed: ValueError: probe broke",
        "problems": []}
    assert response.headers["x-content-type-options"] == "nosniff"
    assert "probe broke" in caplog.text and "Traceback" in caplog.text


def test_a_crash_after_the_response_started_is_not_hidden(app, token):
    from fastapi.responses import StreamingResponse

    @app.get("/api/v1/probe-stream")
    def streaming() -> StreamingResponse:
        def chunks():
            yield b"first"
            raise ValueError("mid-stream")

        return StreamingResponse(chunks())

    with pytest.raises(ValueError, match="mid-stream"):
        TestClient(app, base_url=BASE).get("/api/v1/probe-stream", headers=authorized(token))


def test_starting_and_stopping_the_app_passes_the_guard(app, token):
    with TestClient(app, base_url=BASE) as client:
        assert client.get("/api/v1/meta", headers=authorized(token)).status_code == 200


@pytest.mark.parametrize("error, status, code", [
    (NotFound("no such thing"), 404, "not_found"),
    (Ambiguous("2 runs"), 409, "ambiguous"),
    (TransportError("cluster", "connection refused"), 502, "host_unreachable"),
    (PlanError(["a.yaml: bad"]), 422, "invalid"),
    (HpcError("it failed"), 400, "failed"),
    (CatalogTimeout("took over 60 s"), 504, "catalog_timeout"),
    (CatalogError("cannot import"), 422, "catalog_failed"),
])
def test_a_domain_error_is_answered_by_its_type(app, client, token, error, status, code):
    @app.get("/api/v1/probe-domain-error")
    def failing() -> None:
        raise error

    response = client.get("/api/v1/probe-domain-error", headers=authorized(token))
    assert response.status_code == status and response.json()["code"] == code
    assert response.json()["problems"][0]["message"] == str(error)


def test_a_domain_route_serves_its_result_as_its_model_with_its_warnings(app, client, token):
    from dataclasses import dataclass

    from fastapi import APIRouter, Depends

    from naavik.bridge.api.v1.routing import Page, Reading, Reported, domain_route

    @dataclass
    class Thing:
        name: str
        size: int

        @property
        def doubled(self) -> int:
            return 2 * self.size

    class ThingModel(Reported):
        name: str
        doubled: int

    class Things(Page[ThingModel], Reported):
        pass

    router = APIRouter()

    @domain_route(router, "/api/v1/probe-thing", ThingModel)
    def thing(reading: Reading = Depends()):
        reading.arguments["report"].warning("the probe warns")
        reading.arguments["report"].info("and informs")
        return Thing("a", 3)

    @domain_route(router, "/api/v1/probe-things", Things)
    def things():
        return {"items": [Thing("a", 1), Thing("b", 2)], "next_cursor": None}

    app.include_router(router)
    assert client.get("/api/v1/probe-thing", headers=authorized(token)).json() == {
        "name": "a", "doubled": 6, "warnings": ["the probe warns"]}
    assert client.get("/api/v1/probe-things", headers=authorized(token)).json() == {
        "items": [{"name": "a", "doubled": 2, "warnings": []},
                  {"name": "b", "doubled": 4, "warnings": []}],
        "next_cursor": None, "warnings": []}


def test_the_app_never_runs_without_a_token(tmp_path):
    app = create_app(BridgeSettings(repository=tmp_path), token="", port=PORT)
    with pytest.raises(ValueError, match="needs a token"):
        TestClient(app, base_url=BASE).get("/api/v1/meta")


def test_openapi_describes_the_routes(client, token):
    spec = client.get("/api/v1/openapi.json", headers=authorized(token)).json()
    assert "/api/v1/meta" in spec["paths"]


def test_a_path_inside_a_root_is_resolved(tmp_path):
    (tmp_path / "configs").mkdir()
    (tmp_path / "configs" / "a.yaml").write_text("{}")
    assert confined("configs/a.yaml", [tmp_path]) == (tmp_path / "configs" / "a.yaml").resolve()
    assert confined(tmp_path / "configs" / ".." / "configs", [tmp_path / "other", tmp_path]) == \
        (tmp_path / "configs").resolve()
    assert confined(tmp_path, [tmp_path]) == tmp_path.resolve()


@pytest.mark.parametrize("escape", ["../outside.yaml", "/etc/passwd", "configs/../../outside.yaml",
                                    "link/secret.yaml"])
def test_a_path_outside_every_root_is_refused_symlinks_included(tmp_path, escape):
    root, outside = tmp_path / "repo", tmp_path / "secrets"
    (root / "configs").mkdir(parents=True)
    outside.mkdir()
    (outside / "secret.yaml").write_text("{}")
    os.symlink(outside, root / "link")
    with pytest.raises(ApiError) as caught:
        confined(escape, [root], what="config")
    assert caught.value.status == 403 and caught.value.code == "path_outside"
    assert "config" in caught.value.message


def test_no_root_means_no_path(tmp_path):
    with pytest.raises(ApiError, match="no path may be read"):
        confined(tmp_path, [])
