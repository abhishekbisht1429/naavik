"""Launch states over the API: a listing shows each launch as last observed
(`observed_at` says when) without asking its host; what a live listing or a
launch's page found is what the next listing shows. The bridge's observer asks
the hosts while its stream is read, and says on it which launches each was
asked about."""

import time

import pytest

pytest.importorskip("fastapi")

from tests.bridge.test_bridge_missions import hosts  # noqa: F401,E402 (fixture)
from tests.bridge.test_bridge_streams import messages, read  # noqa: E402
from tests.hpc.fake_cluster import fake_cluster  # noqa: F401,E402 (fixture)
from tests.launcher.test_local_target import launched  # noqa: F401,E402 (fixture)


def listed(api) -> dict:
    (item,) = api.get("/api/v1/missions").json()["items"]
    return item


def test_a_launch_never_observed_is_listed_without_a_state(hosts, api):  # noqa: F811
    item = listed(api)
    assert (item["observed_at"], item["now"], item["experiment_states"]) == (None, None, None)


def test_a_listing_shows_what_the_last_live_listing_found(hosts, api):  # noqa: F811
    (live,) = api.get("/api/v1/missions", params={"live": True}).json()["items"]

    item = listed(api)

    # What it found: the launch's state, or (this host's queue cannot be read here) why not.
    assert live["now"] or live["problem"]
    assert (item["now"], item["state"], item["experiment_states"], item["problem"]) == \
        (live["now"], live["state"], live["experiment_states"], live["problem"])
    assert (item["observed_at"] is None) == (live["observed_at"] is None)


def test_a_launchs_page_keeps_what_its_host_said(hosts, api):  # noqa: F811
    batch_dir, *_ = hosts
    page = api.get(f"/api/v1/missions/{batch_dir.name}")
    assert page.status_code == 200

    item = listed(api)

    assert item["observed_at"] is not None and item["now"]


def test_a_listing_says_whether_a_launchs_state_is_final(hosts, api):  # noqa: F811
    assert listed(api)["state_is_final"] is False
    (live,) = api.get("/api/v1/missions", params={"live": True}).json()["items"]
    assert live["state_is_final"] in (True, False)
    assert listed(api)["state_is_final"] == live["state_is_final"]


def test_the_launch_states_stream_says_when_a_host_was_asked_about_which_launches(hosts, api):  # noqa: F811
    batch_dir, *_ = hosts
    # Reading it starts the bridge asking; each read goes on from where the last ended.
    found, resume = read(api, "/api/v1/launch-states/events"), None
    deadline = time.monotonic() + 30
    while not said(found) and time.monotonic() < deadline:
        resume = found[-1][0] if found else resume
        time.sleep(0.1)
        with api.stream("GET", "/api/v1/launch-states/events", params={"follow": False},
                        headers={"Last-Event-ID": resume} if resume else {}) as response:
            found = messages(response.read().decode())

    (first, *_) = said(found)
    assert first["data"]["missions"] == [batch_dir.name] and first["data"]["host"]


def said(found) -> list[dict]:
    return [event for _, kind, data in found if kind == "events" for event in data["events"]
            if event["type"] == "launch.states_observed"]
