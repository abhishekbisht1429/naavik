"""The repository's config files as one graph, a session's planned
execution graph, editing a session without its files (each change placed,
whom it reaches, every affected session checked with the repository's code
elsewhere), and new sessions where the project says -- through the API."""

import pytest

pytest.importorskip("fastapi")

from tests.bridge.conftest import PORT  # noqa: E402

SETTINGS = ("session_config: {rng_seed: 0, sessions_dir: runs, max_iterations: 2, device: cpu, "
            "components_package: naavik.components.builtin}\n")
FRAGMENT = "# kept\ncheckpointer:\n  checkpoint_every: 10  # often\n"


@pytest.fixture
def api(api):
    """The bridge's client, its changes coming from the bridge's own page."""
    api.headers["Origin"] = f"http://127.0.0.1:{PORT}"
    return api


@pytest.fixture
def repository(bridge_repository):
    root = bridge_repository
    (root / "configs" / "common").mkdir(parents=True)
    (root / "configs" / "common" / "checkpoints.yaml").write_text(FRAGMENT)
    for name in ("a", "b"):
        (root / "configs" / f"{name}.yaml").write_text("includes: [common/checkpoints.yaml]\n" + SETTINGS)
    (root / "missions").mkdir()
    (root / "missions" / "sweep.yaml").write_text(
        "project_file: naavik-project.yaml\njobs:\n  short:\n    recipes:\n      - {config_file: configs/a.yaml}\n")
    (root / "naavik-project.yaml").write_text("code: {}\n")
    return root


def edit(api, session="configs/a.yaml", changes=()):
    started = api.get(f"/api/v1/configs/{session}").json()
    return {"session_file": session, "changes": list(changes),
            "sources": [{"path": source["path"], "sha256": source["sha256"]} for source in started["sources"]]}


def change(value, scope="this_session", path="checkpoint_every", component="checkpointer"):
    return {"override": {"component": component, "path": path,
                         "value": {"text": str(value), "tag": "int"}}, "scope": scope}


def test_the_config_files_are_one_graph(api, repository):
    response = api.get("/api/v1/config-graph")

    assert response.status_code == 200, response.text
    graph = response.json()
    kinds = {item["path"]: item["kind"] for item in graph["files"]}
    assert kinds["configs/a.yaml"] == "session" and kinds["configs/common/checkpoints.yaml"] == "fragment"
    assert kinds["missions/sweep.yaml"] == "mission" and kinds["naavik-project.yaml"] == "project"
    assert {"source": "configs/b.yaml", "target": "configs/common/checkpoints.yaml", "relation": "includes",
            "at": ["includes", 0]} in graph["references"]
    assert {(item["source"], item["relation"]) for item in graph["references"]} >= {
        ("missions/sweep.yaml", "runs"), ("missions/sweep.yaml", "uses_project")}


def test_each_config_file_says_when_it_was_last_changed(api, repository):
    response = api.get("/api/v1/config-graph")

    assert response.status_code == 200, response.text
    files = response.json()["files"]
    assert files and all(item["modified"] for item in files if item["kind"] != "missing")


def test_a_sessions_execution_graph_is_planned_from_its_file(api, repository):
    response = api.get("/api/v1/sessions/configs/a.yaml/execution-graph")

    assert response.status_code == 200, response.text
    graph = response.json()
    assert graph["planned"] and graph["session_type"] == "training" and graph["max_iterations"] == 2
    checkpointer = next(node for node in graph["nodes"] if node["name"] == "checkpointer")
    assert checkpointer["category"] == "hook" and checkpointer["cadence_unknown"]
    assert graph["text"].startswith("TRAINING SESSION EXECUTION GRAPH")


@pytest.mark.parametrize("text, status, code", [
    ("includes: [missing.yaml]\n" + SETTINGS, 422, "invalid_config"),
    (SETTINGS.replace("naavik.components.builtin", "no_such_package_anywhere"), 422, "project_code_failed"),
])
def test_a_session_whose_graph_cannot_be_planned_says_why(api, repository, text, status, code):
    (repository / "configs" / "odd.yaml").write_text(text)

    response = api.get("/api/v1/sessions/configs/odd.yaml/execution-graph")

    assert (response.status_code, response.json()["code"]) == (status, code), response.text


def test_a_saved_session_with_a_missing_key_writer_still_has_an_editable_graph(api, repository):
    (repository / "configs" / "odd.yaml").write_text("backward: {}\n" + SETTINGS)

    response = api.get("/api/v1/sessions/configs/odd.yaml/execution-graph")

    assert response.status_code == 200, response.text
    backward = next(node for node in response.json()["nodes"] if node["name"] == "backward")
    assert any("'loss'" in problem for problem in backward["unfilled"])


def test_a_saved_session_two_of_whose_steps_write_one_key_opens_to_be_fixed(api, repository):
    (repository / "configs" / "odd.yaml").write_text("load_batch#a: {}\nload_batch#b: {}\n" + SETTINGS)

    response = api.get("/api/v1/sessions/configs/odd.yaml/execution-graph")

    assert response.status_code == 200, response.text
    refused = {node["name"]: node["refused"] for node in response.json()["nodes"] if node["refused"]}
    assert set(refused) == {"load_batch#a", "load_batch#b"}
    assert all("is written by both" in why for found in refused.values() for why in found)


def test_the_execution_graph_of_an_edit_not_saved_is_planned_from_it(api, repository):
    started = edit(api)
    body = {"base_file": "configs/a.yaml", "sources": started["sources"],
            "overrides": [{"path": "timer", "value_yaml": "{call_every: 5}"}]}

    response = api.post("/api/v1/session-edits/execution-graph", json=body)

    assert response.status_code == 200, response.text
    names = {node["name"] for node in response.json()["nodes"]}
    saved = {node["name"] for node in api.get("/api/v1/sessions/configs/a.yaml/execution-graph").json()["nodes"]}
    assert "timer" not in saved and names == saved | {"timer"}
    # A value that does not read is reported by /configs/resolve; the rest of the edit is still planned.
    unreadable = {**body, "overrides": [*body["overrides"],
                                        {"path": "checkpointer.checkpoint_every", "value": {"text": "often", "tag": "int"}}]}
    planned = api.post("/api/v1/session-edits/execution-graph", json=unreadable)
    assert planned.status_code == 200, planned.text
    assert "timer" in {node["name"] for node in planned.json()["nodes"]}
    (problem,) = api.post("/api/v1/configs/resolve", json=unreadable).json()["problems"]
    assert problem["message"].startswith("overrides[1]: ") and "not int" in problem["message"]


def test_an_edit_with_a_component_still_to_fill_in_is_planned_with_it_in_place(api, repository):
    started = edit(api)
    body = {"base_file": "configs/a.yaml", "sources": started["sources"],
            "overrides": [{"path": "timer", "value_yaml": "{}"},
                          {"path": "checkpointer.checkpoint_every", "value": {"text": "", "tag": "int"}}]}

    response = api.post("/api/v1/session-edits/execution-graph", json=body)

    assert response.status_code == 200, response.text
    timer = next(node for node in response.json()["nodes"] if node["name"] == "timer")
    assert "call_every" in timer["config_problem"]
    resolved = api.post("/api/v1/configs/resolve", json=body).json()
    assert "timer" in {item["instance"] for item in resolved["components"]}
    (problem,) = resolved["problems"]
    assert problem["message"].startswith("overrides[1]: ")


def test_an_edit_adding_a_step_whose_dependencies_are_not_configured_places_it_and_says_what_is_missing(api, repository):
    started = edit(api)
    body = {"base_file": "configs/a.yaml", "sources": started["sources"],
            "overrides": [{"path": "load_batch", "value_yaml": "{}"}]}

    response = api.post("/api/v1/session-edits/execution-graph", json=body)

    assert response.status_code == 200, response.text
    graph = response.json()
    nodes = {node["name"]: node for node in graph["nodes"]}
    assert "load_batch" in [call["node"] for call in graph["steps"]]
    assert "data_manager" not in nodes
    assert any("'data_manager'" in why and "'batch_size'" in why for why in nodes["load_batch"]["unfilled"])


def test_a_shared_change_is_planned_where_the_value_is_set(api, repository):
    response = api.post("/api/v1/session-edits/plan", json=edit(api, changes=[change(20, "shared")]))

    assert response.status_code == 200, response.text
    plan = response.json()
    assert plan["placed"] == [{"change": 0, "file": "configs/common/checkpoints.yaml",
                               "shared_with": ["configs/b.yaml", "missions/sweep.yaml"]}]
    assert plan["would_write"] == [{"path": "configs/common/checkpoints.yaml",
                                    "text": FRAGMENT.replace("10", "20")}]
    assert plan["checks"] == [{"session": "configs/a.yaml", "problems": []},
                              {"session": "configs/b.yaml", "problems": []}]
    assert plan["saveable"] and plan["problems"] == []


def test_a_change_for_this_session_only_goes_to_its_own_file_and_checks_only_it(api, repository):
    plan = api.post("/api/v1/session-edits/plan", json=edit(api, changes=[
        change(5, path="session_config.max_iterations", component=None)])).json()

    assert plan["placed"] == [{"change": 0, "file": "configs/a.yaml", "shared_with": []}]
    assert [check["session"] for check in plan["checks"]] == ["configs/a.yaml"]


def test_a_shared_component_is_copied_and_changed_in_one_save(api, repository):
    """`GET /configs` says which are shared; one is changed here only as a copy."""
    def shared():
        return api.get("/api/v1/configs/configs/a.yaml").json()["shared"]

    assert shared() == {"checkpointer": ["configs/common/checkpoints.yaml"]}
    refused = api.post("/api/v1/session-edits/plan", json=edit(api, changes=[change(5)])).json()
    assert "checkpointer comes from" in refused["problems"][0]["message"] and not refused["writable"]

    saved = api.post("/api/v1/session-edits", json=edit(api, changes=[
        change(5), {"kind": "stop_taking_component", "entry": "checkpointer"}]))

    assert saved.status_code == 201, saved.text
    assert [item["path"] for item in saved.json()] == ["configs/a.yaml"]
    assert shared() == {}


def test_a_sessions_changes_of_a_shared_component_are_dropped(api, repository):
    own = repository / "configs/a.yaml"
    own.write_text(own.read_text() + "checkpointer: {checkpoint_every: 3}\n")

    saved = api.post("/api/v1/session-edits", json=edit(api, changes=[
        {"kind": "drop_session_changes", "entry": "checkpointer"}]))

    assert saved.status_code == 201, saved.text
    assert "checkpointer" not in own.read_text()


def test_an_edit_is_saved_whole_and_a_stale_one_is_refused(api, repository):
    body = edit(api, changes=[change(20, "shared"), change(7, path="session_config.max_iterations", component=None)])

    response = api.post("/api/v1/session-edits", json=body)

    assert response.status_code == 201, response.text
    assert [saved["path"] for saved in response.json()] == ["configs/common/checkpoints.yaml", "configs/a.yaml"]
    assert "checkpoint_every: 20  # often" in (repository / "configs/common/checkpoints.yaml").read_text()
    assert "max_iterations: 7" in (repository / "configs/a.yaml").read_text()
    stale = api.post("/api/v1/session-edits", json=body)
    assert (stale.status_code, stale.json()["code"]) == (409, "conflict")


def test_an_edit_that_breaks_another_session_is_not_saved(api, repository):
    removal = {"override": {"component": "checkpointer", "path": "checkpoint_every", "remove": True},
               "scope": "shared"}
    body = edit(api, changes=[removal])

    plan = api.post("/api/v1/session-edits/plan", json=body).json()
    response = api.post("/api/v1/session-edits", json=body)

    assert not plan["saveable"] and all(check["problems"] for check in plan["checks"])
    assert (response.status_code, response.json()["code"]) == (422, "invalid")
    assert (repository / "configs/common/checkpoints.yaml").read_text() == FRAGMENT


def test_an_edit_that_breaks_a_session_is_saved_when_asked_to_finish_it_later(api, repository):
    removal = {"override": {"component": "checkpointer", "path": "checkpoint_every", "remove": True},
               "scope": "shared"}
    body = {**edit(api, changes=[removal]), "allow_invalid_sessions": True}

    plan = api.post("/api/v1/session-edits/plan", json=body).json()
    response = api.post("/api/v1/session-edits", json=body)

    assert plan["writable"] and not plan["saveable"]
    assert response.status_code == 201, response.text
    assert "checkpoint_every" not in (repository / "configs/common/checkpoints.yaml").read_text()
    # Opened again, it is drawn, what is still to fix saying so.
    graph = api.get("/api/v1/sessions/configs/a.yaml/execution-graph")
    assert graph.status_code == 200, graph.text
    assert any(node["config_problem"] for node in graph.json()["nodes"] if node["name"] == "checkpointer")


def test_a_shared_file_is_drawn_while_about_to_be_included_and_included_when_saved(api, repository):
    (repository / "shared-components").mkdir()
    (repository / "shared-components" / "recorder.yaml").write_text("data_recorder:\n  scalars:\n    call_every: 3\n")
    started = edit(api)
    pending = {"base_file": "configs/a.yaml", "sources": started["sources"], "overrides": [],
               "includes": ["shared-components/recorder.yaml"]}

    resolved = api.post("/api/v1/configs/resolve", json=pending)
    graph = api.post("/api/v1/session-edits/execution-graph", json=pending)
    saved = api.post("/api/v1/session-edits", json={
        **started, "changes": [{"kind": "include_shared", "file": "shared-components/recorder.yaml"}]})

    assert resolved.status_code == 200, resolved.text
    assert "data_recorder" in [item["instance"] for item in resolved.json()["components"]]
    assert graph.status_code == 200 and "data_recorder" in [node["name"] for node in graph.json()["nodes"]]
    assert saved.status_code == 201, saved.text
    assert "../shared-components/recorder.yaml" in (repository / "configs/a.yaml").read_text()


def test_an_edit_never_writes_a_file_the_editor_may_not(api, repository):
    (repository / "naavik-project.yaml").write_text("code: {}\ncheckpointer: {checkpoint_every: 10}\n")
    (repository / "configs" / "odd.yaml").write_text("includes: [../naavik-project.yaml]\n" + SETTINGS)

    response = api.post("/api/v1/session-edits", json=edit(api, "configs/odd.yaml", [change(3, "shared")]))

    assert (response.status_code, response.json()["code"]) == (403, "not_writable")
    assert "10" in (repository / "naavik-project.yaml").read_text()


def test_an_edit_outside_the_repository_is_refused(api, repository):
    body = edit(api)
    body["session_file"] = "../elsewhere.yaml"

    response = api.post("/api/v1/session-edits/plan", json=body)

    assert (response.status_code, response.json()["code"]) == (403, "path_outside")


def test_a_new_shared_component_is_written_checked_by_its_own_code(api, repository):
    response = api.post("/api/v1/shared-components", json={"entry": "timer", "values": {"call_every": 5}})

    assert response.status_code == 201, response.text
    assert response.json()["path"] == "shared-components/timer.yaml"
    assert (repository / "shared-components/timer.yaml").read_text() == "timer:\n  call_every: 5\n"
    refused = api.post("/api/v1/shared-components", json={"entry": "timer", "fragment": "other",
                                                          "values": {"call_every": 5, "nonsense": 1}})
    assert (refused.status_code, refused.json()["code"]) == (422, "invalid"), refused.text
    assert "nonsense" in refused.text and not (repository / "shared-components/other.yaml").exists()
    assert api.get("/api/v1/catalog/components/timer").json()["origin"] == "framework"


def test_new_sessions_go_where_the_project_layout_says(api, repository):
    assert api.get("/api/v1/project-layout").json() == {"sessions": "configs", "missions": "missions"}
    assert {"training", "analysis"} <= set(api.get("/api/v1/session-types").json())
    settings = {"rng_seed": 0, "sessions_dir": "runs", "max_iterations": 2, "device": "cpu",
                "components_package": "naavik.components.builtin"}

    response = api.post("/api/v1/sessions/new", json={"name": "vit/small", "session_type": "analysis",
                                                       "session_config": settings})

    assert response.status_code == 201, response.text
    assert response.json()["path"] == "campaigns/scratch/sessions/vit/small.yaml"
    assert (repository / "campaigns/scratch/sessions/vit/small.yaml").read_text().startswith("session_type: analysis\n")
    again = api.post("/api/v1/sessions/new", json={"name": "vit/small", "session_config": settings})
    assert (again.status_code, again.json()["code"]) == (422, "invalid")
    (repository / "naavik-project.yaml").write_text("code: {}\nlayout: {missions: plans}\n")
    assert api.get("/api/v1/project-layout").json() == {"sessions": "configs", "missions": "plans"}



def test_a_graph_whose_components_read_and_write_keys_is_served_with_their_labels(tmp_path):
    """Each key a component reads or writes is served with its label, as the
    domain says it (a project whose steps read and write keys)."""
    from fastapi.testclient import TestClient

    from naavik.bridge.api import BridgeSettings, create_app
    from naavik.bridge.api.auth import new_token
    from naavik.components.execution_graph import ContextKey
    from tests.launcher.test_launch_session import project

    root = project(tmp_path)
    token = new_token()
    client = TestClient(create_app(BridgeSettings(repository=root), token=token, port=PORT),
                        base_url=f"http://127.0.0.1:{PORT}", headers={"Authorization": f"Bearer {token}"})

    response = client.get("/api/v1/sessions/configs/model/base.yaml/execution-graph")

    assert response.status_code == 200, response.text
    keys = [key for node in response.json()["nodes"] for key in node["reads"] + node["writes"]]
    assert keys, "the project's steps read and write keys"
    assert all(key["label"] == ContextKey(key["name"], key["key"]).label for key in keys)


def test_an_unavailable_checkpoint_keeps_the_saved_and_draft_canvases_open(api, repository):
    session = "configs/a.yaml"
    file = repository / session
    file.write_text(file.read_text() + "import_components:\n  model:\n    - {checkpoint: missing, instance_name: teacher}\n")

    response = api.get(f"/api/v1/sessions/{session}/execution-graph")
    assert response.status_code == 200, response.text
    graph = response.json()
    (preview,) = graph["import_previews"]
    assert preview["path"] == ["import_components", "model", 0]
    assert "does not exist" in preview["problem"]
    assert "checkpointer" in {node["name"] for node in graph["nodes"]}

    draft = api.post("/api/v1/session-edits/execution-graph", json={
        "base_file": session, "sources": edit(api)["sources"],
        "overrides": [{"path": "timer", "value_yaml": "{call_every: 5}"}],
    })
    assert draft.status_code == 200, draft.text
    assert "timer" in {node["name"] for node in draft.json()["nodes"]}
    assert draft.json()["import_previews"] == graph["import_previews"]


def test_the_canvas_reads_a_checkpoint_picked_from_a_launch_here_and_leaves_an_asked_one_to_the_launch(
        api, repository, tmp_path, monkeypatch):
    import json
    from pathlib import Path

    from naavik.launcher.services.receipt import default_receipts_dir
    from tests.launcher.test_from_mission import SOURCE, hand_made_mission, local_receipt

    monkeypatch.setenv("XDG_STATE_HOME", str(tmp_path / "state"))
    name = "learned_positional_embedding_2d"
    folder = tmp_path / "launches" / SOURCE
    checkpoint = hand_made_mission(folder)
    (checkpoint / "manifest.json").write_text(json.dumps({"format_version": 1, "iteration": 4, "components": {
        name: {"component_type": "Resource", "dependencies": {}}}}))
    receipt = local_receipt(tmp_path, folder) / f"{SOURCE}.json"
    session = "configs/a.yaml"

    def drawn(text):
        response = api.post("/api/v1/session-edits/execution-graph", json={
            "base_file": session, "sources": edit(api)["sources"],
            "overrides": [{"path": "import_components", "value_yaml": f"{{{name}: {{checkpoint: '{text}', instance_name: teacher}}}}"}]})
        assert response.status_code == 200, response.text
        (preview,) = response.json()["import_previews"]
        return preview, [item["instance"] for item in response.json()["imported"]]

    picked = f"launch:{SOURCE}/cpu/seeds/000@4"
    preview, imported = drawn(picked)
    assert "no receipt" in preview["problem"] and imported == []        # not a launch made here
    receipts = default_receipts_dir()
    Path(receipts).mkdir(parents=True)
    receipt.rename(f"{receipts}/{SOURCE}.json")
    for text in (picked, f"launch:{SOURCE}/cpu/seeds/000@latest"):
        preview, imported = drawn(text)
        assert (preview["problem"], preview["at_launch"]) == (None, None)
        assert imported == [f"{name}#teacher"]
    preview, _ = drawn(f"launch:{SOURCE}/cpu/seeds/000@6")
    assert "no complete checkpoint" in preview["problem"]
    preview, _ = drawn("ask_at_launch")
    assert preview["problem"] is None and "given at launch" in preview["at_launch"]


def test_an_import_added_wired_and_taken_out_on_the_canvas_is_saved_as_such(api, repository):
    import yaml

    session, name = "configs/a.yaml", "learned_positional_embedding_2d"

    def saved(*overrides):
        body = {**edit(api, session), "allow_invalid_sessions": True,
                "changes": [{"override": override, "scope": "this_session"} for override in overrides]}
        response = api.post("/api/v1/session-edits", json=body)
        assert response.status_code == 201, response.text
        return yaml.safe_load((repository / session).read_text())

    def previewed():
        return [(item["entry"], item["instance"], item["problem"])
                for item in api.get(f"/api/v1/sessions/{session}/execution-graph").json()["import_previews"]]

    written = saved({"path": f"import_components.{name}", "value_yaml": '{"checkpoint":"ask_at_launch"}'},
                    {"path": "role_bindings.positions", "value": {"text": f"{name}#imported", "tag": "str"}})
    assert written["import_components"] == {name: {"checkpoint": "ask_at_launch"}}
    assert written["role_bindings"] == {"positions": f"{name}#imported"}
    assert previewed() == [(f"import_components.{name}", f"{name}#imported", None)]

    both = '[{"checkpoint":"ask_at_launch"},{"checkpoint":"ask_at_launch","instance_name":"teacher"}]'
    assert len(saved({"path": f"import_components.{name}", "value_yaml": both})["import_components"][name]) == 2
    assert [instance for _, instance, _ in previewed()] == [f"{name}#imported", f"{name}#teacher"]

    saved({"path": f"import_components.{name}", "remove": True}, {"path": "role_bindings.positions", "remove": True})
    assert previewed() == []


def test_a_checkpoint_says_what_may_be_imported_from_it_or_why_that_is_not_known(api, repository):
    import json

    positions, projection = "learned_positional_embedding_2d", "projection_head"

    def offered(checkpoint):
        response = api.get("/api/v1/session-imports/components", params={
            "checkpoint": checkpoint, "components_package": "naavik.components.builtin"})
        assert response.status_code == 200, response.text
        return response.json()

    missing = offered("runs/one")
    assert "does not exist" in missing["problem"] and missing["components"] == []
    (repository / "runs/one").mkdir(parents=True)
    (repository / "runs/one/manifest.json").write_text(json.dumps({"format_version": 1, "components": {
        projection: {"component_type": "Resource", "dependencies": {"positions": positions}},
        positions: {"component_type": "Resource", "dependencies": {}},
        "checkpointer": {"component_type": "Hook", "dependencies": {}}}}))
    assert offered("runs/one") == {"problem": None, "at_launch": None, "components": [
        {"name": positions, "brings": [], "problem": None}, {"name": projection, "brings": [positions], "problem": None}]}
    asked = offered("ask_at_launch")
    assert asked["problem"] is None and asked["at_launch"] and asked["components"] == []
    assert "not in this repository" in offered("../elsewhere")["problem"]


def test_a_checkpoint_that_appears_after_the_canvas_was_drawn_is_read_the_next_time(api, repository):
    import json

    name = "learned_positional_embedding_2d"
    (repository / ".gitignore").write_text("runs/\n")                   # a run's own files, as usual, are not git's
    file = repository / "configs/a.yaml"
    file.write_text(file.read_text() + f"import_components:\n  {name}: {{checkpoint: runs/one, instance_name: teacher}}\n")
    url = "/api/v1/sessions/configs/a.yaml/execution-graph"
    assert "does not exist" in api.get(url).json()["import_previews"][0]["problem"]

    (repository / "runs/one").mkdir(parents=True)
    (repository / "runs/one/manifest.json").write_text(json.dumps({"format_version": 1, "components": {
        name: {"component_type": "Resource", "dependencies": {}}}}))
    graph = api.get(url).json()
    assert graph["import_previews"][0]["problem"] is None
    assert [item["instance"] for item in graph["imported"]] == [f"{name}#teacher"]


def test_an_imported_component_is_drawn_with_the_config_its_checkpoint_recorded(api, repository):
    import json

    import torch

    name = "learned_positional_embedding_2d"
    recorded = {"component_type": "Resource", "dependencies": {}}
    (repository / "runs/one").mkdir(parents=True)
    (repository / "runs/one/manifest.json").write_text(json.dumps({"format_version": 1, "components": {name: recorded}}))
    config = {"embed_dim": 8, "grid_size": (2, 2), "scale": float("inf")}
    torch.save({"components": {name: {**recorded, "init_args": {"args": (config,), "kwargs": {}}}}},
               repository / "runs/one/session.pt")
    file = repository / "configs/a.yaml"
    file.write_text(file.read_text() + f"import_components:\n  {name}: {{checkpoint: runs/one}}\n")

    response = api.get("/api/v1/sessions/configs/a.yaml/execution-graph")

    assert response.status_code == 200, response.text
    configs = {node["name"]: node["imported_config"] for node in response.json()["nodes"]}
    assert configs.pop(f"{name}#imported") == {"embed_dim": 8, "grid_size": [2, 2], "scale": "inf"}
    assert set(configs.values()) == {None}


def test_a_shared_component_edit_checks_only_the_sessions_taking_that_entry(api, repository):
    file = "configs/common/checkpoints.yaml"
    path = repository / file
    path.write_text(FRAGMENT + "timer: {call_every: 5}  # another component\n")
    for name, component in [("a", "checkpointer"), ("b", "timer")]:
        (repository / "configs" / f"{name}.yaml").write_text(
            f"includes: [{{file: common/checkpoints.yaml, components: [{component}]}}]\n" + SETTINGS,
        )
    started = api.get(f"/api/v1/configs/{file}").json()
    body = {"instance": "checkpointer", "edit": {
        "base_file": file, "sources": started["sources"],
        "overrides": [change(20)["override"]],
    }}

    planned = api.post("/api/v1/shared-component-edits/plan", json=body)
    assert planned.status_code == 200, planned.text
    assert planned.json()["saveable"]
    assert planned.json()["checks"] == [{"session": "configs/a.yaml", "problems": []}]
    assert path.read_text().startswith(FRAGMENT)
    assert "checkpoint_every: 20  # often" in planned.json()["would_write"]["text"]

    saved = api.post("/api/v1/shared-component-edits", json=body)
    assert saved.status_code == 200, saved.text
    assert "timer: {call_every: 5}  # another component" in path.read_text()
    assert "checkpoint_every: 20  # often" in path.read_text()

    stale = api.post("/api/v1/shared-component-edits", json=body)
    assert stale.status_code >= 400, stale.text
    assert "changed" in stale.text


def test_an_unused_shared_component_is_validated_and_editable_without_a_session(api, repository):
    file = "shared-components/timer.yaml"
    path = repository / file
    path.parent.mkdir()
    path.write_text("timer: {call_every: 5}\n")
    started = api.get(f"/api/v1/configs/{file}").json()
    body = {"instance": "timer", "edit": {
        "base_file": file, "sources": started["sources"],
        "overrides": [{"path": "timer.call_every", "value": {"text": "never", "tag": "str"}}],
    }}

    planned = api.post("/api/v1/shared-component-edits/plan", json=body)
    assert planned.status_code == 200, planned.text
    assert planned.json()["checks"] == []
    assert not planned.json()["saveable"]
    assert "call_every" in planned.json()["problems"][0]["message"]
    refused = api.post("/api/v1/shared-component-edits", json=body)
    assert refused.status_code >= 400, refused.text
    assert path.read_text() == "timer: {call_every: 5}\n"

    body["edit"]["overrides"][0]["value"] = {"text": "10", "tag": "int"}
    saved = api.post("/api/v1/shared-component-edits", json=body)
    assert saved.status_code == 200, saved.text
    assert "call_every: 10" in path.read_text()
