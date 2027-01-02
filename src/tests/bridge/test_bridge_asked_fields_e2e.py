"""In a browser: a mapping (of one class, of one of two, of any keys), a list and a choice a session file leaves to its
launch are given in their own fields, in the mission builder and in the launch box, and the run is given them."""

from __future__ import annotations

import shutil

import pytest
import yaml

pytest.importorskip("fastapi")

from tests.bridge.test_bridge_asked_fields import add_headed  # noqa: E402
from tests.bridge.test_bridge_e2e import pytestmark, run_flows  # noqa: E402,F401 (pytestmark: skipped alike)
from tests.bridge.test_bridge_launch import BASE  # noqa: E402
from tests.hpc.test_end_to_end import environment, session  # noqa: E402,F401 (fixture)
from tests.launcher.test_host_end_to_end import here  # noqa: E402,F401 (fixture)
from tests.launcher.test_launch_session import project  # noqa: E402
from naavik.session.ask_at_launch import ASK_AT_LAUNCH  # noqa: E402


def test_asked_mappings_lists_and_choices_are_given_in_their_fields(tmp_path, here, monkeypatch):  # noqa: F811
    monkeypatch.setenv("TRAINING_FRAMEWORK_CODE_CHECK", "1")
    (tmp_path / "config" / "naavik").mkdir(parents=True)
    shutil.copy(here, tmp_path / "config" / "naavik" / "hosts.yaml")
    monkeypatch.setenv("XDG_CONFIG_HOME", str(tmp_path / "config"))
    root = project(tmp_path)
    add_headed(root, head=ASK_AT_LAUNCH, sizes=ASK_AT_LAUNCH, kind=ASK_AT_LAUNCH,
               shape=ASK_AT_LAUNCH, extra=ASK_AT_LAUNCH)
    run_flows(root, "asked-fields.spec.ts", SESSION_FILE=BASE)

    [launched] = (tmp_path / "here" / "batches").rglob("run/*/000/config.yaml")
    given = yaml.safe_load(launched.read_text())["sessions"][0]["resources"]["headed"]
    assert given == {"head": {"width": 8}, "sizes": [4, 5], "kind": "wide", "shape": {"radius": 2.5},
                     "extra": {"depth": [1, 2]}}
