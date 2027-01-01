"""A chosen subset of a sweep's combinations in a browser, end to end (the
Playwright flow `bridge-ui/e2e/selection-rules.spec.ts` against the real
`naavik bridge`): the mission file it leaves runs what was ticked.

Skipped as `test_bridge_e2e` is (the UI not built, or Playwright not installed)."""

import os
import shutil
import subprocess

import pytest
import yaml

pytest.importorskip("fastapi")

from naavik.launcher.config.schema import PROJECT_FILE  # noqa: E402
from naavik.launcher.config.selection_rules import vary_combinations  # noqa: E402
from tests.bridge.test_bridge_e2e import pytestmark, run_flows  # noqa: F401,E402 (the same skips)
from tests.bridge.test_bridge_launch import BASE  # noqa: E402
from tests.hpc.test_end_to_end import environment, session  # noqa: F401,E402 (fixture)
from tests.launcher.test_from_mission import trained_and_analysis_repo  # noqa: E402
from tests.launcher.test_host_end_to_end import here, launch, record, wait_for  # noqa: F401,E402 (fixture)
from tests.launcher.test_launch_session import RESOURCES, project  # noqa: E402

LR, SEED = "optimizer:optimizer.kwargs.lr", "session_config.rng_seed"
SWEEP = "missions/sweep.yaml"


SHOTS = {"SCREENSHOTS": os.environ["SCREENSHOTS"]} if "SCREENSHOTS" in os.environ else {}


@pytest.fixture
def hosts_file(tmp_path, here, monkeypatch):  # noqa: F811
    """The local host's hosts file, where the bridge reads it too."""
    monkeypatch.setenv("TRAINING_FRAMEWORK_CODE_CHECK", "1")
    (tmp_path / "config" / "naavik").mkdir(parents=True)
    shutil.copy(here, tmp_path / "config" / "naavik" / "hosts.yaml")
    monkeypatch.setenv("XDG_CONFIG_HOME", str(tmp_path / "config"))
    return here


def committed(root) -> None:
    for argv in (["add", "-A"], ["commit", "-qm", "the files"]):
        subprocess.run(["git", "-c", "user.email=t@t", "-c", "user.name=t", *argv], cwd=root, check=True)


def test_the_combinations_that_run_are_chosen_in_a_browser(tmp_path, hosts_file):
    root = project(tmp_path)
    (root / "missions").mkdir(exist_ok=True)
    (root / SWEEP).write_text("# which learning rate\n" + yaml.safe_dump({
        "format_version": 1, "name": "sweep", "project_file": PROJECT_FILE, "base": {"config_file": BASE},
        "jobs": {"probes": {"per_experiment": RESOURCES, "recipes": [{
            "name": "rates",
            "vary": [{"component": "optimizer", "path": "optimizer.kwargs.lr", "values": [0.1, 0.01, 0.001]},
                     {"path": SEED, "values": [1, 2, 3]}],
            "selection_rules": {"skip_combinations_with": [{LR: 0.001}]}}]}}}, sort_keys=False))
    committed(root)

    run_flows(root, "selection-rules.spec.ts", MISSION_FILE=SWEEP, **SHOTS)

    text = (root / SWEEP).read_text()
    assert text.startswith("# which learning rate\n")
    (recipe,) = yaml.safe_load(text)["jobs"]["probes"]["recipes"]
    found = vary_combinations(recipe["vary"], recipe["selection_rules"], most=10)
    assert (found.running, found.total, found.problems) == (2, 6, ())
    assert recipe["selection_rules"] == {
        "select_only_with": [{LR: 0.1, SEED: 2}, {LR: 0.01, SEED: 3}]}


def test_an_analysis_leaves_out_a_combination_unticked_in_its_launch_box(tmp_path, hosts_file, capsys):
    root = trained_and_analysis_repo(tmp_path)
    (root / PROJECT_FILE).write_text(yaml.safe_dump({
        "code": {"framework": "dependency", "paths": ["."]},
        "run_defaults": {"resources": {"walltime": "00:30:00", "cpus": 2, "memory": "4G"}}}))
    committed(root)
    folder, receipt = launch(root, hosts_file, capsys)
    wait_for(lambda: all(record(folder, name) for name in ("cpu/seeds/000", "cpu/seeds/001")), "the training records")

    run_flows(root, "selection-rules.spec.ts", TRAINED=receipt["batch_id"], **SHOTS)
