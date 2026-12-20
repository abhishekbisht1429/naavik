"""Checkpoint fields from the bridge: a field that holds a checkpoint is
marked in the schemas the editors draw from (`x-naavik-checkpoint`), so a
form shows a checkpoint picker there: an import's checkpoint (the import
entry's schema), a component's checkpoint parameter, and each place of a
session a mission file overrides."""

import pytest
import yaml

pytest.importorskip("fastapi")

from tests.bridge.test_bridge_launch import bridge  # noqa: F401,E402 (fixture)
from tests.hpc.test_end_to_end import environment, session  # noqa: F401,E402 (fixture)
from tests.launcher.test_host_end_to_end import here  # noqa: F401,E402 (fixture)
from naavik.components.json_schema import CHECKPOINT_KEYWORD  # noqa: E402

ANALYSIS = "configs/analysis/probe.yaml"
FINE_TUNE = "configs/model/fine_tune.yaml"


def write(root, path, session) -> None:
    (root / path).parent.mkdir(parents=True, exist_ok=True)
    (root / path).write_text(yaml.safe_dump({"sessions": [session]}))


def field_schemas(api, path) -> dict:
    body = api.get(f"/api/v1/session-addresses/{path}")
    assert body.status_code == 200, body.text
    return {tuple(place["at"]): place["field_schema"] for place in body.json()["places"]}


def test_an_import_entry_is_described_with_its_checkpoint_marked(bridge):
    api, _ = bridge
    body = api.get("/api/v1/session-imports")
    assert body.status_code == 200, body.text
    entry = body.json()["entry"]
    assert entry["properties"]["checkpoint"][CHECKPOINT_KEYWORD] is True
    assert {"instance_name", "overwritten_dependencies"} <= set(entry["properties"])
    assert not any(field.get(CHECKPOINT_KEYWORD) for name, field in entry["properties"].items()
                   if name != "checkpoint")


def test_the_checkpoint_of_an_import_is_a_checkpoint_field(bridge):
    api, root = bridge
    base = yaml.safe_load((root / "configs" / "model" / "base.yaml").read_text())["sessions"][0]
    write(root, FINE_TUNE, {**base, "import_components": {
        "pretrained": {"checkpoint": "/runs/pretrain/checkpoint_00000100.pt"}}})
    schemas = field_schemas(api, FINE_TUNE)
    assert schemas[("import_components", "pretrained", "checkpoint")][CHECKPOINT_KEYWORD] is True
    assert not (schemas[("session_config", "rng_seed")] or {}).get(CHECKPOINT_KEYWORD)


def test_a_component_parameter_marked_as_a_checkpoint_is_a_checkpoint_field(bridge):
    api, root = bridge
    write(root, ANALYSIS, {"session_type": "analysis", "session_config": {"max_iterations": 1},
                           "trained_model": {"model_checkpoint_path": "/runs/x/checkpoint_00000001.pt"}})
    schemas = field_schemas(api, ANALYSIS)
    marked = schemas[("trained_model", "model_checkpoint_path")]
    assert marked is not None and marked[CHECKPOINT_KEYWORD] is True
    assert [at for at, schema in schemas.items() if (schema or {}).get(CHECKPOINT_KEYWORD)] == [
        ("trained_model", "model_checkpoint_path")]
