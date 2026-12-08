"""Launch states over the API: a listing shows each launch as last observed
(`observed_at` says when) without asking its host; what a live listing or a
launch's page found is what the next listing shows."""

import pytest

pytest.importorskip("fastapi")

from tests.bridge.test_bridge_missions import hosts  # noqa: F401,E402 (fixture)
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
