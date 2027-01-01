"""In a browser: the launch box asks for every value a session file leaves to its launch, those in lists and under
unusual keys too, and the run is given each where it was asked."""

from __future__ import annotations

import shutil

import pytest
import yaml

pytest.importorskip("fastapi")

from tests.bridge.test_bridge_ask_at_launch import BASE, ask_inside  # noqa: E402
from tests.bridge.test_bridge_e2e import pytestmark, run_flows  # noqa: E402,F401 (pytestmark: skipped alike)
from tests.hpc.test_end_to_end import environment, session  # noqa: E402,F401 (fixture)
from tests.launcher.test_host_end_to_end import here  # noqa: E402,F401 (fixture)
from tests.launcher.test_launch_session import project  # noqa: E402


def test_values_asked_in_lists_and_under_any_key_are_given_in_the_launch_box(tmp_path, here, monkeypatch):  # noqa: F811
    monkeypatch.setenv("TRAINING_FRAMEWORK_CODE_CHECK", "1")
    (tmp_path / "config" / "naavik").mkdir(parents=True)
    shutil.copy(here, tmp_path / "config" / "naavik" / "hosts.yaml")
    monkeypatch.setenv("XDG_CONFIG_HOME", str(tmp_path / "config"))
    root = project(tmp_path)
    ask_inside(root)
    run_flows(root, "asked-at-launch.spec.ts", SESSION_FILE=BASE)

    [launched] = (tmp_path / "here" / "batches").rglob("run/*/000/config.yaml")
    given = yaml.safe_load(launched.read_text())["sessions"][0]["resources"]["asking"]
    assert given == {"optimizer": {"groups": {"lr": 1}}, "betas": [0.9, 2], "layers": {"block.0": 6}, "stages": {3: 7},
                     "steps": [{"size": 3, "crop": 4}, {"size": 5, "crop": 1}]}
