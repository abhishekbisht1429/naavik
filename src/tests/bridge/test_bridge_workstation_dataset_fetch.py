"""A missing workstation dataset needs download approval before upload review."""

import subprocess

import pytest
import yaml

from naavik.launcher.errors import HpcError
from tests.bridge.test_bridge_launch import BASE, ITERATIONS, bridge, ended, launch_request  # noqa: F401
from tests.bridge.test_bridge_launch_uploads import answered, asked
from tests.hpc.test_end_to_end import environment  # noqa: F401
from tests.launcher.test_host_end_to_end import here, record, wait_for  # noqa: F401


@pytest.fixture
def launch_with_missing_dataset(bridge, tmp_path):
    api, repository = bridge
    source = tmp_path / "workstation-dataset"
    destination = tmp_path / "host-dataset"
    host_file = tmp_path / "config/naavik/hosts.yaml"
    hosts = yaml.safe_load(host_file.read_text())
    entry = hosts["profiles"]["cluster"]
    entry["confirm_uploads_over"] = "0"
    entry["datasets"] = {"examples": {"copy_from_here": {
        "source": str(source), "destination": str(destination), "fetch_if_missing": True,
    }}}
    host_file.write_text(yaml.safe_dump(hosts))
    config_path = repository / BASE
    config = yaml.safe_load(config_path.read_text())
    config["sessions"][0]["fake_data"] = {"root": "${dataset:examples}"}
    config_path.write_text(yaml.safe_dump(config))
    components = repository / "my_project/components.py"
    components.write_text(components.read_text() + "\nfrom tests.data import data_components\n")
    subprocess.run(["git", "-c", "user.email=t@t", "-c", "user.name=t", "commit", "-qam", "add copy"],
                   cwd=repository, check=True, capture_output=True)
    return api, launch_request(api, ITERATIONS), source, destination


def test_missing_source_requires_a_separate_download_and_upload_review(launch_with_missing_dataset, tmp_path):
    api, request, source, destination = launch_with_missing_dataset
    prepare = api.post("/api/v1/operations/launch/prepare", json=request)
    assert prepare.status_code == 409 and prepare.json()["code"] == "dataset_fetch_required", prepare.text
    assert not source.exists() and not destination.exists()
    downloaded = api.post("/api/v1/operations/fetch-datasets/prepare", json=request)
    assert downloaded.status_code == 200, downloaded.text
    approval = downloaded.json()
    assert str(source) in approval["summary"]["would_do"][0]
    assert not source.exists() and not destination.exists()
    operation = api.post("/api/v1/operations/fetch-datasets", json={"prepared": approval["prepared"]})
    assert operation.status_code == 202, operation.text
    done = ended(api, operation.json()["operation"])
    assert done["state"] == "succeeded", done["error"]
    assert (source / "data.bin").read_text() == "x"
    assert not destination.exists()

    prepared = api.post("/api/v1/operations/launch/prepare", json=request)
    assert prepared.status_code == 200, prepared.text
    review = prepared.json()
    assert [copy["source"] for copy in review["summary"]["copies"]] == [str(source)]
    launch = api.post("/api/v1/operations/launch", json={"prepared": review["prepared"]})
    assert launch.status_code == 202, launch.text
    operation = launch.json()["operation"]
    uploads = asked(api, operation)["details"]
    assert uploads["over_limit"] and uploads["items"][0]["bytes"] == 1
    assert uploads["items"][0]["source"] == str(source)
    assert not destination.exists()
    done = answered(api, operation, asked(api, operation), "upload_and_launch")
    assert done["state"] == "succeeded", done["error"]
    mission = tmp_path / "here/batches" / done["result"]["mission"]
    task = "run/base/000"
    wait_for(lambda: record(mission, task), "an experiment record")
    assert record(mission, task)["exit_status"] == 0
    assert (destination / "data.bin").read_text() == "x"


def test_failed_download_never_publishes_a_partial_source(launch_with_missing_dataset, monkeypatch):
    from pathlib import Path

    from naavik.launcher.services import evaluation

    api, request, source, destination = launch_with_missing_dataset

    def fail(_sha, _manifest, requirement, *_args, **_kwargs):
        path = Path(requirement.location)
        path.mkdir()
        (path / "incomplete").touch()
        raise HpcError("fixture download failed")

    monkeypatch.setattr(evaluation, "fetch_here", fail)
    prepared = api.post("/api/v1/operations/fetch-datasets/prepare", json=request)
    assert prepared.status_code == 200, prepared.text
    started = api.post("/api/v1/operations/fetch-datasets", json={"prepared": prepared.json()["prepared"]})
    assert started.status_code == 202, started.text
    done = ended(api, started.json()["operation"])
    assert done["state"] == "failed" and "fixture download failed" in done["error"]["message"]
    assert not source.exists() and not destination.exists()
    assert not list(source.parent.glob(".naavik-dataset-*"))
    again = api.post("/api/v1/operations/fetch-datasets/prepare", json=request)
    assert again.status_code == 200, again.text
