"""Changing a host's and the project's safe entries through the bridge."""

import pytest
import yaml

pytest.importorskip("fastapi")

ORIGIN = "http://127.0.0.1:8790"
DIRECTORIES = {"missions": "/d/m", "python_environments": "/d/e", "datasets": "/d/s"}
HOSTS = {"default_host": "box", "hosts": {"box": {
    "connection": "local", "scheduler": {"builtin": {"gpus": 1}}, "missions_directory": "/d/m", "datasets_directory": "/d/s",
    "shell_commands_before": {"everything": ["true"]}}}}
NEW = {"name": "new", "ssh": "login", "scheduler": "builtin", "directories": DIRECTORIES, "python_environment": "uv"}


@pytest.fixture
def api(api):
    api.headers["Origin"] = ORIGIN
    return api


@pytest.fixture
def hosts_file(tmp_path, monkeypatch):
    folder = tmp_path / "config" / "naavik"
    folder.mkdir(parents=True)
    monkeypatch.setenv("XDG_CONFIG_HOME", str(tmp_path / "config"))
    path = folder / "hosts.yaml"
    path.write_text(yaml.safe_dump(HOSTS))
    return path


def body(api, changes, **more):
    sha256 = api.get("/api/v1/hosts/box/settings").json()["sha256"]
    return {"expected_sha256": sha256, "changes": changes, **more}


def test_a_host_is_shown_planned_and_changed(api, hosts_file):
    shown = api.get("/api/v1/hosts/box/settings").json()
    entries = {entry["path"]: entry for entry in shown["entries"]}
    assert shown["file"] == str(hosts_file) and shown["is_default"]
    assert entries["scheduler.builtin.gpus"]["editable"] and entries["scheduler.builtin.gpus"]["value"] == 1
    assert not entries["shell_commands_before"]["editable"] and entries["shell_commands_before"]["example"]
    before = hosts_file.read_text()
    change = body(api, [{"path": "scheduler.builtin.gpus", "value": 2}])
    plan = api.post("/api/v1/hosts/box/settings/plan", json=change)
    assert plan.status_code == 200 and "gpus: 2" in plan.json()["diff"]
    assert hosts_file.read_text() == before
    saved = api.post("/api/v1/hosts/box/settings", json=change)
    assert saved.status_code == 201
    assert saved.json()["sha256"] == api.get("/api/v1/hosts/box/settings").json()["sha256"]
    assert yaml.safe_load(hosts_file.read_text())["hosts"]["box"]["scheduler"]["builtin"]["gpus"] == 2
    stale = api.post("/api/v1/hosts/box/settings", json=change)
    assert (stale.status_code, stale.json()["code"]) == (409, "conflict")


@pytest.mark.parametrize("path", ["shell_commands_before", "connection", "missions_directory", "python_environment"])
@pytest.mark.parametrize("route", ["/api/v1/hosts/box/settings", "/api/v1/hosts/box/settings/plan"])
def test_an_entry_that_is_not_safe_is_refused(api, hosts_file, path, route):
    before = hosts_file.read_text()
    refused = api.post(route, json=body(api, [{"path": path, "value": "x"}]))
    assert refused.status_code == 422 and "by hand" in refused.json()["message"]
    assert hosts_file.read_text() == before


def test_a_host_is_added_to_the_file_it_was_planned_in(api, hosts_file):
    plan = api.post("/api/v1/new-host/plan", json=NEW).json()
    assert "new:" in plan["diff"] and "new" not in yaml.safe_load(hosts_file.read_text())["hosts"]
    added = api.post("/api/v1/new-host", json={"host": NEW, "expected_sha256": plan["sha256"]})
    assert added.status_code == 201, added.text
    assert added.json()["sha256"] == api.get("/api/v1/hosts/new/settings").json()["sha256"]
    read = yaml.safe_load(hosts_file.read_text())
    assert read["default_host"] == "box" and read["hosts"]["new"]["connection"] == {"ssh": "login"}
    stale = api.post("/api/v1/new-host", json={"host": {**NEW, "name": "other"}, "expected_sha256": plan["sha256"]})
    assert (stale.status_code, stale.json()["code"]) == (409, "conflict")


def test_the_first_host_is_added(api, hosts_file):
    hosts_file.unlink()
    plan = api.post("/api/v1/new-host/plan", json=NEW).json()
    assert plan["sha256"] is None
    assert api.post("/api/v1/new-host", json={"host": NEW, "expected_sha256": None}).status_code == 201


def test_a_host_becomes_the_default(api, hosts_file):
    api.post("/api/v1/new-host", json={"host": NEW, "expected_sha256": api.post("/api/v1/new-host/plan", json=NEW).json()["sha256"]})
    changed = api.post("/api/v1/hosts/new/settings", json=body(api, [], make_default=True))
    assert changed.status_code == 201, changed.text
    assert api.get("/api/v1/hosts/new/settings").json()["is_default"]


def test_an_unknown_host_is_not_found(api, hosts_file):
    assert api.get("/api/v1/hosts/nowhere/settings").status_code == 404


def test_the_projects_safe_entries_are_changed(api, bridge_repository):
    assert api.get("/api/v1/project-settings").status_code == 404
    file = bridge_repository / "naavik-project.yaml"
    file.write_text("code: {}   # mine\n")
    shown = api.get("/api/v1/project-settings").json()
    change = {"expected_sha256": shown["sha256"], "changes": [{"path": "code_to_run", "value": {"commit": {"ref": "main"}}}]}
    assert "+    ref: main" in api.post("/api/v1/project-settings/plan", json=change).json()["diff"]
    assert api.post("/api/v1/project-settings", json=change).status_code == 201
    assert file.read_text().startswith("code: {}   # mine\n")
    assert yaml.safe_load(file.read_text())["code_to_run"] == {"commit": {"ref": "main"}}
    unsafe = {"expected_sha256": api.get("/api/v1/project-settings").json()["sha256"],
              "changes": [{"path": "code", "value": {"python_paths": ["/x"]}}]}
    assert api.post("/api/v1/project-settings", json=unsafe).status_code == 422


def test_settings_need_the_token(api, hosts_file):
    api.headers.pop("Authorization")
    assert api.get("/api/v1/hosts/box/settings").status_code == 401
    assert api.post("/api/v1/new-host", json={"host": NEW, "expected_sha256": None}).status_code == 401


def test_a_sessions_launch_defaults_are_served(api, hosts_file, bridge_repository):
    (bridge_repository / "session.yaml").write_text("session_config: {}\n")
    (bridge_repository / "naavik-project.yaml").write_text("quick_run_defaults: {per_experiment: {gpus: 1}}\n")
    served = api.get("/api/v1/launch-defaults/session.yaml").json()
    assert (served["host"], served["host_from"], served["gpus"], served["walltime"]) == ("box", "hosts_file", 1, None)
    assert served["code_from"] == "commit"
    assert api.get("/api/v1/launch-defaults/session.yaml?host=nowhere").status_code == 422
    assert api.get("/api/v1/launch-defaults/nothing.yaml").status_code == 404
