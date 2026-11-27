"""The catalog API over the repository's code (read by `read_catalog`)."""

import textwrap

import pytest

pytest.importorskip("fastapi")

PACKAGE = "bridge_probe_components"
COMPONENT = '''
from naavik.components import LifecycleHook, hook


@hook("bridge_probe_one")
class Probe(LifecycleHook):
    """A probe of the bridge's catalog."""
'''


def test_the_components_are_listed_and_one_is_described(api):
    names = {entry["name"] for entry in api.get("/api/v1/catalog/components").json()}
    assert {"checkpointer", "metrics_recorder"} <= names
    entry = api.get("/api/v1/catalog/components/metrics_recorder").json()
    assert entry["kind"] == "hook" and "call_every" in entry["config_schema"]["properties"]
    analysis = api.get("/api/v1/catalog/components", params={"session_type": "analysis"}).json()
    assert "trained_model" in {entry["name"] for entry in analysis}


def test_a_dependency_is_described_with_its_kind(api):
    entries = api.get("/api/v1/catalog/components").json()
    dependency = next(item for entry in entries for item in entry["dependencies"])
    assert set(dependency) == {"name", "kind", "local", "description"}


def test_roles_and_event_types_are_listed(api):
    assert "dataset" in {role["name"] for role in api.get("/api/v1/catalog/roles").json()}
    events = api.get("/api/v1/catalog/events").json()
    assert "checkpoint.saved" in {event["name"] for event in events}
    assert all("data_schema" in event for event in events)


def test_a_projects_components_come_from_its_package(api, bridge_repository):
    (bridge_repository / PACKAGE).mkdir()
    (bridge_repository / PACKAGE / "__init__.py").write_text(textwrap.dedent(COMPONENT))
    params = {"components_package": PACKAGE}
    entry = api.get("/api/v1/catalog/components/bridge_probe_one", params=params).json()
    assert entry["summary"] == "A probe of the bridge's catalog."


@pytest.mark.parametrize("path, params, status, code", [
    ("/api/v1/catalog/components/no_such_component", {}, 404, "not_found"),
    ("/api/v1/catalog/components", {"session_type": "nonsense"}, 422, "invalid_request"),
    ("/api/v1/catalog/events", {"components_package": "no_such_package_here"}, 422,
     "catalog_failed"),
])
def test_what_the_catalog_cannot_answer_is_said(api, path, params, status, code):
    response = api.get(path, params=params)
    assert response.status_code == status and response.json()["code"] == code


def test_each_component_says_its_group(api):
    entry = api.get("/api/v1/catalog/components/metrics_recorder").json()
    assert entry["group"] == "hooks"
    groups = {item["group"] for item in api.get("/api/v1/catalog/components").json()}
    assert groups <= {"resources", "hooks", "steps"} and "resources" in groups
