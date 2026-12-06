"""Project preparations run through the Bridge launch and setup flow."""

import json
import subprocess

import yaml

from naavik.launcher.config.schema import PROJECT_FILE
from tests.bridge.test_bridge_launch import BASE, ITERATIONS, bridge, ended, launch_request  # noqa: F401
from tests.hpc.test_end_to_end import environment  # noqa: F401
from tests.launcher.test_host_end_to_end import here, record, wait_for  # noqa: F401


def test_a_project_recipe_runs_after_launch_confirmation_and_is_reused(bridge, tmp_path):
    api, repository = bridge
    destination = tmp_path / "remote-data"
    hosts_file = tmp_path / "config/naavik/hosts.yaml"
    hosts = yaml.safe_load(hosts_file.read_text())
    entry = hosts["profiles"]["cluster"]
    del entry["roots"]["data"]
    entry["datasets"] = {"examples": {"prepare_on_host": {
        "root": str(destination), "recipe": "build_examples", "runs_on": "login_node",
    }}}
    hosts_file.write_text(yaml.safe_dump(hosts))
    config_file = repository / BASE
    config = yaml.safe_load(config_file.read_text())
    config["sessions"][0]["fake_data"] = {"root": "${dataset:examples}"}
    config_file.write_text(yaml.safe_dump(config))
    components = repository / "my_project/components.py"
    components.write_text(components.read_text() + "\nfrom tests.data import data_components\n")
    project_file = repository / PROJECT_FILE
    project = yaml.safe_load(project_file.read_text())
    script = (
        "from pathlib import Path; import sys; root = Path(sys.argv[1]); root.mkdir(parents=True); "
        "(root / 'data.bin').write_text('example')"
    )
    project["dataset_preparations"] = {
        "build_examples": {"command": ["python", "-c", script, "{path}"], "content_version": "1"},
    }
    project_file.write_text(yaml.safe_dump(project))
    subprocess.run(["git", "-c", "user.email=t@t", "-c", "user.name=t", "commit", "-qam", "name preparation"],
                   cwd=repository, check=True, capture_output=True)

    request = launch_request(api, ITERATIONS)
    step = "prepare-examples-0"
    for reused in (False, True):
        prepared = api.post("/api/v1/operations/launch/prepare", json=request)
        assert prepared.status_code == 200, prepared.text
        review = prepared.json()
        assert review["summary"]["uploads"] is None
        assert f"job {step}" in review["summary"]["would_do"]
        if not reused:
            assert not destination.exists()
        launch = api.post("/api/v1/operations/launch", json={"prepared": review["prepared"]})
        assert launch.status_code == 202, launch.text
        done = ended(api, launch.json()["operation"])
        assert done["state"] == "succeeded", done["error"]
        mission = tmp_path / "here" / "batches" / done["result"]["mission"]
        task = "run/base/000"
        wait_for(lambda: record(mission, task), "the experiment record")
        assert record(mission, task)["exit_status"] == 0
        receipt = json.loads((mission / "receipt.json").read_text())
        if reused:
            assert receipt["nodes"][step]["status"] == "already ready"
        else:
            step_record = json.loads((mission / "nodes" / step / "record.json").read_text())
            assert step_record["status"] == "prepared"
        assert (destination / "data.bin").read_text() == "example"
