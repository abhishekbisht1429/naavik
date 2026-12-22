"""Annotations and failure triage from the bridge, as `naavik annotate`,
`naavik annotations` and `naavik failures` change and read them."""

import pytest

pytest.importorskip("fastapi")

from tests.bridge.test_bridge_launch import bridge  # noqa: F401,E402 (fixture)
from tests.hpc.test_end_to_end import environment, session  # noqa: F401,E402 (fixture)
from tests.launcher.test_host_end_to_end import here, launch, record, repo, wait_for  # noqa: F401,E402 (fixture)
from naavik.cli import main as naavik_cli  # noqa: E402

MISSION = "train-20261129T090000Z-0123456789ab"


def test_annotations_are_changed_and_listed_as_the_command_line_does(bridge, capsys):
    api, _ = bridge
    for change in ({"kind": "star"}, {"kind": "tag", "value": "baseline"},
                   {"kind": "note", "value": "lr too high"}):
        answered = api.post("/api/v1/annotations", json={"target": {"mission": MISSION}, **change})
        assert answered.status_code == 200, answered.text
    assert answered.json() == {"target": {"mission": MISSION, "experiment": None, "run": None}, "starred": True,
                               "tags": ["baseline"], "note": "lr too high", "changed": answered.json()["changed"]}
    experiment = {"mission": MISSION, "experiment": "run/seeds/001"}
    api.post("/api/v1/annotations", json={"target": experiment, "kind": "tag", "value": "diverged"})
    assert naavik_cli(["annotate", MISSION, "--untag", "baseline"]) == 0        # the CLI writes the same store

    items = api.get("/api/v1/annotations").json()["items"]
    assert [(item["target"]["experiment"], item["tags"]) for item in items] == [(None, []), ("run/seeds/001", ["diverged"])]
    assert [item["target"]["experiment"] for item in api.get("/api/v1/annotations", params={"starred": True}).json()["items"]] == [None]
    assert len(api.get("/api/v1/annotations", params={"tag": "diverged"}).json()["items"]) == 1
    api.post("/api/v1/annotations", json={"target": {"mission": MISSION}, "kind": "note", "present": False})
    assert api.get("/api/v1/annotations").json()["items"][0]["note"] is None

    for body in ({"target": {"mission": "arch"}, "kind": "star"},
                 {"target": {}, "kind": "star"},
                 {"target": {"mission": MISSION}, "kind": "tag", "value": " x "}):
        refused = api.post("/api/v1/annotations", json=body)
        assert (refused.status_code, refused.json()["code"]) == (400, "failed"), refused.text
    assert api.post("/api/v1/annotations", json={"target": {"mission": MISSION}, "kind": "colour"}).status_code == 422


def test_a_missions_failures_are_grouped(tmp_path, bridge, here, capsys):
    api, _ = bridge
    config = session()
    config["integration_dataset"] = {"dataset_size": "four"}
    batch_dir, receipt = launch(repo(tmp_path / "failing", config, [1, 2]), here, capsys)
    wait_for(lambda: all(record(batch_dir, f"cpu/seeds/00{index}") for index in (0, 1)), "both records")
    found = api.get(f"/api/v1/missions/{receipt['batch_id']}/failures")
    assert found.status_code == 200, found.text
    (group,) = found.json()["groups"]
    assert group["signature"].startswith("ValueError: invalid literal for int()")
    assert [item["experiment"] for item in group["experiments"]] == ["cpu/seeds/000", "cpu/seeds/001"]
    assert all("Traceback" in item["error"] for item in group["experiments"])
