"""A fine-tune's checkpoint chosen in a browser, end to end: a training
launch on a local host, a fine-tuning session importing its model, the
import's checkpoint chosen from that launch on the session canvas (the
Playwright flow `bridge-ui/e2e/checkpoint-picker.spec.ts` against the real
`naavik bridge`), and the session launched: its run starts from that
checkpoint, which its plan records, and its receipt names the launch it
was trained from.

Skipped as `test_bridge_e2e` is (the UI not built, or Playwright not
installed)."""

import json
import shutil
import subprocess
from pathlib import Path

import pytest
import yaml

pytest.importorskip("fastapi")

from naavik.cli import main as naavik_cli  # noqa: E402
from naavik.launcher.config.schema import PROJECT_FILE  # noqa: E402
from tests.bridge.test_bridge_e2e import pytestmark, run_flows  # noqa: F401,E402 (the same skips)
from tests.hpc.test_end_to_end import environment, session  # noqa: F401,E402 (fixture)
from tests.launcher.test_from_mission import trained_and_analysis_repo  # noqa: E402
from tests.launcher.test_host_end_to_end import here, launch, record, wait_for  # noqa: F401,E402 (fixture)

FINE_TUNE = "configs/fine_tune.yaml"


def commit(root: Path, message: str) -> None:
    subprocess.run(["git", "add", "-A"], cwd=root, check=True)
    subprocess.run(["git", "-c", "user.email=t@t", "-c", "user.name=t", "commit", "-qm", message], cwd=root, check=True)


def test_an_imports_checkpoint_is_chosen_in_a_browser_and_the_fine_tune_starts_from_it(tmp_path, here, monkeypatch,  # noqa: F811
                                                                                       capsys):
    monkeypatch.setenv("TRAINING_FRAMEWORK_CODE_CHECK", "1")
    (tmp_path / "config" / "naavik").mkdir(parents=True)
    shutil.copy(here, tmp_path / "config" / "naavik" / "hosts.yaml")
    monkeypatch.setenv("XDG_CONFIG_HOME", str(tmp_path / "config"))
    root = trained_and_analysis_repo(tmp_path)
    (root / PROJECT_FILE).write_text(yaml.safe_dump({
        "code": {"framework": "dependency", "paths": ["."]},
        "run_defaults": {"resources": {"walltime": "00:30:00", "cpus": 2, "memory": "4G"}}}))
    fine_tune = session(max_iterations=2)
    fine_tune["import_components"] = {"integration_ddp_model": {"checkpoint": "unset"}}
    (root / FINE_TUNE).write_text(yaml.safe_dump({"sessions": [fine_tune]}))
    commit(root, "project file and fine-tune")
    train_dir, trained = launch(root, here, capsys)
    wait_for(lambda: record(train_dir, "cpu/seeds/000"), "the training's record")
    assert record(train_dir, "cpu/seeds/000")["exit_status"] == 0

    run_flows(root, "checkpoint-picker.spec.ts", MISSION=trained["batch_id"], SESSION_FILE=FINE_TUNE)
    reference = f"launch:{trained['batch_id']}/cpu/seeds/000@2"
    # The editor writes a file of one session as that session (no `sessions:` list).
    saved = yaml.safe_load((root / FINE_TUNE).read_text())
    (written,) = saved["sessions"] if "sessions" in saved else [saved]
    assert written["import_components"]["integration_ddp_model"]["checkpoint"] == reference

    commit(root, "the checkpoint chosen")
    capsys.readouterr()
    assert naavik_cli(["launch", "--session", str(root / FINE_TUNE), "--targets", str(here), "--yes"]) == 0
    batch_dir = Path(capsys.readouterr().out.split("submitted: ")[1].splitlines()[0])
    (task,) = json.loads((batch_dir / "plan.json").read_text())["tasks"]
    (taken,) = task["checkpoints"]
    assert (taken["reference"], taken["mission"], taken["experiment"], taken["iteration"]) == (
        reference, trained["batch_id"], "cpu/seeds/000", 2)
    assert json.loads((batch_dir / "receipt.json").read_text())["trained_from"] == [trained["batch_id"]]
    wait_for(lambda: record(batch_dir, task["name"]), "the fine-tune's record")
    assert record(batch_dir, task["name"])["exit_status"] == 0, record(batch_dir, task["name"])
