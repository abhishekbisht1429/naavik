"""A new mission drafted from a session file, for the builder: its one job
is `job_0` (the mission the session launched by itself makes keeps `run`)."""

import pytest

pytest.importorskip("fastapi")

from tests.bridge.test_bridge_sessions import api, repository  # noqa: F401,E402 (fixtures)


def test_a_new_mission_drafted_from_a_session_file_starts_with_job_0(api, repository):
    response = api.get("/api/v1/mission-draft/configs/a.yaml")

    assert response.status_code == 200, response.text
    assert list(response.json()["jobs"]) == ["job_0"]
