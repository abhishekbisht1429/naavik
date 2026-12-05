"""A mission's setup progress over the bridge: each setup step's stages, what a
login-node step did with the jobs held for it, and the step's own events."""

import pytest

pytest.importorskip("fastapi")

from tests.bridge.test_bridge_missions import hosts  # noqa: F401,E402 (fixture)
from tests.bridge.test_bridge_streams import read, types_of  # noqa: E402
from tests.hpc.fake_cluster import fake_cluster  # noqa: F401,E402 (fixture)
from tests.launcher.test_local_target import launched  # noqa: F401,E402 (fixture)
from naavik.launcher.services.step_progress import step_stages  # noqa: E402


def test_the_setup_stages_and_release_come_only_when_asked(hosts, api):
    batch_dir, *_ = hosts
    plain = api.get(f"/api/v1/missions/{batch_dir.name}").json()
    assert plain["setup_stages"] == {} and plain["setup_releases"] == {}

    body = api.get(f"/api/v1/missions/{batch_dir.name}", params={"setup_stages": True}).json()
    stages = body["setup_stages"]["setup"]
    planned = [stage.value for stage, _ in step_stages("setup")]
    assert [stage["stage"] for stage in stages] == [stage for stage in planned if stage in
                                                     {found["stage"] for found in stages}]
    assert stages and all(stage["state"] == "done" and stage["label"] for stage in stages)

    released = body["setup_releases"]["setup"]
    assert released["action"] == "release" and released["at"]
    assert released["jobs"] and all(job["ok"] for job in released["jobs"])


def test_a_setup_steps_own_events_are_streamed_from_its_host(hosts, api):
    batch_dir, *_ = hosts
    found = [kind for kind in types_of(read(api, f"/api/v1/missions/{batch_dir.name}/steps/setup/events"))
             if kind.startswith("step.")]
    assert found[0] == "step.started" and "step.stage_started" in found
    assert found.index("step.finished") < found.index("step.released")


def test_a_step_that_is_not_a_setup_step_has_no_events_to_stream(hosts, api):
    batch_dir, *_ = hosts
    for step in ("nowhere", "probes"):
        assert api.get(f"/api/v1/missions/{batch_dir.name}/steps/{step}/events",
                       params={"follow": False}).status_code == 404
