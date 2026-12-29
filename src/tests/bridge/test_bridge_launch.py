"""An edit checked and launched from the bridge, as `naavik launch
--session` would: on a local host, in a project repository."""

import json
import shutil
import subprocess
import time

import pytest
import yaml

pytest.importorskip("fastapi")

from fastapi.testclient import TestClient  # noqa: E402

from tests.bridge.conftest import PORT  # noqa: E402
from tests.hpc.test_end_to_end import environment, session  # noqa: F401,E402 (fixture)
from tests.launcher.test_host_end_to_end import here  # noqa: F401,E402 (fixture)
from tests.launcher.test_launch_session import project  # noqa: E402
from naavik.bridge.api import BridgeSettings, create_app  # noqa: E402
from naavik.bridge.api.auth import new_token  # noqa: E402

BASE = "configs/model/base.yaml"


@pytest.fixture
def bridge(tmp_path, here, monkeypatch):
    """A bridge for a project repository whose default hosts file names a
    local host (`cluster`): (its client, the repository)."""
    monkeypatch.setenv("TRAINING_FRAMEWORK_CODE_CHECK", "1")
    (tmp_path / "config" / "naavik").mkdir(parents=True)
    shutil.copy(here, tmp_path / "config" / "naavik" / "hosts.yaml")
    monkeypatch.setenv("XDG_CONFIG_HOME", str(tmp_path / "config"))
    root = project(tmp_path)
    token = new_token()
    client = TestClient(create_app(BridgeSettings(repository=root), token=token, port=PORT),
                        base_url=f"http://127.0.0.1:{PORT}")
    client.headers.update({"Authorization": f"Bearer {token}", "Origin": f"http://127.0.0.1:{PORT}"})
    return client, root


def launch_request(api, *overrides, **options) -> dict:
    read = api.get(f"/api/v1/configs/{BASE}").json()
    edit = {"base_file": read["path"], "overrides": list(overrides),
            "sources": [{"path": s["path"], "sha256": s["sha256"]} for s in read["sources"]]}
    return {"edit": edit, "host": "cluster", **options}


ITERATIONS = {"path": "session_config.max_iterations", "value": {"text": "2", "tag": "int"}}


def ended(api, operation: str, timeout: float = 120.0) -> dict:
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        body = api.get(f"/api/v1/operations/{operation}").json()
        if body["state"] != "running":
            return body
        time.sleep(0.1)
    raise AssertionError(f"operation {operation} still running after {timeout} s")


def test_an_edit_that_launches_says_what_launching_would_do(bridge, tmp_path):
    api, _ = bridge
    checked = api.post("/api/v1/configs/check", json=launch_request(api, ITERATIONS)).json()
    assert checked["problems"] == []
    assert "on cluster" in checked["would_do"] and any(
        item.startswith("run/base/000 (config ") for item in checked["would_do"])
    assert not (tmp_path / "here" / "batches").exists()


def test_an_edit_the_code_check_refuses_says_where(bridge, tmp_path):
    api, _ = bridge
    wrong = {"path": "role_bindings.model", "value": {"text": "integration_ddp_modell", "tag": "str"}}
    checked = api.post("/api/v1/configs/check", json=launch_request(api, wrong)).json()
    assert checked["would_do"] == [] and checked["problems"]
    assert any("run/base/000" in problem["message"] for problem in checked["problems"])


def test_an_edit_whose_base_changed_since_it_was_read_is_a_conflict(bridge):
    api, root = bridge
    request = launch_request(api, ITERATIONS)
    (root / BASE).write_text((root / BASE).read_text() + "# changed\n")
    checked = api.post("/api/v1/configs/check", json=request).json()
    assert [problem["kind"] for problem in checked["problems"]] == ["conflict"]
    assert checked["problems"][0]["location"]["file"] == BASE
    response = api.post("/api/v1/operations/launch/prepare", json=request)
    assert (response.status_code, response.json()["code"]) == (409, "conflict")


def test_an_edit_is_launched_as_an_operation_and_its_mission_runs(bridge, tmp_path):
    api, _ = bridge
    prepared = api.post("/api/v1/operations/launch/prepare",
                        json=launch_request(api, ITERATIONS, note="from the bridge"))
    assert prepared.status_code == 200, prepared.text
    summary = prepared.json()["summary"]
    assert summary["kind"] == "launch" and summary["host"] == "cluster"
    assert summary["experiment"] == "run/base/000" and summary["mission"] is None
    started = api.post("/api/v1/operations/launch", json={"prepared": prepared.json()["prepared"]})
    done = ended(api, started.json()["operation"])
    assert done["state"] == "succeeded", done["error"]
    result = done["result"]
    assert result["kind"] == "launch" and result["submitted"] and result["status"] == "submitted"
    batch_dir = next((tmp_path / "here" / "batches").rglob(f"{result['mission']}"))
    receipt = json.loads((batch_dir / "receipt.json").read_text())
    assert receipt["description"] == "from the bridge"
    config = (batch_dir / "tasks" / "run" / "base" / "000" / "config.yaml").read_text()
    assert "max_iterations: 2" in config
    events = api.get(f"/api/v1/operations/{done['operation']}/events", params={"follow": False}).text
    assert "environment: " in events


def test_a_launch_prepared_before_its_session_changed_launches_nothing(bridge, tmp_path):
    api, root = bridge
    prepared = api.post("/api/v1/operations/launch/prepare", json=launch_request(api, ITERATIONS)).json()
    (root / BASE).write_text((root / BASE).read_text().replace("rng_seed: 17", "rng_seed: 18"))
    subprocess.run(["git", "-c", "user.email=t@t", "-c", "user.name=t", "commit", "-qam", "seed"],
                   cwd=root, check=True)
    started = api.post("/api/v1/operations/launch", json={"prepared": prepared["prepared"]}).json()
    done = ended(api, started["operation"])
    assert done["state"] == "failed" and done["error"]["code"] == "plan_changed", done["error"]
    assert "now also: run/base/000 (config " in done["error"]["message"]
    assert not (tmp_path / "here" / "batches").exists()


def test_launch_preview_uses_whole_and_selective_draft_includes(bridge):
    api, root = bridge
    (root / "whole.yaml").write_text("timer: {call_every: 4}\n")
    (root / "selective.yaml").write_text("data_recorder: {scalars: {call_every: 3}}\nnot_registered: {}\n")
    request = launch_request(api, ITERATIONS, code_from="working_tree")
    request["edit"]["includes"] = ["whole.yaml", {"file": "selective.yaml", "components": ["data_recorder"]}]
    draft = api.post("/api/v1/configs/check", json=request)
    explicit = api.post("/api/v1/configs/check", json=launch_request(api, ITERATIONS,
        {"path": "timer", "value_yaml": "{call_every: 4}"},
        {"path": "data_recorder", "value_yaml": "{scalars: {call_every: 3}}"},
        code_from="working_tree",
    ))

    assert draft.status_code == explicit.status_code == 200
    assert draft.json()["problems"] == explicit.json()["problems"] == []
    assert [step for step in draft.json()["would_do"] if step.startswith("run/")] == [
        step for step in explicit.json()["would_do"] if step.startswith("run/")]


def test_a_session_whose_role_bindings_come_from_a_shared_file_does_not_launch(bridge):
    api, root = bridge
    (root / "whole.yaml").write_text("timer: {call_every: 4}\nrole_bindings: {clock: timer}\n")
    request = launch_request(api, ITERATIONS, code_from="working_tree")

    request["edit"]["includes"] = ["whole.yaml"]
    refused = api.post("/api/v1/configs/check", json=request).json()
    request["edit"]["includes"] = [{"file": "whole.yaml", "components": ["timer"]}]
    launchable = api.post("/api/v1/configs/check", json=request).json()

    assert refused["would_do"] == []
    assert any("whole.yaml sets role_bindings" in problem["message"] for problem in refused["problems"])
    assert launchable["problems"] == [] and launchable["would_do"]


def test_a_session_whose_settings_come_from_a_shared_file_does_not_launch(bridge):
    api, root = bridge
    (root / "shared-components").mkdir(exist_ok=True)
    (root / "shared-components/common.yaml").write_text("session_config: {max_iterations: 3}\n")
    base = root / BASE
    written = yaml.safe_load(base.read_text())
    written["sessions"][0]["includes"] = ["../../shared-components/common.yaml"]
    base.write_text(yaml.safe_dump(written))
    subprocess.run(["git", "-C", str(root), "add", "-A"], check=True)
    subprocess.run(["git", "-C", str(root), "commit", "-qm", "shared settings"], check=True)

    checked = api.post("/api/v1/configs/check", json=launch_request(api, ITERATIONS)).json()
    prepared = api.post("/api/v1/operations/launch/prepare", json=launch_request(api, ITERATIONS))

    assert checked["would_do"] == []
    assert any("common.yaml sets session_config" in problem["message"] for problem in checked["problems"])
    assert prepared.status_code >= 400
