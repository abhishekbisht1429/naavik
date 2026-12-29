"""The repository's session files through the API: listed, read as a tree
of values (each as written, with its origin), edited, and saved as a
session file only where the editor may write."""

import hashlib
import os

import pytest

pytest.importorskip("fastapi")

from tests.bridge.conftest import PORT  # noqa: E402

BASE = """\
# the base experiment
includes: [model.yaml]
session_config:
  max_iterations: 10   # short, to try it
  sessions_dir: ./runs
optimizer:
  optimizer: {name: AdamW, kwargs: {lr: 3e-4}}
"""
MODEL = """\
model: {depth: 12, width: 384}
session_config: {rng_seed: 0}
"""


@pytest.fixture
def api(api):
    """The bridge's client, its changes coming from the bridge's own page."""
    api.headers["Origin"] = f"http://127.0.0.1:{PORT}"
    return api


@pytest.fixture
def repository(bridge_repository):
    root = bridge_repository
    (root / "configs").mkdir()
    (root / "configs" / "base.yaml").write_text(BASE)
    (root / "configs" / "model.yaml").write_text(MODEL)
    (root / "configs" / "broken.yaml").write_text("includes: [missing.yaml]\nsession_config: {}\n")
    (root / "mission.yaml").write_text("groups: {cpu: {experiments: []}}\n")
    (root / "naavik-project.yaml").write_text("code: {}\n")
    (root / "ci.yaml").write_text("on: push\n")
    (root / ".gitignore").write_text("ignored/\n")
    (root / "ignored").mkdir()
    (root / "ignored" / "session.yaml").write_text(MODEL)
    return root


def config(api, path="configs/base.yaml") -> dict:
    response = api.get(f"/api/v1/configs/{path}")
    assert response.status_code == 200, response.text
    return response.json()


def at(node: dict, *keys):
    """The node at `keys` in a config tree."""
    for key in keys:
        if node["kind"] == "mapping":
            node = next(entry["node"] for entry in node["entries"] if entry["key"] == key)
        else:
            node = node["items"][key]
    return node


def edit_of(read: dict, *overrides) -> dict:
    return {"base_file": read["path"], "sources": [{"path": s["path"], "sha256": s["sha256"]}
                                                   for s in read["sources"]],
            "overrides": list(overrides)}


# -- listing and reading ---------------------------------------------------------------------


def test_the_session_files_of_the_repository_are_listed_with_their_problems(repository, api):
    listed = {item["path"]: item["problem"] for item in api.get("/api/v1/configs").json()}
    assert set(listed) == {"configs/base.yaml", "configs/model.yaml", "configs/broken.yaml"}
    assert listed["configs/base.yaml"] is None and "missing.yaml" in listed["configs/broken.yaml"]


def test_each_session_file_is_listed_with_its_session_type(repository, api):
    (repository / "configs" / "probe.yaml").write_text(
        "session_type: analysis\nsession_config: {max_iterations: 2}\n")
    listed = {item["path"]: item["session_type"] for item in api.get("/api/v1/configs").json()}
    assert listed["configs/probe.yaml"] == "analysis"
    assert listed["configs/base.yaml"] == "training"          # none named: training
    assert listed["configs/broken.yaml"] is None              # does not load


def test_a_config_is_read_as_written_and_as_the_session_it_makes(repository, api):
    read = config(api)
    assert read["text"] == BASE and read["problems"] == []
    assert read["sha256"] == hashlib.sha256(BASE.encode()).hexdigest()
    assert [(s["path"], s["included_by"]) for s in read["sources"]] == [
        ("configs/base.yaml", None), ("configs/model.yaml", "configs/base.yaml")]
    lr = at(read["session"], "optimizer", "optimizer", "kwargs", "lr")
    assert lr == {"kind": "scalar", "text": "3e-4", "tag": "float",
                  "origin": {"kind": "base", "file": "configs/base.yaml", "override": None}}
    assert at(read["session"], "session_config", "rng_seed")["origin"]["file"] == "configs/model.yaml"
    assert at(read["session"], "model", "depth")["text"] == "12"


@pytest.mark.parametrize("path, status, code", [
    ("%2E%2E/outside.yaml", 403, "path_outside"),
    ("%2E%2E%2Foutside.yaml", 403, "path_outside"),
    ("ci.txt", 403, "not_a_config"),
    ("configs/nowhere.yaml", 404, "not_found"),
])
def test_a_config_is_read_only_inside_the_repository(repository, api, path, status, code):
    (repository / "ci.txt").write_text("x")
    response = api.get(f"/api/v1/configs/{path}")
    assert (response.status_code, response.json()["code"]) == (status, code)


def test_a_link_or_an_include_leading_out_of_the_repository_is_not_followed(repository, api, tmp_path):
    (tmp_path / "secret.yaml").write_text("session_config: {rng_seed: 1}\n")
    os.symlink(tmp_path / "secret.yaml", repository / "linked.yaml")
    assert api.get("/api/v1/configs/linked.yaml").json()["code"] == "path_outside"
    (repository / "escapes.yaml").write_text(f"includes: [{tmp_path / 'secret.yaml'}]\n")
    response = api.get("/api/v1/configs/escapes.yaml")
    assert (response.status_code, response.json()["code"]) == (422, "invalid_config")
    assert "outside the folders the bridge may read" in response.json()["message"]


# -- edits -----------------------------------------------------------------------------------


def test_an_edit_resolves_to_the_session_with_each_overrides_origin(repository, api):
    read = config(api)
    body = edit_of(read,
                   {"path": "session_config.max_iterations", "value": {"text": "5", "tag": "int"}},
                   {"path": "model", "value_yaml": "{depth: 6, width: 192}"},
                   {"path": "optimizer.optimizer.kwargs.lr", "value": {"text": "1.0e-4", "tag": "float"}})
    resolved = api.post("/api/v1/configs/resolve", json=body).json()
    assert resolved["problems"] == [] and resolved["conflict"] is False
    iterations = at(resolved["session"], "session_config", "max_iterations")
    assert iterations["text"] == "5" and iterations["origin"] == {"kind": "override", "file": None,
                                                                 "override": 0}
    assert at(resolved["session"], "model", "width")["origin"]["override"] == 1
    assert at(resolved["session"], "optimizer", "optimizer", "kwargs", "lr")["tag"] == "float"


def test_an_override_removing_a_value_leaves_it_out(repository, api):
    read = config(api)
    resolved = api.post("/api/v1/configs/resolve", json=edit_of(
        read, {"path": "optimizer", "remove": True})).json()
    assert "optimizer" not in [entry["key"] for entry in resolved["session"]["entries"]]


@pytest.mark.parametrize("override", [
    {"path": "session_config.max_iterations"},
    {"path": "session_config.max_iterations", "value": {"text": "5", "tag": "int"}, "remove": True},
])
def test_an_override_that_is_not_one_value_is_refused(repository, api, override):
    response = api.post("/api/v1/configs/resolve", json=edit_of(config(api), override))
    assert (response.status_code, response.json()["code"]) == (422, "invalid_request")


@pytest.mark.parametrize("override", [
    {"path": "session_config.max_iterations", "value": {"text": "yes", "tag": "int"}},
    {"path": "model", "value_yaml": "{depth: [unclosed"},
])
def test_a_value_that_does_not_read_is_reported_and_the_edit_still_resolves(repository, api, override):
    response = api.post("/api/v1/configs/resolve", json=edit_of(config(api), override))
    assert response.status_code == 200, response.text
    (problem,) = response.json()["problems"]
    assert problem["kind"] == "invalid_value" and problem["message"].startswith("overrides[0]: ")


def test_an_edit_whose_include_changed_since_it_started_is_a_conflict(repository, api):
    read = config(api)
    (repository / "configs" / "model.yaml").write_text(MODEL + "# changed\n")
    resolved = api.post("/api/v1/configs/resolve", json=edit_of(read)).json()
    assert resolved["conflict"] is True
    (problem,) = resolved["problems"]
    assert problem["kind"] == "conflict" and problem["location"]["file"] == "configs/model.yaml"


# -- saving ----------------------------------------------------------------------------------


def test_an_edit_saved_as_a_new_session_file_keeps_the_base_comments(repository, api):
    read = config(api)
    body = {"edit": edit_of(read, {"path": "session_config.max_iterations",
                                   "value": {"text": "5", "tag": "int"}}),
            "target": "configs/short.yaml"}
    saved = api.post("/api/v1/configs", json=body)
    assert saved.status_code == 201, saved.text
    written = (repository / "configs" / "short.yaml").read_text()
    response = saved.json()
    assert {key: response[key] for key in ("path", "sha256", "history_problem")} == {
        "path": "configs/short.yaml", "sha256": hashlib.sha256(written.encode()).hexdigest(), "history_problem": None}
    assert response["version"]          # the save is recorded in the history
    assert "# the base experiment" in written and "max_iterations: 5" in written
    assert at(config(api, "configs/short.yaml")["session"], "session_config", "max_iterations")["text"] == "5"


def test_a_session_saved_unchanged_under_a_new_name_is_the_same_session(repository, api):
    original = config(api)
    body = {"edit": edit_of(original), "target": "configs/base-copy.yaml"}
    saved = api.post("/api/v1/configs", json=body)
    assert saved.status_code == 201, saved.text
    assert (repository / "configs" / "base.yaml").read_text() == BASE
    written = (repository / "configs" / "base-copy.yaml").read_text()
    assert "# the base experiment" in written and "# short, to try it" in written
    assert "includes: [model.yaml]" in written          # what is shared stays shared
    copy = config(api, "configs/base-copy.yaml")
    assert at(copy["session"], "model", "depth")["text"] == "12"
    assert at(copy["session"], "session_config", "max_iterations")["text"] == "10"
    # Asked for again, the copy is not written over.
    assert api.post("/api/v1/configs", json=body).status_code == 409
    assert (repository / "configs" / "base-copy.yaml").read_text() == written


def test_an_existing_session_file_is_written_over_only_as_it_was_read(repository, api):
    (repository / "configs" / "earlier.yaml").write_text(BASE)
    read = config(api)
    change = {"path": "session_config.max_iterations", "value": {"text": "7", "tag": "int"}}
    over = {"edit": edit_of(read, change), "target": "configs/earlier.yaml"}
    refused = api.post("/api/v1/configs", json=over)
    assert (refused.status_code, refused.json()["code"]) == (409, "conflict")
    stale = api.post("/api/v1/configs", json={**over, "expected_sha256": "0" * 64})
    assert (stale.status_code, stale.json()["code"]) == (409, "conflict")
    current = config(api, "configs/earlier.yaml")["sha256"]
    assert api.post("/api/v1/configs", json={**over, "expected_sha256": current}).status_code == 201
    assert "max_iterations: 7" in (repository / "configs" / "earlier.yaml").read_text()


@pytest.mark.parametrize("target, code", [
    ("mission.yaml", "not_writable"),
    ("ci.yaml", "not_writable"),
    ("naavik-project.yaml", "not_writable"),
    (".git/config.yaml", "not_writable"),
    ("../elsewhere.yaml", "path_outside"),
    ("configs/notes.txt", "not_a_config"),
])
def test_the_editor_writes_only_session_files_inside_the_repository(repository, api, target, code):
    before = {path: path.read_bytes() for path in repository.rglob("*") if path.is_file()}
    response = api.post("/api/v1/configs", json={"edit": edit_of(config(api)), "target": target})
    assert (response.status_code, response.json()["code"]) == (403, code)
    assert {path: path.read_bytes() for path in repository.rglob("*") if path.is_file()} == before
    assert not (repository.parent / "elsewhere.yaml").exists()


def test_a_save_through_a_link_leading_out_of_the_repository_is_refused(repository, api, tmp_path):
    outside = tmp_path / "outside.yaml"
    outside.write_text(MODEL)
    os.symlink(outside, repository / "configs" / "linked.yaml")
    response = api.post("/api/v1/configs", json={"edit": edit_of(config(api)),
                                                 "target": "configs/linked.yaml",
                                                 "expected_sha256": hashlib.sha256(MODEL.encode()).hexdigest()})
    assert response.json()["code"] == "path_outside" and outside.read_text() == MODEL


def test_a_sessions_components_are_listed_with_what_implements_them(api, repository):
    (repository / "configs" / "hooks.yaml").write_text(
        "session_config: {max_iterations: 1}\noptimizer: {}\nhooks: {logger#2: {}}\n")
    read = api.get("/api/v1/configs/configs/hooks.yaml").json()
    assert read["components"] == [
        {"instance": "optimizer", "component": "optimizer", "path": ["optimizer"]},
        {"instance": "logger#2", "component": "logger", "path": ["hooks", "logger#2"]},
    ]
    edit = {"base_file": "configs/hooks.yaml",
            "sources": [{"path": "configs/hooks.yaml", "sha256": read["sha256"]}],
            "overrides": [{"path": "data_manager", "value_yaml": "{batch_size: 2}"}]}
    resolved = api.post("/api/v1/configs/resolve", json=edit).json()
    assert [item["instance"] for item in resolved["components"]] == \
        ["optimizer", "data_manager", "logger#2"]


def test_a_value_that_does_not_read_as_its_tag_is_reported_where_it_goes(api, repository):
    read = api.get("/api/v1/configs/configs/base.yaml").json()
    edit = {"base_file": "configs/base.yaml",
            "sources": [{"path": s["path"], "sha256": s["sha256"]} for s in read["sources"]],
            "overrides": [{"path": "optimizer.optimizer.kwargs.lr", "value": {"text": "fast", "tag": "float"}}]}
    response = api.post("/api/v1/configs/resolve", json=edit)
    assert response.status_code == 200, response.text
    (problem,) = response.json()["problems"]
    assert problem["kind"] == "invalid_value" and "not float" in problem["message"]
    assert problem["location"] == {"file": None, "path": ["optimizer", "optimizer", "kwargs", "lr"]}


def _edit_of(api, path="configs/base.yaml", overrides=()):
    read = api.get(f"/api/v1/configs/{path}").json()
    return {"base_file": path, "overrides": list(overrides),
            "sources": [{"path": s["path"], "sha256": s["sha256"]} for s in read["sources"]]}


def _session_yaml(api, edit):
    import yaml as pyyaml

    def value(node):
        if node["kind"] == "mapping":
            return {entry["key"]: value(entry["node"]) for entry in node["entries"]}
        if node["kind"] == "list":
            return [value(item) for item in node["items"]]
        read = {"null": lambda text: None, "bool": lambda text: text == "true", "int": int,
                "float": float, "str": str}
        return read[node["tag"]](node["text"])

    return value(api.post("/api/v1/configs/resolve", json=edit).json()["session"]), pyyaml


def test_a_session_edited_as_yaml_is_the_fewest_overrides_its_numbers_as_typed(api, repository):
    edit = _edit_of(api)
    session, pyyaml = _session_yaml(api, edit)
    assert api.post("/api/v1/configs/overrides",
                    json={"edit": edit, "yaml": pyyaml.safe_dump(session)}).json() == {"overrides": []}
    session["optimizer"]["optimizer"]["kwargs"]["lr"] = "LR"
    session["model"].pop("width")
    session["data_manager"] = {"batch_size": 4}
    text = pyyaml.safe_dump(session).replace("lr: LR", "lr: 1.0e-3")
    overrides = api.post("/api/v1/configs/overrides", json={"edit": edit, "yaml": text}).json()["overrides"]
    assert {item["path"]: item for item in overrides} == {
        "optimizer.optimizer.kwargs.lr": {"component": None, "path": "optimizer.optimizer.kwargs.lr",
                                          "value": {"text": "1.0e-3", "tag": "float"},
                                          "value_yaml": None, "remove": False},
        "model.width": {"component": None, "path": "model.width", "value": None,
                        "value_yaml": None, "remove": True},
        "data_manager": {"component": None, "path": "data_manager", "value": None,
                         "value_yaml": "{batch_size: 4}", "remove": False},
    }
    # The overrides make that session.
    again, _ = _session_yaml(api, {**edit, "overrides": overrides})
    assert again == pyyaml.safe_load(text)


def test_a_component_removed_in_yaml_is_removed_where_it_is_listed(api, repository):
    (repository / "configs" / "hooks.yaml").write_text(
        "session_config: {max_iterations: 1}\nhooks: {logger#2: {every: 5}}\n")
    edit = _edit_of(api, "configs/hooks.yaml")
    response = api.post("/api/v1/configs/overrides",
                        json={"edit": edit, "yaml": "session_config: {max_iterations: 1}\nhooks: {}\n"})
    assert [(item["path"], item["remove"]) for item in response.json()["overrides"]] == \
        [("hooks.logger#2", True)]


@pytest.mark.parametrize("text, message", [
    ("a: [unclosed", "not YAML"),
    ("- a list", "a mapping"),
])
def test_yaml_that_is_no_session_is_refused(api, repository, text, message):
    response = api.post("/api/v1/configs/overrides", json={"edit": _edit_of(api), "yaml": text})
    assert response.status_code == 422 and message in response.json()["message"]


def test_yaml_over_a_base_that_changed_is_a_conflict(api, repository):
    edit = _edit_of(api)
    (repository / "configs" / "base.yaml").write_text(BASE + "# changed\n")
    response = api.post("/api/v1/configs/overrides", json={"edit": edit, "yaml": "a: 1\n"})
    assert (response.status_code, response.json()["code"]) == (409, "conflict")


def test_a_field_of_a_component_listed_in_a_group_is_edited_by_its_path(api, repository):
    (repository / "configs" / "hooks.yaml").write_text(
        "session_config: {max_iterations: 1}\nhooks: {logger#2: {every: 5}}\n")
    edit = _edit_of(api, "configs/hooks.yaml",
                    [{"path": "hooks.logger#2.every", "value": {"text": "9", "tag": "int"}}])
    resolved = api.post("/api/v1/configs/resolve", json=edit).json()
    assert resolved["problems"] == []
    hooks = next(e["node"] for e in resolved["session"]["entries"] if e["key"] == "hooks")
    logger = next(e["node"] for e in hooks["entries"] if e["key"] == "logger#2")
    assert logger["entries"][0]["node"]["text"] == "9"
