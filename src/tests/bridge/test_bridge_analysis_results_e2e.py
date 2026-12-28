"""The results of a sweep's analyses, in a browser: a training launch (two learning rates, two seeds,
checkpoints at 2 and 4) and an analysis mission over all of its checkpoints, run for real, then the
flows of its results (`bridge-ui/e2e/analysis-results.spec.ts`: the results address of its one analysis
launch leads to that launch's own page, where they are) against the real bridge -- the tree of
the runs analysed, a quantity through training, its numbers and a number's side panel, and one value
against another.

Skipped when the UI is not built or Playwright is not installed, as the other browser flows are."""

import shutil

import pytest
import yaml

pytest.importorskip("fastapi")

from naavik.bridge import web  # noqa: E402
from tests.bridge.test_bridge_e2e import UI, run_flows  # noqa: E402
from tests.hpc.batch_repo import make_repo  # noqa: E402
from tests.hpc.test_end_to_end import COMPONENTS, environment, session  # noqa: F401,E402 (fixture)
from tests.launcher.test_from_mission import analysis_mission, commit  # noqa: E402
from tests.launcher.test_host_end_to_end import here, launch, record  # noqa: F401,E402 (fixture)
from tests.presentation.test_analyses_of_real_launches import PROBE, analysed_by, wait  # noqa: E402
from tests.test_utils import ANALYSIS_BATCHES_SOURCE, analysis_batches  # noqa: E402

pytestmark = [
    pytest.mark.skipif(not web.built(), reason=f"the UI is not built: {web.BUILD_COMMAND}"),
    pytest.mark.skipif(not (UI / "node_modules" / "@playwright" / "test").is_dir(),
                       reason="Playwright is not installed: cd bridge-ui && npm ci"),
]

ANALYSIS_FILE = "configs/analysis.yaml"


def test_a_sweeps_analyses_are_shown_on_the_results_page_in_a_browser(tmp_path, here, monkeypatch, capsys):  # noqa: F811
    (tmp_path / "config" / "naavik").mkdir(parents=True)
    shutil.copy(here, tmp_path / "config" / "naavik" / "hosts.yaml")
    monkeypatch.setenv("XDG_CONFIG_HOME", str(tmp_path / "config"))
    training = session(max_iterations=4)
    training["checkpointer"] = {"checkpoint_every": 2}
    analysis = {"session_type": "analysis",
                "session_config": {"rng_seed": 0, "sessions_dir": "./runs", "device": "cpu",
                                   "components_package": "my_project.components", "show_execution_graph": False},
                "trained_model": {"model_checkpoint_path": "unset"},
                # An analysis takes no run length: its iterations are its data's batches.
                **analysis_batches(3, register=False),
                "probe": {},
                "data_recorder": {"scalars": {"call_every": 1, "values": {
                    "weight": {"key": "weight", "combine": "mean"}, "acc": {"key": "accuracy", "weight": "size"},
                    "size": "size", "norm": {"key": "norms", "family": "layer", "combine": "mean"}}}}}
    train_mission = {
        "format_version": 1, "name": "train",
        "code": {"framework_from": "installed", "python_paths": ["."]},
        "base": {"config_file": "configs/train.yaml", "engine_options": ["--process_timeout_on_join", "30"]},
        "jobs": {"cpu": {"per_experiment": {"walltime": "00:30:00", "cpus": 2, "memory": "4G"},
                         "max_parallel_experiments": 4,
                         "recipes": [{"name": "sweep", "vary": [
                             {"path": "optimizer.optimizer.kwargs.lr", "values": [0.05, 0.2]},
                             {"path": "session_config.rng_seed", "values": [1, 2]}]}]}},
    }
    root = make_repo(tmp_path, manifest=train_mission, config={"sessions": [training]}, requirements=None,
                     extra_files={"my_project/components.py": COMPONENTS.read_text() + PROBE + ANALYSIS_BATCHES_SOURCE,
                                  ANALYSIS_FILE: yaml.safe_dump({"sessions": [analysis]})})
    train_dir, train_receipt = launch(root, here, capsys)
    trained = [f"cpu/sweep/00{index}" for index in range(4)]
    wait(lambda: all(record(train_dir, name) for name in trained), "the training records")
    assert all(record(train_dir, name)["exit_status"] == 0 for name in trained)
    mission = analysis_mission(train_receipt["batch_id"], checkpoint="all")
    mission["jobs"]["eval"]["max_parallel_experiments"] = 4
    commit(root, "missions/eval.yaml", mission)
    analysed_by(root, here, capsys)

    run_flows(root, "analysis-results.spec.ts", MISSION=train_receipt["batch_id"], SESSION_FILE=ANALYSIS_FILE)
