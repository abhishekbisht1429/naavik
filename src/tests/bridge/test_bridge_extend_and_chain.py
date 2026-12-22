"""Extending a mission's finished experiments through the bridge (the
`extend` operation, as `naavik extend`), and what a mission runs after and
what runs after it (`GET /missions/{m}/chain`)."""

import pytest

pytest.importorskip("fastapi")

from tests.bridge.test_bridge_launch import bridge, ended  # noqa: F401,E402 (fixture)
from tests.hpc.test_end_to_end import environment, session  # noqa: F401,E402 (fixture)
from tests.launcher.test_host_end_to_end import here, launch, record, repo, wait_for  # noqa: F401,E402 (fixture)
from tests.launcher.test_mission_chaining import after  # noqa: E402
from tests.launcher.test_mission_extend import NAMES, finished_mission, left_the_queue  # noqa: E402

MORE = "session_config.max_iterations=80"


def test_an_extension_is_shown_then_submitted_as_its_attempt(tmp_path, bridge, here, capsys):
    api, _ = bridge
    batch_dir, mission = finished_mission(tmp_path / "extended", here, capsys)

    none = api.post("/api/v1/operations/extend/prepare", json={"mission": mission, "overrides": []})
    assert none.status_code == 422
    malformed = api.post("/api/v1/operations/extend/prepare", json={"mission": mission, "overrides": ["max_iterations"]})
    assert malformed.status_code >= 400 and "'max_iterations' is not PATH=VALUE" in malformed.text

    prepared = api.post("/api/v1/operations/extend/prepare",
                        json={"mission": mission, "overrides": [MORE], "experiments": [NAMES[0]]})
    assert prepared.status_code == 200, prepared.text
    summary = prepared.json()["summary"]
    assert (summary["kind"], summary["mission"], summary["attempt"], summary["overrides"]) == ("extend", mission, 2, [MORE])
    assert [(item["task"], item["iteration"]) for item in summary["chosen"]] == [(NAMES[0], 40)]

    started = api.post("/api/v1/operations/extend", json={"prepared": prepared.json()["prepared"]})
    assert started.status_code == 202, started.text
    done = ended(api, started.json()["operation"])
    assert done["state"] == "succeeded", done
    assert done["result"] == {"kind": "extend", "attempt": 2, "experiments": [NAMES[0]], "overrides": [MORE]}
    wait_for(lambda: (record(batch_dir, NAMES[0]) or {}).get("attempt") == 2
             and "exit_status" in record(batch_dir, NAMES[0]), "attempt 2's record")
    assert record(batch_dir, NAMES[0])["extended_with"] == [MORE]
    wait_for(lambda: left_the_queue(mission), "attempt 2 to end")


def test_a_missions_chain_names_what_it_runs_after_and_what_runs_after_it(tmp_path, bridge, here, capsys):
    api, _ = bridge
    _, first = launch(repo(tmp_path / "first", session(max_iterations=40), [1]), here, capsys)
    _, second = launch(after(repo(tmp_path / "second", session(), [1]), first["batch_id"]), here, capsys)

    chain = api.get(f"/api/v1/missions/{first['batch_id']}/chain")
    assert chain.status_code == 200, chain.text
    assert chain.json() == {"mission": first["batch_id"], "after": [], "runs_after_it": [second["batch_id"]]}
    chain = api.get(f"/api/v1/missions/{second['batch_id']}/chain").json()
    assert chain["after"] == second["after"] and chain["runs_after_it"] == []
    assert api.get("/api/v1/missions/nope-20261129T090000Z-0123456789ab/chain").status_code == 404
