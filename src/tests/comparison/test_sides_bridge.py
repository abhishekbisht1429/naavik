"""The bridge gives sides compared (`/comparisons/sides`): what was picked, how each side and the baseline are
related, what differs with the graph node that sets each value, and how the side did."""

from __future__ import annotations

import pytest

from tests.comparison.launches import launched
from tests.comparison.test_sides import changed, name, rate, sweep, wrote


@pytest.fixture
def bridge(tmp_path, monkeypatch):
    """(the API of a bridge on a repository with two launches of one mission file read here, the second running
    longer and doing better, and a session file nobody ran; the launches)."""
    pytest.importorskip("fastapi")
    from fastapi.testclient import TestClient

    from naavik.bridge.api import BridgeSettings, create_app
    from naavik.bridge.api.auth import new_token
    from naavik.launcher.actions.experiments import fetch_destination
    from naavik.launcher.services.receipt import default_receipts_dir

    monkeypatch.setenv("XDG_STATE_HOME", str(tmp_path / "state"))
    short = launched(tmp_path, sweep(), receipts=default_receipts_dir(),
                     files={"configs/quick.yaml": changed(max_iterations=7)})
    long = launched(tmp_path, sweep(overrides=[{"path": "session_config.max_iterations", "value": 30}]),
                    root=short.root, receipts=default_receipts_dir(), files={"notes.txt": "longer"})
    fetched = fetch_destination(short.root)
    wrote(fetched, short, [0.60, 0.62, 0.70, 0.72, 0.80, 0.82])
    wrote(fetched, long, [0.65, 0.67, 0.75, 0.77, 0.85, 0.87])
    token = new_token()
    api = TestClient(create_app(BridgeSettings(repository=short.root), token=token, port=8791),
                     base_url="http://127.0.0.1:8791", headers={"Authorization": f"Bearer {token}"})
    return api, short, long


def sides(api, *asked: str, **more):
    answered = api.get("/api/v1/comparisons/sides", params={"side": list(asked), "metric": "val/acc:max",
                                                            "reading": "last", **more})
    assert answered.status_code == 200, answered.text
    return answered.json()


def test_the_bridge_gives_two_launches_pair_by_pair_with_what_sets_each_value(bridge):
    api, short, long = bridge

    found = sides(api, f"short=launch:{short.launch}", f"long=launch:{long.launch}")

    assert (found["outcome"]["tag"], found["baseline"]) == ("val/acc", 0)
    assert [(side["name"], side["shape"], len(side["cells"]), side["picks"][0]["kind"]) for side in found["sides"]] == [
        ("short", "set", 3, "launch"), ("long", "set", 3, "launch")]
    none, against = found["against"]
    assert none is None
    assert (against["related"]["kind"], against["related"]["shared"][0], against["reading"]) == (
        "side_by_side", "file:batch.yaml", "matched")
    pairs = against["matched"]
    assert [found["facts"][index]["address"] for index in pairs["facts"]] == ["session_config.max_iterations"]
    assert (len(pairs["pairs"]), pairs["ahead"], pairs["clear"], pairs["behind"]) == (3, 3, 3, 0)
    assert pairs["gain"] == pytest.approx(0.05)
    assert {verdict["verdict"] for verdict in pairs["verdicts"]} == {"better"}
    by_address = {found["facts"][item["fact"]]["address"]: item for item in found["differences"]}
    length = by_address["session_config.max_iterations"]
    assert length["kind"] == "between"
    assert [[(value["value"], value["node"], value["origin"]["kind"]) for value in side] for side in length["values"]] == [
        [(10, "file:configs/train.yaml", "session")], [(30, "file:batch.yaml", "override")]]
    assert by_address["optimizer: optimizer.kwargs.lr"]["kind"] == "inside"
    # A cell names its configuration as the overview of the same targets does.
    overview = api.get("/api/v1/missions/overview", params={
        "target": [f"launch:{short.launch}", f"launch:{long.launch}"], "metric": "val/acc:max", "reading": "last"}).json()
    assert {cell["configuration"] for cell in found["cells"]} == {each["key"] for each in overview["configurations"]
                                                                  if each["experiments"]}


def test_the_bridge_reads_a_run_where_it_sits_and_no_further_than_a_step(bridge):
    api, short, _ = bridge

    found = sides(api, f"all=launch:{short.launch}", f"middle={','.join(rate(short, 1))}", step=20)

    whole, part = found["sides"]
    assert (len(whole["experiments"]), whole["elsewhere"], part["experiments"]) == (4, list(rate(short, 1)), list(rate(short, 1)))
    against = found["against"][1]
    assert (against["related"]["kind"], against["reading"], found["upto"]) == ("under", "within", 20)
    sits = against["within"]
    assert (sits["part"], sits["rest"], sits["place"], sits["of"], sits["ahead"], sits["clear"], sits["behind"]) == (
        part["cells"][0], whole["cells"], 2, 2, 1, 1, 1)
    assert sits["changed"] is None and len(sits["nearest"]) == 2


def test_the_bridge_compares_session_files_whether_anything_ran_them(bridge):
    api, short, _ = bridge

    found = sides(api, "ran=file:configs/train.yaml", "quick=file:configs/quick.yaml", baseline="quick")

    ran, quick = found["sides"]
    assert (found["baseline"], ran["picks"][0]["kind"], quick["shape"], len(ran["experiments"])) == (1, "session_file", "no_runs", 12)
    against, none = found["against"]
    assert none is None and (against["reading"], against["verdict"], against["reason"]) == (
        "unread", None, "nothing was run from quick")
    assert against["related"]["shared"] == ["file:configs/data.yaml"]
    start = found["starts"][quick["files"][0]]
    assert (start["session_file"], start["commit"]) == ("configs/quick.yaml", None)
    by_address = {found["facts"][item["fact"]]["address"]: item for item in found["differences"]}
    assert [value["value"] for value in by_address["session_config.max_iterations"]["values"][1]] == [7]


@pytest.mark.parametrize("asked, status, said", [
    ({"side": ["broken"]}, 400, "a side is NAME=TARGET"),
    ({"side": ["a=file:configs/none.yaml"]}, 400, "names no config file"),
    ({"side": ["a=file:batch.yaml"], "baseline": "b"}, 400, "the baseline is one of the sides"),
    ({"side": ["a=file:batch.yaml"], "reading": "median"}, 422, "median"),
    ({}, 422, "side"),
])
def test_the_bridge_refuses_sides_it_cannot_read_with_the_reason(bridge, asked, status, said):
    api, _, _ = bridge

    answered = api.get("/api/v1/comparisons/sides", params=asked)

    assert answered.status_code == status, answered.text
    assert said in answered.text


def test_the_bridge_says_who_agrees_and_takes_the_sides_in_a_body_too(bridge):
    api, short, long = bridge
    asked = [f"short=launch:{short.launch}", f"long=launch:{long.launch}", "quick=file:configs/quick.yaml"]

    found = sides(api, *asked)
    posted = api.post("/api/v1/comparisons/sides", json={"side": asked, "metric": "val/acc:max", "reading": "last"},
                      headers={"Origin": "http://127.0.0.1:8791"})

    assert posted.status_code == 200, posted.text
    assert posted.json() == found
    (steps,) = [item for item in found["differences"]
                if found["facts"][item["fact"]]["address"].endswith("max_iterations")]
    # Each of the three runs as long as it does: nobody agrees.
    assert steps["groups"] == [[0], [1], [2]] and steps["lacking"] == []
    assert {item["component"]: item["groups"] for item in found["components"]}[None] == [[0], [1], [2]]


def test_the_bridge_compares_two_launches_mission_files_as_plans(bridge):
    api, short, long = bridge
    asked = {"side": [f"short=launch:{short.launch}", f"long=launch:{long.launch}", "now=file:batch.yaml",
                      "one=" + short.experiment(name(0))]}

    answered = api.post("/api/v1/comparisons/plans", json=asked, headers={"Origin": "http://127.0.0.1:8791"})

    assert answered.status_code == 200, answered.text
    found = answered.json()
    # Each launch's plan is its mission file as it ran it; the file picked is read as it is now (as last launched).
    assert found["read_from"] == [f"launch:{short.launch}", f"launch:{long.launch}", "file:batch.yaml", None]
    assert any(problem.startswith("one: no plan to compare") for problem in found["problems"])
    assert found["no_plan"][:3] == [None, None, None] and found["no_plan"][3].startswith("no plan to compare")
    lines = {tuple(line["path"]): line for line in found["lines"]}
    # A recipe is matched by its name, and what it overrides by the setting named: the long launch alone had it.
    (override,) = [path for path in lines if path[-2:] == ("session_config.max_iterations", "value")]
    assert override[-4:-2] == ("sweep", "overrides")
    assert [value["present"] for value in lines[override]["values"]] == [False, True, True, False]
    assert lines[override]["values"][1]["value"] == 30 and lines[override]["groups"] == [[0], [1, 2]]
    # What they vary is the same in all three plans.
    (rates,) = [path for path in lines if path[-3:-1] == ("vary", "optimizer: optimizer.kwargs.lr")]
    assert lines[rates]["groups"] == [[0, 1, 2]]


def test_the_bridge_gives_the_text_difference_of_what_two_launches_ran(bridge):
    api, short, long = bridge
    asked = {"left": f"launch:{short.launch}", "right": f"launch:{long.launch}"}

    answered = api.post("/api/v1/comparisons/text-difference", json=asked, headers={"Origin": "http://127.0.0.1:8791"})

    assert answered.status_code == 200, answered.text
    found = answered.json()
    # The mission file was edited between the two launches: the later one overrides how long it runs.
    assert not found["same"] and found["problems"] == []
    added = [line for line in found["difference"].splitlines() if line.startswith("+") and not line.startswith("+++")]
    assert any("max_iterations" in line for line in added)
    now = api.post("/api/v1/comparisons/text-difference", json={"left": asked["right"], "right": "file:batch.yaml"},
                   headers={"Origin": "http://127.0.0.1:8791"}).json()
    # The file as it is now is what the later launch ran.
    assert now["same"] and now["difference"] == ""
