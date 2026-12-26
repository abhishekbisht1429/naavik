"""The overview asked of what targets name (experiments, launches, tags) in place of a mission file's launches:
the Comparisons page's view of them (`comparison.overview`, `/missions/overview?target=`)."""

from __future__ import annotations

from types import SimpleNamespace

import pytest

from naavik.comparison.overview import mission_overview, numbered
from naavik.launcher.services.batches import load_receipts
from tests.comparison.launches import launched, recipe
from tests.comparison.test_mission_overview import LR, experiments, fetch


def test_an_overview_of_chosen_experiments_places_those_alone(tmp_path):
    launch = launched(tmp_path, recipe("sweep", overrides=[], vary=[{**LR, "values": [0.001, 0.003, 0.0003]}]))
    fetched = tmp_path / "fetched"
    fetch(fetched, launch, {f"probes/sweep/00{at}": {"acc": [(0, value)]} for at, value in enumerate([0.5, 0.7, 0.9])})
    views = load_receipts(launch.receipts)
    every = experiments(launch)

    whole = mission_overview(views, fetched=str(fetched))
    chosen = mission_overview(views, fetched=str(fetched), only=every[:2])

    assert sorted(each for item in whole.graph.nodes for each in item.experiments) == sorted(every)
    assert sorted(each for item in chosen.graph.nodes for each in item.experiments) == sorted(every[:2])
    assert chosen.launches[0].experiments == tuple(every[:2]) and chosen.launches[0].file == "batch.yaml"
    assert sorted(chosen.runs) == sorted(every[:2])                      # the third's run is not read
    # The best is among those chosen: the third, the best of all, is not one of them.
    best = chosen.graph.nodes[chosen.scored.best]
    assert best.experiments == (every[1],)
    assert whole.graph.nodes[whole.scored.best].experiments == (every[2],)


def test_launches_of_one_file_keep_its_numbers_and_those_of_several_are_numbered_among_themselves():
    def view(launch, file, number):
        return SimpleNamespace(batch_id=launch, repository="/repo", listed_file=file, number=number)

    assert numbered([view("a", "sweep.yaml", 3), view("b", "sweep.yaml", 7)]) == {"a": 3, "b": 7}
    assert numbered([view("a", "sweep.yaml", 3), view("b", "ablation.yaml", 3)]) == {"a": 1, "b": 2}


@pytest.fixture
def bridge(tmp_path, monkeypatch):
    """(the API of a bridge on a repository with one launch of three experiments read here, the launch)."""
    pytest.importorskip("fastapi")
    from fastapi.testclient import TestClient

    from naavik.bridge.api import BridgeSettings, create_app
    from naavik.bridge.api.auth import new_token
    from naavik.launcher.services.receipt import default_receipts_dir
    from naavik.launcher.services.source_mission import FETCHED

    monkeypatch.setenv("XDG_STATE_HOME", str(tmp_path / "state"))
    launch = launched(tmp_path, recipe("sweep", overrides=[], vary=[{**LR, "values": [0.001, 0.003, 0.0003]}]),
                      receipts=default_receipts_dir())
    fetch(launch.root / FETCHED, launch, {f"probes/sweep/00{at}": {"acc": [(0, value)]}
                                          for at, value in enumerate([0.5, 0.7, 0.9])})
    token = new_token()
    api = TestClient(create_app(BridgeSettings(repository=launch.root), token=token, port=8790),
                     base_url="http://127.0.0.1:8790", headers={"Authorization": f"Bearer {token}"})
    return api, launch


def test_the_bridge_gives_the_overview_of_what_targets_name(bridge):
    api, launch = bridge
    every = experiments(launch)

    of_file = api.get("/api/v1/missions/overview", params={"file": "batch.yaml"}).json()
    of_launch = api.get("/api/v1/missions/overview", params={"target": [f"launch:{launch.launch}"]})
    assert of_launch.status_code == 200, of_launch.text
    of_launch = of_launch.json()
    assert of_file["file"] == "batch.yaml" and of_file["targets"] == []
    assert of_launch["file"] is None and of_launch["targets"] == [f"launch:{launch.launch}"]
    # A launch named is its file's launch: the same configurations, scores and links.
    for name in ("configurations", "links", "experiments", "best", "outcome", "facts"):
        assert of_launch[name] == of_file[name], name
    assert [item["file"] for item in of_launch["launches"]] == ["batch.yaml"]

    two = api.get("/api/v1/missions/overview", params={"target": every[:2], "metric": "acc:max"}).json()
    assert sorted(item["experiment"] for item in two["experiments"]) == sorted(every[:2])
    assert len(two["configurations"]) == 2 and two["launches"][0]["experiments"] == every[:2]
    assert two["configurations"][two["best"]]["experiments"] == [every[1]]


def test_the_bridge_gives_a_verdict_between_two_configurations_of_what_targets_name(bridge):
    api, launch = bridge
    asked = {"target": experiments(launch)[:2], "metric": "acc:max", "reading": "last"}
    overview = api.get("/api/v1/missions/overview", params=asked).json()
    keys = [configuration["key"] for configuration in overview["configurations"]]
    (link,) = overview["links"]

    answered = api.get("/api/v1/missions/overview/verdict", params={**asked, "a": keys[link["a"]], "b": keys[link["b"]]})

    assert answered.status_code == 200, answered.text
    assert answered.json()["verdict"] == link["verdict"] and answered.json()["difference"] == link["difference"]


def test_an_overview_is_asked_of_a_file_or_of_targets_never_both_or_neither(bridge):
    api, launch = bridge
    assert api.get("/api/v1/missions/overview").status_code == 422
    both = api.get("/api/v1/missions/overview", params={"file": "batch.yaml", "target": [f"launch:{launch.launch}"]})
    assert both.status_code == 422 and "one of them" in both.text
    unknown = api.get("/api/v1/missions/overview", params={"target": ["nothing-like-a-target!"]})
    assert 400 <= unknown.status_code < 500


# -- the sessions of what targets name (`/comparisons/summary?target=`) -----------------------


def test_targets_are_known_by_launch_a_launch_named_whole_whatever_else_names_some_of_it(tmp_path):
    from naavik.comparison.targets import chosen, session_globs

    first = launched(tmp_path, recipe("sweep", overrides=[], vary=[{**LR, "values": [0.001, 0.003]}]))
    second = launched(tmp_path, recipe("sweep", overrides=[], vary=[{**LR, "values": [0.0003]}]),
                      root=first.root, receipts=first.receipts, files={"notes.txt": "again"})
    one = experiments(first)[0]

    picked = chosen([one, f"launch:{second.launch}"], receipts_dir=first.receipts)
    assert picked.launches == (first.launch, second.launch)
    assert picked.picks == {first.launch: ("probes/sweep/000",)}
    # Read together, sessions are named after their launch: the pick's, and every one of the launch named whole.
    assert session_globs(picked, [first.launch, second.launch]) == [
        f"{first.launch}/probes/sweep/000", f"{first.launch}/probes/sweep/000/session_*", f"{second.launch}/*"]
    assert session_globs(picked, [first.launch]) == ["probes/sweep/000", "probes/sweep/000/session_*"]
    assert session_globs(picked, [second.launch]) == []                  # nothing of it is left out

    whole = chosen([one, first.launch], receipts_dir=first.receipts)
    assert whole.launches == (first.launch,) and not whole.picks


def test_the_bridge_summarizes_the_sessions_of_what_targets_name(bridge):
    api, launch = bridge
    every = experiments(launch)

    answered = api.get("/api/v1/comparisons/summary", params={"target": every[:2]})
    assert answered.status_code == 200, answered.text
    summary = answered.json()
    assert sorted(session["session_id"] for session in summary["sessions"]) == ["probes/sweep/000", "probes/sweep/001"]
    assert summary["not_here"] == [] and [source["mission"] for source in summary["sources"]] == [launch.launch]

    of_launch = api.get("/api/v1/comparisons/summary", params={"target": [f"launch:{launch.launch}"]}).json()
    by_mission = api.get("/api/v1/comparisons/summary", params={"mission": [launch.launch]}).json()
    assert of_launch["sessions"] == by_mission["sessions"] and len(of_launch["sessions"]) == 3


def test_a_launch_targets_name_that_is_not_here_is_named_not_refused_unless_none_is(bridge, tmp_path):
    from naavik.launcher.services.receipt import default_receipts_dir

    api, launch = bridge
    away = launched(tmp_path, recipe("sweep", overrides=[], vary=[{**LR, "values": [0.01]}]),
                    root=launch.root, receipts=default_receipts_dir(), files={"notes.txt": "elsewhere"})

    both = api.get("/api/v1/comparisons/summary", params={"target": [f"launch:{launch.launch}", f"launch:{away.launch}"]})
    assert both.status_code == 200, both.text
    assert both.json()["not_here"] == [away.launch]
    assert [source["mission"] for source in both.json()["sources"]] == [launch.launch]
    assert len(both.json()["sessions"]) == 3

    none = api.get("/api/v1/comparisons/summary", params={"target": [f"launch:{away.launch}"]})
    assert (none.status_code, none.json()["code"]) == (409, "not_fetched")
