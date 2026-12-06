"""The Bridge hands named downloads to setup after launch confirmation."""

import json
import subprocess
from pathlib import Path

import yaml

from tests.bridge.test_bridge_launch import BASE, ITERATIONS, bridge, ended, launch_request  # noqa: F401
from tests.hpc.test_end_to_end import environment  # noqa: F401
from tests.launcher.test_host_end_to_end import here, record, wait_for  # noqa: F401


def test_a_named_download_runs_once_on_the_host_and_is_reused(bridge, tmp_path):
    api, repository = bridge
    destination = tmp_path / "remote-data"
    host_file = tmp_path / "config/naavik/hosts.yaml"
    hosts = yaml.safe_load(host_file.read_text())
    entry = hosts["profiles"]["cluster"]
    del entry["roots"]["data"]
    entry["datasets"] = {
        "examples": {"download_on_host": {"root": str(destination), "runs_on": "login_node"}},
    }
    host_file.write_text(yaml.safe_dump(hosts))
    config = yaml.safe_load((repository / BASE).read_text())
    config["sessions"][0]["fake_data"] = {"root": "${dataset:examples}"}
    (repository / BASE).write_text(yaml.safe_dump(config))
    components = repository / "my_project/components.py"
    components.write_text(components.read_text() + "\nfrom tests.data import data_components\n")
    subprocess.run(["git", "-c", "user.email=t@t", "-c", "user.name=t", "commit", "-qam", "name download input"],
                   cwd=repository, check=True, capture_output=True)

    request = launch_request(api, ITERATIONS)
    for reuse in (False, True):
        prepared = api.post("/api/v1/operations/launch/prepare", json=request)
        assert prepared.status_code == 200, prepared.text
        review = prepared.json()
        assert review["summary"]["uploads"] is None
        assert "job fetch-examples-0" in review["summary"]["would_do"]
        if not reuse:
            assert not destination.exists()
        started = api.post("/api/v1/operations/launch", json={"prepared": review["prepared"]})
        assert started.status_code == 202, started.text
        done = ended(api, started.json()["operation"])
        assert done["state"] == "succeeded", done["error"]
        mission = tmp_path / "here" / "batches" / done["result"]["mission"]
        task = "run/base/000"
        wait_for(lambda: record(mission, task), "the experiment record")
        assert record(mission, task)["exit_status"] == 0
        receipt = json.loads((mission / "receipt.json").read_text())
        if reuse:
            assert receipt["nodes"]["fetch-examples-0"]["status"] == "already ready"
        else:
            step = json.loads(Path(mission, "nodes", "fetch-examples-0", "record.json").read_text())
            assert step["status"] == "prepared"
        assert (destination / "data.bin").read_text() == "x"
        assert len((destination.parent / "fetches").read_text().splitlines()) == 1
