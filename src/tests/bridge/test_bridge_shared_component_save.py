"""Saving an edit of a shared component, where a session using it does not
check for a reason of its own, and where a value of the component is left to
the launch (`ask_at_launch`): the first is saved when asked to (the session
is finished later, as a session's own edit is), the second checks."""

import textwrap

import pytest

pytest.importorskip("fastapi")

from tests.bridge.test_bridge_sessions import SETTINGS, api, change, repository  # noqa: F401,E402 (fixture)

FILE = "configs/common/checkpoints.yaml"
ASKED = {"text": "ask_at_launch", "tag": "str"}


def edit_of(api, instance="checkpointer", override=None) -> dict:
    started = api.get(f"/api/v1/configs/{FILE}").json()
    return {"instance": instance, "edit": {"base_file": FILE, "sources": started["sources"],
                                           "overrides": [override or change(20)["override"]]}}


def test_a_session_failing_for_a_reason_of_its_own_does_not_keep_a_shared_component_from_being_saved(api, repository):
    # b takes the component and has a problem that is not the component's.
    (repository / "configs" / "b.yaml").write_text(
        "includes: [common/checkpoints.yaml]\n" + SETTINGS + "timer: {call_every: never}\n")
    body = edit_of(api)
    planned = api.post("/api/v1/shared-component-edits/plan", json=body).json()
    assert (planned["saveable"], planned["writable"], planned["problems"]) == (False, True, [])
    assert [check["session"] for check in planned["checks"] if check["problems"]] == ["configs/b.yaml"]

    # Not unless asked to: the page that saves it says which sessions do not check.
    refused = api.post("/api/v1/shared-component-edits", json=body)
    assert refused.status_code >= 400 and "configs/b.yaml" in refused.text
    saved = api.post("/api/v1/shared-component-edits", json={**body, "allow_invalid_sessions": True})
    assert saved.status_code == 200, saved.text
    assert "checkpoint_every: 20" in (repository / FILE).read_text()


def test_a_component_that_does_not_check_itself_is_never_saved(api, repository):
    body = edit_of(api, override={"component": "checkpointer", "path": "checkpoint_every",
                                  "value": {"text": "often", "tag": "str"}})
    planned = api.post("/api/v1/shared-component-edits/plan", json=body).json()
    assert (planned["saveable"], planned["writable"]) == (False, False) and planned["problems"]
    refused = api.post("/api/v1/shared-component-edits", json={**body, "allow_invalid_sessions": True})
    assert refused.status_code >= 400, refused.text
    assert "checkpoint_every: 10" in (repository / FILE).read_text()


def test_a_value_of_a_shared_component_is_left_to_the_launch(api, repository):
    body = edit_of(api, override={"component": "checkpointer", "path": "checkpoint_every", "value": ASKED})
    planned = api.post("/api/v1/shared-component-edits/plan", json=body).json()
    assert planned["saveable"] and planned["problems"] == [], planned
    saved = api.post("/api/v1/shared-component-edits", json=body)
    assert saved.status_code == 200, saved.text
    assert "checkpoint_every: ask_at_launch" in (repository / FILE).read_text()
    # A component holding one takes an edit of another of its values too.
    again = edit_of(api, override={"component": "checkpointer", "path": "checkpoint_first",
                                   "value": {"text": "true", "tag": "bool"}})
    planned = api.post("/api/v1/shared-component-edits/plan", json=again).json()
    assert planned["saveable"] and "checkpoint_first: true" in planned["would_write"]["text"], planned


PACKAGE = "shared_probe_components"
COMPONENT = '''
from dataclasses import dataclass

from naavik.components import LifecycleHook, hook


@dataclass(frozen=True)
class PacerConfig:
    """The `shared_probe_pacer` config."""

    every: int = 1


@hook("shared_probe_pacer", session_type="analysis")
class Pacer(LifecycleHook):
    """A hook of the project's own, of analysis sessions."""

    config_schema = PacerConfig

    def __init__(self, config) -> None:
        pass
'''


def test_a_shared_component_is_checked_as_the_sessions_using_it_make_it(api, repository):
    # The project's own component, of analysis sessions: the session using it names its package. The
    # page asking knows neither (its request says a training session's, and no package).
    (repository / PACKAGE).mkdir()
    (repository / PACKAGE / "__init__.py").write_text(textwrap.dedent(COMPONENT))
    shared = "configs/common/pacer.yaml"
    (repository / shared).write_text("shared_probe_pacer:\n  every: 3\n")
    (repository / "configs" / "probe.yaml").write_text(
        "session_type: analysis\nincludes: [common/pacer.yaml]\n"
        f"session_config: {{rng_seed: 0, sessions_dir: runs, device: cpu, components_package: {PACKAGE}}}\n")
    started = api.get(f"/api/v1/configs/{shared}").json()
    body = {"instance": "shared_probe_pacer",
            "edit": {"base_file": shared, "sources": started["sources"],
                     "overrides": [{"component": "shared_probe_pacer", "path": "every",
                                    "value": {"text": "5", "tag": "int"}}]}}

    planned = api.post("/api/v1/shared-component-edits/plan", json=body).json()
    assert (planned.get("problems"), planned.get("writable")) == ([], True), planned
    saved = api.post("/api/v1/shared-component-edits", json={**body, "allow_invalid_sessions": True})
    assert saved.status_code == 200, saved.text
    assert "every: 5" in (repository / shared).read_text()

    # One no session uses yet is checked as the request says.
    alone = "shared-components/pacer.yaml"
    (repository / "shared-components").mkdir(exist_ok=True)
    (repository / alone).write_text("shared_probe_pacer:\n  every: 3\n")
    started = api.get(f"/api/v1/configs/{alone}").json()
    body = {**body, "edit": {**body["edit"], "base_file": alone, "sources": started["sources"]}}
    planned = api.post("/api/v1/shared-component-edits/plan", json=body).json()
    assert not planned["writable"] and "shared_probe_pacer" in planned["problems"][0]["message"], planned
    planned = api.post("/api/v1/shared-component-edits/plan",
                       json={**body, "session_type": "analysis", "components_package": PACKAGE}).json()
    assert planned["writable"], planned
