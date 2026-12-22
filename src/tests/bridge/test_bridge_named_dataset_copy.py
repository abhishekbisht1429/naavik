"""Named dataset transfers use the same Bridge confirmation as legacy uploads."""

import subprocess

import pytest
import yaml

from tests.bridge.test_bridge_launch import BASE, ITERATIONS, bridge, ended, launch_request  # noqa: F401
from tests.bridge.test_bridge_launch_uploads import answered, asked, started
from tests.hpc.test_end_to_end import environment  # noqa: F401
from tests.launcher.test_host_end_to_end import here  # noqa: F401


@pytest.fixture
def named_copy(bridge, tmp_path):
    api, root = bridge
    source = tmp_path / "local-data"
    source.mkdir()
    (source / "data.bin").write_text("contents")
    destination = tmp_path / "remote-data"
    host_file = tmp_path / "config/naavik/hosts.yaml"
    hosts = yaml.safe_load(host_file.read_text())
    entry = hosts["profiles"]["cluster"]
    del entry["roots"]["data"]
    entry.update(confirm_uploads_over="1", datasets={
        "examples": {"copy_from_here": {"source": str(source), "destination": str(destination)}},
    })
    host_file.write_text(yaml.safe_dump(hosts))
    config = yaml.safe_load((root / BASE).read_text())
    config["sessions"][0]["fake_data"] = {"root": "${dataset:examples}"}
    (root / BASE).write_text(yaml.safe_dump(config))
    components = root / "my_project/components.py"
    components.write_text(components.read_text() + "\nfrom tests.data import data_components\n")
    subprocess.run(["git", "-c", "user.email=t@t", "-c", "user.name=t", "commit", "-qam", "name copy input"],
                   cwd=root, check=True, capture_output=True)
    return api, source, destination


def test_the_launch_confirms_an_over_limit_named_copy_and_asks_nothing_once_it_is_ready(named_copy):
    api, source, destination = named_copy
    request = launch_request(api, ITERATIONS)
    operation = started(api, request)
    question = asked(api, operation)
    assert question["details"] == {
        "items": [{"name": "examples", "source": str(source), "destination": str(destination), "bytes": 8,
                   "copied_from": None}],
        "known_bytes": 8, "limit_bytes": 1, "unknown_size": False, "over_limit": True,
    }
    assert not destination.exists()

    done = answered(api, operation, question, "upload_and_launch")
    assert done["state"] == "succeeded", done["error"]
    assert done["result"]["submitted"]
    assert (destination / "data.bin").read_text() == "contents"

    again = ended(api, started(api, request))            # ready on the host: nothing asked
    assert again["state"] == "succeeded" and again["result"]["submitted"], again["error"]


def test_named_copy_changed_in_place_is_uploaded_as_it_is_when_the_launch_runs(named_copy):
    api, source, destination = named_copy
    response = api.post("/api/v1/operations/launch/prepare", json=launch_request(api, ITERATIONS))
    assert response.status_code == 200, response.text
    (source / "data.bin").write_text("changed!")
    begun = api.post("/api/v1/operations/launch", json={"prepared": response.json()["prepared"]})
    assert begun.status_code == 202, begun.text
    operation = begun.json()["operation"]
    question = asked(api, operation)
    assert question["details"]["items"][0]["bytes"] == 8
    done = answered(api, operation, question, "upload_and_launch")
    assert done["state"] == "succeeded", done["error"]
    assert (destination / "data.bin").read_text() == "changed!"
