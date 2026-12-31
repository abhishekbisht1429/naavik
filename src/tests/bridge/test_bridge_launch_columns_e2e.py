"""Choosing among fine-tunes in a browser, end to end: a training launch of two learning rates and two weight decays on a
local host, a fine-tuning launch of a run from each of its four checkpoints, and, on the fine-tuning launch's page and
in the checkpoint dialog of a session file, which run started from which hyperparameters and how it scored (the
Playwright flow `bridge-ui/e2e/launch-columns.spec.ts` against the real `naavik bridge`).

Skipped as `test_bridge_e2e` is (the UI not built, or Playwright not installed)."""

import json
import os
import shutil
import subprocess
from pathlib import Path

import pytest
import yaml

pytest.importorskip("fastapi")

from naavik.cli import main as naavik_cli  # noqa: E402
from tests.bridge.test_bridge_e2e import pytestmark, run_flows  # noqa: F401,E402 (the same skips)
from tests.hpc.test_end_to_end import environment, session  # noqa: F401,E402 (fixture)
from tests.launcher.test_from_mission import trained_and_analysis_repo  # noqa: E402
from tests.launcher.test_host_end_to_end import here, record, wait_for  # noqa: F401,E402 (fixture)
from tests.reporting.helpers import write_attempt  # noqa: E402

LR = {"component": "optimizer", "path": "optimizer.kwargs.lr"}
WEIGHT_DECAY = {"component": "optimizer", "path": "optimizer.kwargs.weight_decay"}
NEXT = "configs/next.yaml"
#: How well each fine-tune does, in its launch's order: the third best.
ACCURACY = [0.612, 0.655, 0.781, 0.703]


def mission(name: str, config: str, vary: list[dict]) -> str:
    return yaml.safe_dump({
        "format_version": 1, "name": name, "code": {"framework_from": "installed", "python_paths": ["."]},
        "base": {"config_file": config, "engine_options": ["--process_timeout_on_join", "30"]},
        "jobs": {"default": {"per_experiment": {"walltime": "00:30:00", "cpus": 1, "memory": "2G"},
                             "max_parallel_experiments": 4, "recipes": [{"name": "sweep", "vary": vary}]}}})


def importing(checkpoint: str) -> dict:
    made = session(max_iterations=4)
    made["checkpointer"] = {"checkpoint_every": 2}
    made["import_components"] = {"integration_ddp_model": {"checkpoint": checkpoint}}
    return {"sessions": [made]}


def launched(root: Path, relative: str, targets, capsys) -> tuple[Path, str]:
    """`relative` launched and run to its end: its folder and its id."""
    capsys.readouterr()
    assert naavik_cli(["launch", str(root / relative), "--targets", str(targets), "--yes"]) == 0
    folder = Path(capsys.readouterr().out.split("submitted: ")[1].splitlines()[0])
    for at in range(4):
        wait_for(lambda name=f"default/sweep/00{at}": record(folder, name), f"the record of run {at}")
        assert record(folder, f"default/sweep/00{at}")["exit_status"] == 0
    return folder, json.loads((folder / "receipt.json").read_text())["batch_id"]


def test_a_fine_tune_is_chosen_by_the_hyperparameters_it_started_from_and_its_score(tmp_path, here, monkeypatch,  # noqa: F811
                                                                                    capsys):
    monkeypatch.setenv("TRAINING_FRAMEWORK_CODE_CHECK", "1")
    (tmp_path / "config" / "naavik").mkdir(parents=True)
    shutil.copy(here, tmp_path / "config" / "naavik" / "hosts.yaml")
    monkeypatch.setenv("XDG_CONFIG_HOME", str(tmp_path / "config"))
    root = trained_and_analysis_repo(tmp_path)

    def commit(files: dict[str, str]) -> None:
        for relative, text in files.items():
            (root / relative).write_text(text)
        for argv in (["add", "-A"], ["commit", "-qm", "later"]):
            subprocess.run(["git", "-c", "user.email=t@t", "-c", "user.name=t", *argv], cwd=root, check=True)

    commit({"pretraining.yaml": mission("pretraining_using_dct_loss", "configs/train.yaml", [
        {**LR, "values": [0.1, 0.01]}, {**WEIGHT_DECAY, "values": [0.0, 0.05]}])})
    _, trained = launched(root, "pretraining.yaml", here, capsys)
    commit({"configs/tune.yaml": yaml.safe_dump(importing("unset")), NEXT: yaml.safe_dump(importing("unset")),
            "tuning.yaml": mission("finetuning", "configs/tune.yaml", [
                {"path": "import_components.integration_ddp_model.checkpoint",
                 "values": [f"launch:{trained}/default/sweep/00{at}@4" for at in range(4)]}])})
    folder, tuned = launched(root, "tuning.yaml", here, capsys)
    for at, accuracy in enumerate(ACCURACY):
        (made,) = (folder / "tasks" / f"default/sweep/00{at}" / "sessions").iterdir()
        write_attempt(made, {"validation/accuracy": [(2, accuracy - 0.1), (4, accuracy)],
                             "validation/loss": [(2, 1.4 - accuracy), (4, 1.2 - accuracy)]})

    shots = {"SCREENSHOTS": os.environ["SCREENSHOTS"]} if "SCREENSHOTS" in os.environ else {}
    run_flows(root, "launch-columns.spec.ts", MISSION=tuned, TRAINED=trained, SESSION_FILE=NEXT, **shots)
