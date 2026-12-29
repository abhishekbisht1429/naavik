"""Sessions with path placeholders (`${path:NAME}`) through the API."""

import pytest

pytest.importorskip("fastapi")

from tests.bridge.conftest import PORT  # noqa: E402

SESSION = ("session_config: {rng_seed: 0, sessions_dir: runs, max_iterations: 2, device: cpu, "
           "components_package: naavik.components.builtin.datasets}\n"
           "flowers102: {root: '${path:datasets}/flowers', split: train, transform: eval}\n")


@pytest.fixture
def api(api):
    api.headers["Origin"] = f"http://127.0.0.1:{PORT}"
    return api


@pytest.fixture
def repository(bridge_repository):
    (bridge_repository / "configs").mkdir(exist_ok=True)
    (bridge_repository / "configs" / "a.yaml").write_text(SESSION)
    return bridge_repository


def test_a_session_with_a_placeholder_opens_is_listed_and_has_a_graph(api, repository):
    opened = api.get("/api/v1/configs/configs/a.yaml")
    assert opened.status_code == 200, opened.text
    assert "${path:datasets}/flowers" in opened.text
    files = {item["path"]: item for item in api.get("/api/v1/config-graph").json()["files"]}
    assert files["configs/a.yaml"]["kind"] == "session"
    graph = api.get("/api/v1/sessions/configs/a.yaml/execution-graph")
    assert graph.status_code == 200, graph.text
    assert api.get("/api/v1/session-addresses/configs/a.yaml").status_code == 200


@pytest.mark.parametrize("value, problems", [("${path:other}/x", 0), ("${oc.env:HOME}", 1)])
def test_an_edit_may_bring_in_a_placeholder_and_no_other_interpolation(api, repository, value, problems):
    started = api.get("/api/v1/configs/configs/a.yaml").json()
    body = {"base_file": "configs/a.yaml", "sources": [
        {"path": source["path"], "sha256": source["sha256"]} for source in started["sources"]],
        "overrides": [{"component": "flowers102", "path": "root", "value": {"text": value, "tag": "str"}}]}
    resolved = api.post("/api/v1/configs/resolve", json=body)
    assert resolved.status_code == 200, resolved.text
    assert len(resolved.json()["problems"]) == problems, resolved.text
