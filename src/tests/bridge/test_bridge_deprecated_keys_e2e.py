"""A session file that writes a deprecated key: what the bridge says of it, and
in a browser, where it is marked and removed."""

from __future__ import annotations

import json

import pytest
import torch

pytest.importorskip("fastapi")

from tests.bridge.test_bridge_e2e import pytestmark as in_a_browser  # noqa: E402
from tests.bridge.test_bridge_e2e import run_flows  # noqa: E402

COMPONENTS = '''
from dataclasses import dataclass
from typing import Annotated, NotRequired, TypedDict

import naavik.components.builtin  # noqa: F401
from naavik.components import Resource, configuration_schema, resource
from naavik.components.json_schema import Deprecated, Description


class Section(TypedDict):
    name: str
    every: NotRequired[Annotated[int, Deprecated("the section follows call_every")]]


@dataclass(frozen=True)
class RecorderConfig:
    call_every: Annotated[int, Description("Iterations between lines.")] = 10
    log_every: Annotated[int | None, Description("Iterations between lines."), Deprecated("use call_every")] = None
    prefix: Annotated[str, Deprecated("lines have no prefix any more")] = ""
    section: Section | None = None


@resource("recorder")
@configuration_schema(RecorderConfig)
class Recorder(Resource):
    def setup(self, session): pass
    def teardown(self, session): pass
'''


@pytest.fixture
def old_session(bridge_repository):
    (bridge_repository / "naavik-project.yaml").write_text("code: {}\n")
    (bridge_repository / "old_components.py").write_text(COMPONENTS)
    (bridge_repository / "old.yaml").write_text(
        "session_config: {rng_seed: 0, sessions_dir: runs, max_iterations: 2, device: cpu, "
        "components_package: old_components}\n"
        "recorder:\n  call_every: 2\n  log_every: 5\n  section:\n    name: lines\n    every: 3\n")
    return bridge_repository


@pytest.fixture
def importing_session(old_session):
    """A session importing a recorder that was saved with the key."""
    recorded = {"component_type": "Resource", "dependencies": {}}
    run = old_session / "runs" / "one"
    run.mkdir(parents=True)
    (run / "manifest.json").write_text(json.dumps({"format_version": 1, "components": {"recorder": recorded}}))
    torch.save({"components": {"recorder": {**recorded, "init_args": {"args": ({"log_every": 5},), "kwargs": {}}}}},
               run / "session.pt")
    (old_session / "importing.yaml").write_text(
        "session_config: {rng_seed: 0, sessions_dir: runs, max_iterations: 2, device: cpu, "
        "components_package: old_components}\nimport_components: {recorder: {checkpoint: runs/one}}\n")
    return old_session


def test_the_bridge_says_it_of_an_imported_component(importing_session, api):
    graph = api.get("/api/v1/sessions/importing.yaml/execution-graph").json()
    told = {node["name"]: node["config_deprecations"] for node in graph["nodes"] if node["config_deprecations"]}
    assert told == {"recorder#imported": ["log_every is deprecated: use call_every"]}


def test_the_bridge_says_which_written_keys_are_deprecated(old_session, api):
    places = {tuple(place["at"]): place["deprecated"]
              for place in api.get("/api/v1/session-addresses/old.yaml").json()["places"]}
    assert {at: text for at, text in places.items() if text} == {
        ("recorder", "log_every"): "use call_every",
        ("recorder", "section", "every"): "the section follows call_every"}
    graph = api.get("/api/v1/sessions/old.yaml/execution-graph").json()
    [recorder] = [node for node in graph["nodes"] if node["name"] == "recorder"]
    assert recorder["config_deprecations"] == [
        "log_every is deprecated: use call_every", "section.every is deprecated: the section follows call_every"]
    assert recorder["config_problem"] is None


@in_a_browser[0]
@in_a_browser[1]
def test_a_deprecated_key_is_marked_and_removed_in_a_browser(old_session, importing_session):
    run_flows(old_session, "deprecated-keys.spec.ts")
    saved = (old_session / "old.yaml").read_text()
    assert "call_every: 2" in saved and "log_every" not in saved and "every: 3" not in saved
