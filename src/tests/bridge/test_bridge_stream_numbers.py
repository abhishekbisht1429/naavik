"""A number JSON cannot hold (NaN, infinity: a loss gone NaN) is streamed as
its name ("NaN", "Infinity", "-Infinity"), so a browser reads the message and
the events after it, and tells a value gone NaN from one not recorded (null)."""

import json
import math

import pytest

pytest.importorskip("fastapi")

from tests.bridge.test_bridge_streams import experiment_path, session  # noqa: F401,E402 (fixture)
from tests.hpc.fake_cluster import fake_cluster  # noqa: F401,E402 (fixture)
from tests.launcher.test_local_target import launched  # noqa: F401,E402 (fixture)
from naavik.components.builtin.observability import SessionMetrics  # noqa: E402


def strict(text: str):
    """JSON as a browser reads it: NaN and Infinity refused."""
    def refuse(constant):
        raise ValueError(f"{constant} is not JSON")
    return json.loads(text, parse_constant=refuse)


def test_a_number_json_cannot_hold_is_streamed_as_its_name_and_the_stream_goes_on(launched, api, session):
    batch_dir, *_ = launched
    session.emit(SessionMetrics(iteration=5, loss=math.nan, grad_norm=math.inf, values={"accuracy": -math.inf}))
    session.emit(SessionMetrics(iteration=6, loss=0.5))       # no grad norm reported: null, not a number's name
    session.flush()
    with api.stream("GET", experiment_path(batch_dir, "events"), params={"follow": False}) as response:
        text = response.read().decode()
    found = [strict(line[len("data: "):]) for line in text.splitlines() if line.startswith("data: ")]
    metrics = [event["data"] for data in found for event in data.get("events", [])
               if event["type"] == "session.metrics"]
    assert [item["iteration"] for item in metrics] == [5, 6]
    assert (metrics[0]["loss"], metrics[0]["grad_norm"], metrics[0]["values"]) == ("NaN", "Infinity", {"accuracy": "-Infinity"})
    assert (metrics[1]["loss"], metrics[1]["grad_norm"]) == (0.5, None)
