"""The checkout's tags from the bridge, as `naavik tags` changes and lists
them: made, put on what the checkout's graph has and taken off, edited,
deleted, undone and redone; what a tag selects; refusals."""

from __future__ import annotations

import pytest

from naavik.cli import main as naavik
from tests.bridge.conftest import PORT


@pytest.fixture
def api(api, monkeypatch, tmp_path):
    """The bridge's client, its changes coming from the bridge's own page, with tags of its own."""
    monkeypatch.setenv("XDG_STATE_HOME", str(tmp_path / "state"))
    monkeypatch.setenv("XDG_CACHE_HOME", str(tmp_path / "cache"))
    api.headers["Origin"] = f"http://127.0.0.1:{PORT}"
    return api


@pytest.fixture
def repository(bridge_repository):
    """The bridge's checkout, with a campaign holding a session and a mission running it."""
    root = bridge_repository
    (root / "naavik-project.yaml").write_text("layout: {}\n")
    for argv in (["new", "vit"],
                 ["new-session", "small", "--campaign", "vit", "--components-package", "p", "--epochs", "1",
                  "--seed", "0", "--sessions-dir", "runs"],
                 ["new-mission", "sweep", "--campaign", "vit", "--session", str(root / "campaigns/vit/sessions/small.yaml")]):
        assert naavik(["campaigns", *argv, "--repository", str(root)]) == 0
    return root


SESSION, MISSION = "file:campaigns/vit/sessions/small.yaml", "file:campaigns/vit/missions/sweep.yaml"


def test_tags_are_made_changed_undone_and_listed_as_the_command_line_does(api, repository, capsys):
    listed = api.get("/api/v1/tags").json()
    assert (listed["items"], listed["steps"]) == ([], {"undo": None, "redo": None})

    made = api.post("/api/v1/tags", json={"name": "baseline", "description": "the reference"})
    assert made.status_code == 200, made.text
    (tag,) = made.json()["items"]
    assert (tag["name"], tag["description"], tag["members"], tag["gone"]) == ("baseline", "the reference", [], [])
    on = api.post("/api/v1/tags/members", json={"name": "baseline", "nodes": [SESSION, MISSION]}).json()
    assert on["items"][0]["members"] == [SESSION, MISSION]
    assert naavik(["tags", "add", "ablation", MISSION, "--repository", str(repository)]) == 0   # the CLI writes the same store
    off = api.post("/api/v1/tags/members", json={"name": "baseline", "nodes": [SESSION], "present": False}).json()
    assert [(item["name"], item["members"]) for item in off["items"]] == [("baseline", [MISSION]), ("ablation", [MISSION])]

    edited = api.post("/api/v1/tags/edit", json={"name": "ablation", "rename_to": "pieces", "colour": "#50D0F2"}).json()
    assert [(item["name"], item["colour"]) for item in edited["items"]][1] == ("pieces", "#50d0f2")
    deleted = api.post("/api/v1/tags/delete", json={"name": "pieces"}).json()
    assert [item["name"] for item in deleted["items"]] == ["baseline"]
    assert deleted["steps"]["undo"] is not None and deleted["steps"]["redo"] is None

    undone = api.post("/api/v1/tags/undo").json()
    assert [item["name"] for item in undone["items"]] == ["baseline", "pieces"] and undone["steps"]["redo"] is not None
    assert [item["name"] for item in api.post("/api/v1/tags/redo").json()["items"]] == ["baseline"]


def test_what_a_tag_selects_comes_from_the_graph(api, repository):
    api.post("/api/v1/tags/members", json={"name": "session", "nodes": [SESSION]})

    selected = api.get("/api/v1/tags/members", params={"name": "session"}).json()["items"]
    assert selected[0] == {"node": SESSION, "direct": True}
    assert {"node": MISSION, "direct": False} in selected
    assert api.get("/api/v1/tags/members", params={"name": "session", "direct": True}).json()["items"] == [selected[0]]
    assert api.get("/api/v1/tags/members", params={"name": "session", "of": "launch"}).json()["items"] == []


def test_what_cannot_be_done_is_refused_and_nothing_written(api, repository):
    for path, body in (("/api/v1/tags/members", {"name": "x", "nodes": ["file:nowhere.yaml"]}),
                       ("/api/v1/tags/members", {"name": "x", "nodes": ["launch:sweep"]}),
                       ("/api/v1/tags", {"name": " x"}),
                       ("/api/v1/tags", {"name": "x", "colour": "blue"})):
        refused = api.post(path, json=body)
        assert (refused.status_code, refused.json()["code"]) == (400, "failed"), refused.text
    for path, body in (("/api/v1/tags/edit", {"name": "nobody", "colour": "lime"}),
                       ("/api/v1/tags/delete", {"name": "nobody"})):
        assert api.post(path, json=body).status_code == 404
    assert api.get("/api/v1/tags/members", params={"name": "nobody"}).status_code == 404
    assert api.post("/api/v1/tags/undo").status_code == 409
    listed = api.get("/api/v1/tags").json()
    assert (listed["items"], listed["steps"]) == ([], {"undo": None, "redo": None})


def test_the_tags_say_the_colours_a_tag_may_have_and_one_is_given_by_name(api, repository):
    from naavik.tags import TAG_COLOUR_NAMES

    made = api.post("/api/v1/tags", json={"name": "best", "colour": "orange"}).json()
    assert made["items"][0]["colour"] == TAG_COLOUR_NAMES["orange"]
    assert made["palette"] == [{"name": name, "colour": colour} for name, colour in TAG_COLOUR_NAMES.items()]
    refused = api.post("/api/v1/tags", json={"name": "worst", "colour": "#000000"})
    assert refused.status_code == 400 and "one of lime" in refused.json()["message"]
