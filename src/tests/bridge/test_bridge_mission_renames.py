"""Renaming a mission through the bridge (`/mission-renames`): its `name:`
changes; its file follows only when it was named after the mission."""

from __future__ import annotations

import pytest
import yaml

from tests.bridge.conftest import PORT

SESSION = ("session_config: {rng_seed: 0, sessions_dir: runs, max_iterations: 2, device: cpu, "
           "components_package: naavik.components.builtin}\n")
RECIPES = "jobs:\n  j:\n    recipes:\n      - config_file: configs/a.yaml\n"
#: An analysis mission's file is named by when it was made, never after its mission.
ANALYSIS = "missions/launch-analysis/probe-sweep-1-20261226T055053Z.yaml"


@pytest.fixture
def api(api):
    """The bridge's client, its changes coming from the bridge's own page."""
    api.headers["Origin"] = f"http://127.0.0.1:{PORT}"
    return api


@pytest.fixture
def repository(bridge_repository):
    root = bridge_repository
    (root / "naavik-project.yaml").write_text("code: {}\n")
    for name, text in {"configs/a.yaml": SESSION, "missions/sweep.yaml": "name: sweep\n" + RECIPES,
                       ANALYSIS: "name: probe\n" + RECIPES}.items():
        (root / name).parent.mkdir(parents=True, exist_ok=True)
        (root / name).write_text(text)
    return root


def name_of(repository, path):
    return yaml.safe_load((repository / path).read_text())["name"]


def test_a_mission_whose_file_has_a_name_of_its_own_is_renamed_and_its_file_keeps_its_name(api, repository):
    rename = {"path": ANALYSIS, "name": "probe_heads"}

    plan = api.post("/api/v1/mission-renames/plan", json=rename).json()

    assert plan["movable"] and plan["moves"] == []
    assert plan["mission_names"] == [{"file": ANALYSIS, "old": "probe", "new": "probe_heads"}]
    assert name_of(repository, ANALYSIS) == "probe"

    renamed = api.post("/api/v1/mission-renames", json=rename)

    assert renamed.status_code == 201, renamed.text
    assert renamed.json()["version"] is not None
    assert name_of(repository, ANALYSIS) == "probe_heads"
    # What the control room calls it everywhere: the name its file gives itself.
    files = {file["path"]: file for file in api.get("/api/v1/config-graph").json()["files"]}
    assert files[ANALYSIS]["declared_name"] == "probe_heads"
    # The rest of the file is as it was.
    assert yaml.safe_load((repository / ANALYSIS).read_text())["jobs"] == yaml.safe_load(RECIPES)["jobs"]


def test_a_mission_named_as_its_file_takes_its_file_along(api, repository):
    renamed = api.post("/api/v1/mission-renames", json={"path": "missions/sweep.yaml", "name": "grid"})

    assert renamed.status_code == 201, renamed.text
    assert renamed.json()["moves"] == [{"source": "missions/sweep.yaml", "destination": "missions/grid.yaml"}]
    assert not (repository / "missions/sweep.yaml").exists()
    assert name_of(repository, "missions/grid.yaml") == "grid"


def test_a_mission_keeps_its_file_when_the_new_name_is_taken_as_a_file(api, repository):
    (repository / "missions/grid.yaml").write_text("name: other\n" + RECIPES)

    renamed = api.post("/api/v1/mission-renames", json={"path": "missions/sweep.yaml", "name": "grid"})

    assert renamed.status_code == 201, renamed.text
    assert renamed.json()["moves"] == []
    assert name_of(repository, "missions/sweep.yaml") == "grid"
    assert name_of(repository, "missions/grid.yaml") == "other"


@pytest.mark.parametrize("rename, why", [
    ({"path": ANALYSIS, "name": "probe"}, "called probe already"),
    ({"path": ANALYSIS, "name": "two words"}, "letters, digits"),
    ({"path": "configs/a.yaml", "name": "probe"}, "only a mission file's mission is renamed"),
])
def test_a_rename_that_cannot_be_done_says_why_and_writes_nothing(api, repository, rename, why):
    before = {path: (repository / path).read_text() for path in (ANALYSIS, "configs/a.yaml")}

    plan = api.post("/api/v1/mission-renames/plan", json=rename).json()
    refused = api.post("/api/v1/mission-renames", json=rename)

    assert not plan["movable"] and why in plan["problems"][0]["message"]
    assert refused.status_code >= 400
    assert before == {path: (repository / path).read_text() for path in before}
