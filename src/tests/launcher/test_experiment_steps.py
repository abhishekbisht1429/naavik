"""An experiment's page says which steps it runs after, with their records
and logs."""

import json

import pytest

from tests.bridge.conftest import api, bridge_repository  # noqa: F401 (fixtures)
from tests.bridge.test_bridge_missions import EXPERIMENT, hosts  # noqa: F401 (fixture)
from tests.hpc.fake_cluster import fake_cluster  # noqa: F401 (fixture)
from tests.launcher.test_local_target import launched  # noqa: F401 (fixture)


@pytest.fixture
def steps(hosts, api, tmp_path):  # noqa: F811
    """The steps of the experiment, its receipt's nodes first changed."""
    batch_dir, *_ = hosts
    path = tmp_path / "state" / "naavik" / "submissions" / f"{batch_dir.name}.json"

    def read(change=lambda nodes: None):
        receipt = json.loads(path.read_text())
        change(receipt["nodes"])
        path.write_text(json.dumps(receipt))
        return api.get(f"/api/v1/missions/{batch_dir.name}/experiments/{EXPERIMENT}").json()["steps"]
    return read


def test_a_step_built_on_the_login_node_has_its_record_and_log(steps):
    (setup,) = steps()
    assert (setup["step"]["name"], setup["step"]["state"], setup["log"]) == ("setup", "built", "logs/setup/login.out")
    assert setup["record"]["status"] == "built"


def test_steps_come_in_the_order_they_run_each_once(steps):
    def change(nodes):
        job = {"status": "submitted", "cancel": None}
        nodes["prepare-a"] = {**job, "job_ref": "1", "depends_on": ["prepare-b", "setup"]}
        nodes["prepare-b"] = {**job, "job_ref": "2", "depends_on": ["setup"]}
        nodes["prepare-other"] = {**job, "job_ref": "3", "depends_on": ["setup"]}
        nodes["group-probes"]["depends_on"] = ["prepare-a", "setup"]

    found = steps(change)
    assert [item["step"]["name"] for item in found] == ["setup", "prepare-b", "prepare-a"]
    assert [item["log"] for item in found] == ["logs/setup/login.out", "logs/prepare-b/2.out", "logs/prepare-a/1.out"]
    assert found[1]["record"] is None


def test_a_receipt_that_names_no_dependencies_has_no_steps(steps):
    def change(nodes):
        for node in nodes.values():
            node.pop("depends_on", None)

    assert steps(change) == []


def test_a_receipt_whose_dependencies_run_in_a_circle_is_read(steps):
    def change(nodes):
        nodes["setup"]["depends_on"] = ["group-probes", "setup", "gone"]

    assert [item["step"]["name"] for item in steps(change)] == ["setup"]
