"""The config file graph the bridge serves says the name each mission file
gives itself (`declared_name`), as the mission's page and its launches do."""

import pytest

pytest.importorskip("fastapi")

from tests.bridge.test_bridge_sessions import api, repository  # noqa: F401,E402 (fixtures)


def test_each_mission_file_says_its_own_name(api, repository):
    (repository / "missions" / "named_after_a_session.yaml").write_text(
        "name: dct_region_loss\njobs:\n  short:\n    recipes:\n      - {config_file: configs/a.yaml}\n")

    response = api.get("/api/v1/config-graph")

    assert response.status_code == 200, response.text
    names = {item["path"]: item["declared_name"] for item in response.json()["files"]}
    assert names["missions/named_after_a_session.yaml"] == "dct_region_loss"
    assert names["missions/sweep.yaml"] is None            # it gives none
    assert names["configs/a.yaml"] is None and names["naavik-project.yaml"] is None

