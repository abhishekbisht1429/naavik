"""A Bridge launch reads its copies from this machine when it runs, not when
it is prepared, and asks then (`confirm_uploads`) when the pending uploads
are over the host's threshold: answered, it uploads and launches; declined,
the mission stays staged; a later launch finds the copy on the host and
asks nothing."""

import subprocess
import time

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


def started(api, request) -> str:
    """A launch of `request`, prepared and confirmed: its operation."""
    prepared = api.post("/api/v1/operations/launch/prepare", json=request)
    assert prepared.status_code == 200, prepared.text
    begun = api.post("/api/v1/operations/launch", json={"prepared": prepared.json()["prepared"]})
    assert begun.status_code == 202, begun.text
    return begun.json()["operation"]


def asked(api, operation: str, timeout: float = 120.0) -> dict:
    """The question the operation waits on (AssertionError when it ends first)."""
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        body = api.get(f"/api/v1/operations/{operation}").json()
        if body["question"] is not None:
            return body["question"]
        assert body["state"] == "running", body
        time.sleep(0.05)
    raise AssertionError(f"operation {operation} asked nothing in {timeout} s")


def answered(api, operation: str, question: dict, answer: str) -> dict:
    """The operation, ended, after `answer` to `question`."""
    response = api.post(f"/api/v1/operations/{operation}/answer",
                        json={"question_id": question["question_id"], "answer": answer})
    assert response.status_code == 200, response.text
    return ended(api, operation)


def test_preparing_lists_the_copies_without_reading_them(upload):
    api, source, destination = upload
    shown = api.post("/api/v1/operations/launch/prepare", json=launch_request(api, ITERATIONS))
    assert shown.status_code == 200, shown.text
    assert shown.json()["summary"]["copies"] == [
        {"name": "examples", "source": str(source), "destination": str(destination), "bytes": None,
         "copied_from": None}]
    assert not destination.exists()


def test_an_over_limit_upload_runs_after_confirmation_and_is_then_reused(upload):
    api, source, destination = upload
    request = launch_request(api, ITERATIONS)
    operation = started(api, request)
    question = asked(api, operation)
    assert question["question"] == "confirm_uploads"
    assert question["choices"] == ["upload_and_launch", "do_not_upload"] and question["default"] == "do_not_upload"
    assert question["details"] == {
        "items": [{"name": "examples", "source": str(source), "destination": str(destination), "bytes": 8,
                   "copied_from": None}],
        "known_bytes": 8, "limit_bytes": 1, "unknown_size": False, "over_limit": True,
    }
    assert not destination.exists()

    done = answered(api, operation, question, "upload_and_launch")
    assert done["state"] == "succeeded", done["error"]
    assert done["result"]["submitted"] and done["question"] is None
    assert (destination / "data.bin").read_text() == "contents"

    again = ended(api, started(api, request))            # on the host already: nothing asked
    assert again["state"] == "succeeded" and again["result"]["submitted"], again["error"]


def test_declining_the_upload_leaves_the_mission_staged(upload):
    api, _, destination = upload
    operation = started(api, launch_request(api, ITERATIONS))
    done = answered(api, operation, asked(api, operation), "do_not_upload")
    assert done["state"] == "succeeded", done["error"]
    assert not done["result"]["submitted"] and done["result"]["status"] == "staged"
    assert "upload exceeds confirm_uploads_over and was not confirmed" in done["result"]["error"]
    assert not destination.exists()


def test_changed_upload_contents_are_uploaded_as_they_are_when_the_launch_runs(upload):
    api, source, destination = upload
    shown = api.post("/api/v1/operations/launch/prepare", json=launch_request(api, ITERATIONS))
    assert shown.status_code == 200, shown.text
    (source / "data.bin").write_text("different")
    begun = api.post("/api/v1/operations/launch", json={"prepared": shown.json()["prepared"]})
    assert begun.status_code == 202, begun.text
    operation = begun.json()["operation"]
    question = asked(api, operation)
    assert question["details"]["items"][0]["bytes"] == 9
    done = answered(api, operation, question, "upload_and_launch")
    assert done["state"] == "succeeded", done["error"]
    assert (destination / "data.bin").read_text() == "different"


def test_an_answer_that_is_not_a_choice_is_refused_and_the_question_stays(upload):
    api, _, _ = upload
    operation = started(api, launch_request(api, ITERATIONS))
    question = asked(api, operation)
    refused = api.post(f"/api/v1/operations/{operation}/answer",
                       json={"question_id": question["question_id"], "answer": "maybe"})
    assert refused.status_code == 400 and refused.json()["code"] == "failed"
    assert asked(api, operation)["question_id"] == question["question_id"]
    answered(api, operation, question, "do_not_upload")
