"""A session file that asks a value at launch (`ask_at_launch`), from the bridge: the file as written has no
problem and its places say which are asked; an edit launched with a place still asked is refused, naming the
place; an override of the edit answers it."""

import subprocess

import pytest
import yaml

pytest.importorskip("fastapi")

from tests.bridge.test_bridge_launch import BASE, ITERATIONS, bridge, launch_request  # noqa: F401,E402 (fixture)
from tests.hpc.test_end_to_end import environment, session  # noqa: F401,E402 (fixture)
from tests.launcher.test_host_end_to_end import here  # noqa: F401,E402 (fixture)
from naavik.session.ask_at_launch import ASK_AT_LAUNCH  # noqa: E402


@pytest.fixture
def asking(bridge):
    """The bridge, its session file leaving how long it runs to the launch."""
    api, root = bridge
    written = yaml.safe_load((root / BASE).read_text())
    written["sessions"][0]["session_config"]["max_iterations"] = ASK_AT_LAUNCH
    (root / BASE).write_text(yaml.safe_dump(written))
    for command in (["add", "-A"], ["-c", "user.email=t@t", "-c", "user.name=t", "commit", "-q", "-m", "asks"]):
        subprocess.run(["git", "-C", str(root), *command], check=True, capture_output=True)
    return api


def test_the_places_of_a_session_say_which_are_asked(asking):
    places = asking.get(f"/api/v1/session-addresses/{BASE}").json()["places"]
    assert [place["at"] for place in places if place["asked"]] == [["session_config", "max_iterations"]]


def test_the_file_as_written_has_no_problem(asking):
    read = asking.get(f"/api/v1/configs/{BASE}").json()
    assert read["problems"] == [] and read["launch_problems"] == []


def test_a_launch_with_a_place_still_asked_is_refused_naming_it(asking):
    checked = asking.post("/api/v1/configs/check", json=launch_request(asking)).json()
    assert checked["would_do"] == []
    assert any("session_config.max_iterations is asked at launch" in problem["message"]
               for problem in checked["problems"]), checked["problems"]


def test_an_override_of_the_launch_answers_it(asking):
    checked = asking.post("/api/v1/configs/check", json=launch_request(asking, ITERATIONS)).json()
    assert checked["problems"] == [] and checked["would_do"]


def test_the_canvas_of_a_file_that_asks_has_no_problem(asking):
    graph = asking.get(f"/api/v1/sessions/{BASE}/execution-graph")
    assert graph.status_code == 200, graph.text
    assert graph.json()["problems"] == [] and graph.json()["max_iterations"] is None
    assert [node["config_problem"] for node in graph.json()["nodes"] if node["config_problem"]] == []
