"""The Bridge confirms the pending data shown for a launch."""

import subprocess

import pytest
import yaml

from tests.bridge.test_bridge_launch import BASE, ITERATIONS, bridge, ended, launch_request  # noqa: F401
from tests.hpc.test_end_to_end import environment  # noqa: F401
from tests.launcher.test_host_end_to_end import here  # noqa: F401


@pytest.fixture
def upload(bridge, tmp_path):
    api, root = bridge
    source = tmp_path / "local-data"
    source.mkdir()
    (source / "data.bin").write_text("contents")
    destination = tmp_path / "remote-data"

    host_file = tmp_path / "config/naavik/hosts.yaml"
    hosts = yaml.safe_load(host_file.read_text())
    hosts["profiles"]["cluster"].update(
        confirm_uploads_over="1", local_to_host_paths={str(source): str(destination)})
    host_file.write_text(yaml.safe_dump(hosts))

    config = yaml.safe_load((root / BASE).read_text())
    config["sessions"][0]["fake_data"] = {"root": str(source)}
    (root / BASE).write_text(yaml.safe_dump(config))
    components = root / "my_project/components.py"
    components.write_text(components.read_text() + "\nfrom tests.data import data_components\n")
    project_file = root / "naavik-project.yaml"
    settings = yaml.safe_load(project_file.read_text())
    settings["data_sources"] = [{
        "name": "examples",
        "address": {"component": "fake_data", "path": "root"},
        "copy_from_here": {},
    }]
    project_file.write_text(yaml.safe_dump(settings))
    subprocess.run(["git", "-c", "user.email=t@t", "-c", "user.name=t", "commit", "-qam", "configure upload"],
                   cwd=root, check=True, capture_output=True)
    return api, source, destination


def test_an_over_limit_upload_runs_after_confirmation_and_is_then_reused(upload):
    api, source, destination = upload
    request = launch_request(api, ITERATIONS)
    response = api.post("/api/v1/operations/launch/prepare", json=request)
    assert response.status_code == 200, response.text
    shown = response.json()
    assert shown["summary"]["uploads"] == {
        "items": [{"name": "examples", "source": str(source), "destination": str(destination), "bytes": 8}],
        "known_bytes": 8, "limit_bytes": 1, "unknown_size": False, "over_limit": True,
    }
    assert not destination.exists()

    started = api.post("/api/v1/operations/launch", json={"prepared": shown["prepared"]})
    assert started.status_code == 202, started.text
    done = ended(api, started.json()["operation"])
    assert done["state"] == "succeeded", done["error"]
    assert done["result"]["submitted"]
    assert (destination / "data.bin").read_text() == "contents"

    again = api.post("/api/v1/operations/launch/prepare", json=request)
    assert again.status_code == 200, again.text
    assert again.json()["summary"]["uploads"] is None


def test_changed_upload_contents_need_another_review_even_at_the_same_path(upload):
    api, source, destination = upload
    shown = api.post("/api/v1/operations/launch/prepare", json=launch_request(api, ITERATIONS))
    assert shown.status_code == 200, shown.text
    (source / "data.bin").write_text("different")
    started = api.post("/api/v1/operations/launch", json={"prepared": shown.json()["prepared"]})
    assert started.status_code == 202, started.text
    done = ended(api, started.json()["operation"])
    assert done["state"] == "failed" and done["error"]["code"] == "plan_changed", done
    assert "Pending data uploads or their threshold changed" in done["error"]["message"]
    assert not destination.exists()
