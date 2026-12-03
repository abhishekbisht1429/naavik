"""A mission's runs over the API."""

import pytest

pytest.importorskip("fastapi")

from tests.hpc.test_end_to_end import environment  # noqa: F401,E402 (fixture)
from tests.launcher.test_host_end_to_end import here  # noqa: F401,E402 (fixture)
from tests.launcher.test_mission_runs import EARLIER, mission, registry  # noqa: F401,E402 (fixtures)


def test_a_missions_runs_are_listed_shown_and_compared(mission, api):  # noqa: F811
    batch_dir, receipt = mission
    base = f"/api/v1/missions/{receipt['batch_id']}/runs"
    listed = api.get(base).json()
    ids = [item["run_id"] for item in listed["items"]]
    assert len(ids) == 2 and listed["where"].endswith("run_records") and listed["problems"] == []
    shown = api.get(f"{base}/{ids[0][:-2]}").json()
    assert shown["summary"]["run_id"] == ids[0] and shown["config"]
    assert api.get(f"{base}/{ids[0]}/diff/{ids[1]}").json()["config"]
    assert api.get(f"{base}/{EARLIER}").status_code == 404
    assert api.get("/api/v1/runs").json()["items"] == []
    hours = api.get(f"/api/v1/missions/{receipt['batch_id']}/gpu-hours").json()
    assert hours["experiments_with_runs"] == 2


def test_a_mission_not_launched_here_with_the_registry_off_is_not_found(api, monkeypatch):
    monkeypatch.setenv("TRAINING_FRAMEWORK_RUNS", "off")
    assert api.get("/api/v1/missions/train-20261129T090000Z-0123456789ab/runs").status_code == 404
