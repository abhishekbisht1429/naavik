"""An import that lists its components (`import_components.from`), as the
API describes, saves and draws it."""

from __future__ import annotations

import pytest
import yaml

pytest.importorskip("fastapi")

from tests.bridge.test_bridge_sessions import api, edit, repository  # noqa: E402, F401

SESSION = "configs/a.yaml"
NAMES = ["learned_positional_embedding_2d", "conv_patch_embedding"]


def test_the_entry_is_described_with_the_components_it_lists(api):  # noqa: F811
    body = api.get("/api/v1/session-imports").json()
    assert "component_names" in body["from_entry"]["required"]
    assert "component_names" not in body["entry"]["properties"]
    assert body["from_entry"]["properties"]["checkpoint"] == body["entry"]["properties"]["checkpoint"]


def test_an_entry_saved_on_the_canvas_is_drawn_with_every_component_it_lists(api, repository):  # noqa: F811
    entry = {"checkpoint": "ask_at_launch", "component_names": NAMES, "instance_name": "teacher"}
    response = api.post("/api/v1/session-edits", json={
        **edit(api, SESSION), "allow_invalid_sessions": True,
        "changes": [{"override": {"path": "import_components.from", "value_yaml": yaml.safe_dump(entry)},
                     "scope": "this_session"}]})
    assert response.status_code == 201, response.text
    assert yaml.safe_load((repository / SESSION).read_text())["import_components"] == {"from": entry}

    graph = api.get(f"/api/v1/sessions/{SESSION}/execution-graph").json()
    [preview] = graph["import_previews"]
    assert preview["instances"] == [f"{name}#teacher" for name in NAMES]
    assert (preview["instance"], preview["path"], preview["problem"]) == (
        f"{NAMES[0]}#teacher", ["import_components", "from"], None)
