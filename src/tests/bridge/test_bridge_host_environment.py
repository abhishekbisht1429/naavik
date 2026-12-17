"""A host's Python environment, named paths and datasets already on it, changed through the bridge."""

import pytest
import yaml

pytest.importorskip("fastapi")

ORIGIN = "http://127.0.0.1:8790"
HOSTS = {"default_host": "box", "hosts": {"box": {
    "connection": "local", "scheduler": {"builtin": {"gpus": 1}}, "missions_directory": "/d/m", "datasets_directory": "/d/s",
    "python_environment": {"venv": {"directory": "/d/e", "base_python": "uv"}}}}}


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


def test_the_environment_paths_and_datasets_are_shown_and_changed(api, hosts_file):
    entries = {entry["path"]: entry for entry in api.get("/api/v1/hosts/box/settings").json()["entries"]}
    assert entries["python_environment"]["editable"]
    assert entries["python_environment"]["command"] == "naavik show-site-interpreter --host box"
    assert entries["paths"]["editable"] and not entries["paths"]["is_set"]
    sha256 = api.get("/api/v1/hosts/box/settings").json()["sha256"]
    changes = [
        {"path": "python_environment", "value": {"existing": {"path": "/opt/envs/training"}}},
        {"path": "paths", "value": {"imagenet": "/data/shared/imagenet"}},
        {"path": "datasets", "value": {"places": {"already_on_host": {"root": "/data/shared/places"}}}},
    ]
    saved = api.post("/api/v1/hosts/box/settings", json={"expected_sha256": sha256, "changes": changes})
    assert saved.status_code == 201
    box = yaml.safe_load(hosts_file.read_text())["hosts"]["box"]
    assert box["python_environment"] == {"existing": {"path": "/opt/envs/training"}}
    assert box["paths"] == {"imagenet": "/data/shared/imagenet"}
    assert box["datasets"] == {"places": {"already_on_host": {"root": "/data/shared/places"}}}


def test_a_dataset_that_writes_on_the_host_is_refused_and_nothing_is_written(api, hosts_file):
    before = hosts_file.read_text()
    sha256 = api.get("/api/v1/hosts/box/settings").json()["sha256"]
    change = [{"path": "datasets", "value": {"places": {"download_on_host": {"root": "/data/me/places"}}}}]
    refused = api.post("/api/v1/hosts/box/settings", json={"expected_sha256": sha256, "changes": change})
    assert refused.status_code == 422 and "by hand" in refused.text
    assert hosts_file.read_text() == before
