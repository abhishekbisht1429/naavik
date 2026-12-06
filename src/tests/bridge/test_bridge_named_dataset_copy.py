"""Named dataset transfers use the same Bridge confirmation as legacy uploads."""

import subprocess

import pytest
import yaml

from tests.bridge.test_bridge_launch import BASE, ITERATIONS, bridge, ended, launch_request  # noqa: F401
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


def test_the_launch_review_confirms_an_over_limit_named_copy_and_omits_it_when_ready(named_copy):
    api, source, destination = named_copy
    request = launch_request(api, ITERATIONS)
    prepared = api.post("/api/v1/operations/launch/prepare", json=request)
    assert prepared.status_code == 200, prepared.text
    review = prepared.json()
    assert review["summary"]["uploads"] == {
        "items": [{"name": "examples", "source": str(source), "destination": str(destination), "bytes": 8}],
        "known_bytes": 8, "limit_bytes": 1, "unknown_size": False, "over_limit": True,
    }
    assert not destination.exists()

    started = api.post("/api/v1/operations/launch", json={"prepared": review["prepared"]})
    assert started.status_code == 202, started.text
    done = ended(api, started.json()["operation"])
    assert done["state"] == "succeeded", done["error"]
    assert done["result"]["submitted"]
    assert (destination / "data.bin").read_text() == "contents"

    next_review = api.post("/api/v1/operations/launch/prepare", json=request)
    assert next_review.status_code == 200, next_review.text
    assert next_review.json()["summary"]["uploads"] is None


def test_named_copy_requires_a_fresh_review_when_source_bytes_change_in_place(named_copy):
    api, source, destination = named_copy
    response = api.post("/api/v1/operations/launch/prepare", json=launch_request(api, ITERATIONS))
    assert response.status_code == 200, response.text
    (source / "data.bin").write_text("changed!")
    started = api.post("/api/v1/operations/launch", json={"prepared": response.json()["prepared"]})
    assert started.status_code == 202, started.text
    done = ended(api, started.json()["operation"])
    assert done["state"] == "failed" and done["error"]["code"] == "plan_changed", done
    assert not destination.exists()
