"""The control room end to end, in a browser: the real `naavik bridge`
serving the built UI, and the Playwright flows of `bridge-ui/e2e/` against
it -- a mission launched on a local host and followed to its experiment,
a session file edited, checked and launched there, and the sessions of
a mission compared with their curves.

Skipped when the UI is not built or Playwright is not installed
(`cd bridge-ui && npm ci && npm run build && npx playwright install
chromium`)."""

import os
import re
import shutil
import subprocess
import sys
from pathlib import Path

import pytest

pytest.importorskip("fastapi")

import naavik  # noqa: E402
from naavik import events  # noqa: E402
from naavik.bridge import web  # noqa: E402
from naavik.components.builtin.observability import SessionMetrics  # noqa: E402
from naavik.engine.session_events import SessionProgress  # noqa: E402
from naavik.launcher.actions.experiments import experiment_detail  # noqa: E402
from naavik.launcher.actions.hosts import HostSelection  # noqa: E402
from naavik.launcher.actions.reporting import OperationReporter  # noqa: E402
from naavik.session.session_events import SESSION_EVENTS_FILE  # noqa: E402
from tests.bridge.lab_page import build_lab  # noqa: E402
from tests.bridge.test_bridge_launch import BASE  # noqa: E402
from tests.bridge.test_bridge_missions import hosts  # noqa: F401,E402 (fixture)
from tests.bridge.test_bridge_operations import on_a_cluster  # noqa: F401,E402 (fixture)
from tests.bridge.test_bridge_hosts import busy_host  # noqa: F401,E402 (fixture)
from tests.hpc.fake_cluster import fake_cluster  # noqa: F401,E402 (fixture)
from tests.hpc.test_end_to_end import environment, session  # noqa: F401,E402 (fixture)
from tests.launcher.test_host_end_to_end import here  # noqa: F401,E402 (fixture)
from tests.launcher.test_launch_session import project  # noqa: E402
from tests.launcher.test_local_target import launched  # noqa: F401,E402 (fixture)
from tests.reporting.test_summarize_batch import batch, receipt, receipts  # noqa: F401,E402 (fixture)
from naavik.launcher.ports.targets import this_machine  # noqa: E402

UI = Path(__file__).resolve().parents[3] / "bridge-ui"
EXPERIMENT = "probes/frozen/001"

pytestmark = [
    pytest.mark.skipif(not web.built(), reason=f"the UI is not built: {web.BUILD_COMMAND}"),
    pytest.mark.skipif(not (UI / "node_modules" / "@playwright" / "test").is_dir(),
                       reason="Playwright is not installed: cd bridge-ui && npm ci"),
]


def write_what_the_experiment_did(batch_dir: Path) -> None:
    session = batch_dir / "tasks" / EXPERIMENT / "sessions" / "session_1"
    session.mkdir(parents=True)
    writer = events.EventWriter(events.FileStore(session / SESSION_EVENTS_FILE))
    writer.emit(SessionMetrics(iteration=10, max_iterations=100, loss=0.25, values={"acc": 0.9}))
    writer.emit(SessionProgress(iteration=12, per_second=4.0, stage="training"))
    writer.close()
    detail = experiment_detail(batch_dir.name, EXPERIMENT, receipts_dir=None,
                               selection=HostSelection(), report=OperationReporter())
    log = batch_dir / detail.attempts[-1].log
    log.parent.mkdir(parents=True, exist_ok=True)
    log.write_text("step 1\nhello from the experiment\n")
    config = batch_dir / "tasks" / EXPERIMENT / "config.yaml"
    config.write_text("# written by the end-to-end test\n" + config.read_text())


def run_flows(repository: Path, spec: str, **variables: str) -> None:
    """Start `naavik bridge` in `repository` and run the Playwright flows of
    `bridge-ui/e2e/<spec>` against it, `variables` in their environment."""
    source = os.path.dirname(os.path.dirname(naavik.__file__))
    environment = {**os.environ, "PYTHONPATH": os.pathsep.join(filter(None, [source, os.environ.get("PYTHONPATH")]))}
    bridge = subprocess.Popen([sys.executable, "-m", "naavik.cli", "bridge", "--port", "0", "--no-browser"],
                              cwd=repository, env=environment, stdout=subprocess.PIPE,
                              stderr=subprocess.PIPE, text=True)
    try:
        address = None
        for line in bridge.stdout:
            if found := re.search(r"http://127\.0\.0\.1:\d+/#token=\S+", line):
                address = found.group(0)
                break
        assert address, f"the bridge did not start: {bridge.stderr.read() if bridge.poll() is not None else ''}"
        flows = subprocess.run(["npx", "playwright", "test", f"e2e/{spec}"], cwd=UI, capture_output=True,
                               text=True, timeout=600,
                               env={**environment, "BRIDGE_URL": address, **variables})
        assert flows.returncode == 0, flows.stdout[-6000:] + flows.stderr[-3000:]
    finally:
        bridge.terminate()
        bridge.communicate(timeout=30)


def test_the_control_room_in_a_browser(hosts, bridge_repository):  # noqa: F811
    batch_dir, *_ = hosts
    write_what_the_experiment_did(batch_dir)
    run_flows(bridge_repository, "control-room.spec.ts", MISSION=batch_dir.name, EXPERIMENT=EXPERIMENT)


def test_a_session_file_is_edited_checked_and_launched_in_a_browser(tmp_path, here, monkeypatch):  # noqa: F811
    monkeypatch.setenv("TRAINING_FRAMEWORK_CODE_CHECK", "1")
    (tmp_path / "config" / "naavik").mkdir(parents=True)
    shutil.copy(here, tmp_path / "config" / "naavik" / "hosts.yaml")
    monkeypatch.setenv("XDG_CONFIG_HOME", str(tmp_path / "config"))
    run_flows(project(tmp_path), "editor.spec.ts", SESSION_FILE=BASE)


def test_sessions_are_compared_in_a_browser(tmp_path, receipts, bridge_repository):  # noqa: F811
    batch_dir = batch(tmp_path / "here", "sweep-1")
    receipt(receipts, "sweep-1", batch_dir, this_machine())
    run_flows(bridge_repository, "comparisons.spec.ts", MISSION="sweep-1")


def test_a_mission_from_a_cluster_is_fetched_and_compared_in_a_browser(on_a_cluster, bridge_repository):  # noqa: F811
    run_flows(bridge_repository, "fetched-comparisons.spec.ts", MISSION=on_a_cluster.name)


def test_a_hosts_page_in_a_browser(busy_host, bridge_repository):  # noqa: F811
    batch_dir, _ = busy_host
    run_flows(bridge_repository, "hosts.spec.ts", MISSION=batch_dir.name, EXPERIMENT="cpu/seeds/000")


def test_a_mission_file_is_built_saved_and_launched_in_a_browser(tmp_path, here, monkeypatch):  # noqa: F811
    monkeypatch.setenv("TRAINING_FRAMEWORK_CODE_CHECK", "1")
    (tmp_path / "config" / "naavik").mkdir(parents=True)
    shutil.copy(here, tmp_path / "config" / "naavik" / "hosts.yaml")
    monkeypatch.setenv("XDG_CONFIG_HOME", str(tmp_path / "config"))
    root = project(tmp_path)
    run_flows(root, "mission-builder.spec.ts", SESSION_FILE=BASE)
    saved = root / "missions" / "base.yaml"
    assert "rng_seed" in saved.read_text()
    subprocess.run(["git", "add", "-A"], cwd=root, check=True)
    subprocess.run(["git", "-c", "user.email=t@t", "-c", "user.name=t", "commit", "-qm", "the sweep"],
                   cwd=root, check=True)
    run_flows(root, "mission-launch.spec.ts", MISSION_FILE="missions/base.yaml")
    assert list((tmp_path / "here" / "batches").rglob("receipt.json"))


def test_a_trained_missions_checkpoint_is_picked_and_analysed_in_a_browser(tmp_path, here, monkeypatch, capsys):  # noqa: F811
    import json as _json

    import yaml

    from naavik.launcher.config.schema import PROJECT_FILE
    from tests.launcher.test_from_mission import trained_and_analysis_repo
    from tests.launcher.test_host_end_to_end import launch, record, wait_for

    monkeypatch.setenv("TRAINING_FRAMEWORK_CODE_CHECK", "1")
    (tmp_path / "config" / "naavik").mkdir(parents=True)
    shutil.copy(here, tmp_path / "config" / "naavik" / "hosts.yaml")
    monkeypatch.setenv("XDG_CONFIG_HOME", str(tmp_path / "config"))
    root = trained_and_analysis_repo(tmp_path)
    (root / PROJECT_FILE).write_text(yaml.safe_dump({
        "code": {"framework": "dependency", "paths": ["."]},
        "run_defaults": {"resources": {"walltime": "00:30:00", "cpus": 2, "memory": "4G"}}}))
    subprocess.run(["git", "add", "-A"], cwd=root, check=True)
    subprocess.run(["git", "-c", "user.email=t@t", "-c", "user.name=t", "commit", "-qm", "project file"],
                   cwd=root, check=True)
    train_dir, receipt = launch(root, here, capsys)
    names = ["cpu/seeds/000", "cpu/seeds/001"]
    wait_for(lambda: all(record(train_dir, name) for name in names), "the training records")

    run_flows(root, "analysis-builder.spec.ts", MISSION=receipt["batch_id"], SESSION_FILE="configs/analysis.yaml")
    # A new analysis is a file of its own in launch-analysis/, named by the session, the launch, when made.
    (saved,) = (root / "missions" / "launch-analysis").glob("*.yaml")
    assert saved.name.startswith(f"analysis-{receipt['batch_id'].rsplit('-', 2)[0]}-")
    assert yaml.safe_load(saved.read_text())["jobs"]
    subprocess.run(["git", "add", "-A"], cwd=root, check=True)
    subprocess.run(["git", "-c", "user.email=t@t", "-c", "user.name=t", "commit", "-qm", "the analysis"],
                   cwd=root, check=True)
    run_flows(root, "analysis-launch.spec.ts", MISSION_FILE=str(saved.relative_to(root)))
    (analysis,) = [path.parent for path in (tmp_path / "here" / "batches").rglob("receipt.json")
                   if path.parent != train_dir]
    plan = _json.loads((analysis / "plan.json").read_text())
    assert [(task["source"]["experiment"], task["source"]["iteration"]) for task in plan["tasks"]] == [
        ("cpu/seeds/000", 2)]


def test_checkpoints_analysed_from_a_launch_page_are_launches_of_the_session_files_mission_in_a_browser(
        tmp_path, here, monkeypatch, capsys):  # noqa: F811
    import json as _json

    import yaml

    from naavik.launcher.config.schema import PROJECT_FILE
    from tests.launcher.test_from_mission import trained_and_analysis_repo
    from tests.launcher.test_host_end_to_end import launch, record, wait_for

    monkeypatch.setenv("TRAINING_FRAMEWORK_CODE_CHECK", "1")
    (tmp_path / "config" / "naavik").mkdir(parents=True)
    shutil.copy(here, tmp_path / "config" / "naavik" / "hosts.yaml")
    monkeypatch.setenv("XDG_CONFIG_HOME", str(tmp_path / "config"))
    root = trained_and_analysis_repo(tmp_path)
    (root / PROJECT_FILE).write_text(yaml.safe_dump({
        "code": {"framework": "dependency", "paths": ["."]},
        "run_defaults": {"resources": {"walltime": "00:30:00", "cpus": 2, "memory": "4G"}}}))
    subprocess.run(["git", "add", "-A"], cwd=root, check=True)
    subprocess.run(["git", "-c", "user.email=t@t", "-c", "user.name=t", "commit", "-qm", "project file"],
                   cwd=root, check=True)
    train_dir, receipt = launch(root, here, capsys)
    names = ["cpu/seeds/000", "cpu/seeds/001"]
    wait_for(lambda: all(record(train_dir, name) for name in names), "the training records")

    run_flows(root, "analysis-from-launch.spec.ts", MISSION=receipt["batch_id"], SESSION_FILE="configs/analysis.yaml")
    # No mission file was made for either analysis: both are launches of the session file's own mission.
    assert not (root / "missions" / "launch-analysis").exists()
    assert subprocess.run(["git", "status", "--porcelain"], cwd=root, capture_output=True, text=True).stdout == ""
    analyses = sorted((path.parent for path in (tmp_path / "here" / "batches").rglob("receipt.json")
                       if path.parent != train_dir), key=lambda folder: folder.name)
    assert len(analyses) == 2
    receipts = [_json.loads((folder / "receipt.json").read_text()) for folder in analyses]
    assert {item["manifest"] for item in receipts} == {receipts[0]["manifest"]}
    assert receipts[0]["manifest"].endswith("configs/analysis.yaml")
    assert [item["source_missions"] for item in receipts] == [[receipt["batch_id"]]] * 2
    analysed = sorted((task["source"]["experiment"], task["source"]["iteration"])
                      for folder in analyses for task in _json.loads((folder / "plan.json").read_text())["tasks"])
    assert analysed == [("cpu/seeds/000", 2), ("cpu/seeds/001", 4)]


def test_a_failed_mission_is_annotated_and_its_failures_grouped_in_a_browser(tmp_path, here, monkeypatch, capsys):  # noqa: F811
    import json as _json

    from naavik.cli import main as naavik_cli
    from tests.launcher.test_host_end_to_end import launch, record, repo, wait_for

    monkeypatch.setenv("TRAINING_FRAMEWORK_CODE_CHECK", "1")
    (tmp_path / "config" / "naavik").mkdir(parents=True)
    shutil.copy(here, tmp_path / "config" / "naavik" / "hosts.yaml")
    monkeypatch.setenv("XDG_CONFIG_HOME", str(tmp_path / "config"))
    config = session()
    config["integration_dataset"] = {"dataset_size": "four"}          # each experiment fails when it starts
    root = repo(tmp_path, config, [1, 2])
    batch_dir, receipt = launch(root, here, capsys)
    wait_for(lambda: all(record(batch_dir, f"cpu/seeds/00{index}") for index in (0, 1)), "both records")

    run_flows(root, "annotations.spec.ts", MISSION=receipt["batch_id"])
    capsys.readouterr()
    assert naavik_cli(["annotations", "--json"]) == 0
    (item,) = _json.loads(capsys.readouterr().out)
    assert (item["target"], item["starred"], item["tags"], item["note"]) == (
        {"mission": receipt["batch_id"]}, True, ["bad-dataset"], "dataset_size must be a number")


def test_a_missions_usage_in_a_browser(tmp_path, here, monkeypatch, capsys):  # noqa: F811
    from tests.launcher.test_host_end_to_end import launch, record, repo, wait_for

    monkeypatch.setenv("TRAINING_FRAMEWORK_CODE_CHECK", "1")
    (tmp_path / "config" / "naavik").mkdir(parents=True)
    shutil.copy(here, tmp_path / "config" / "naavik" / "hosts.yaml")
    monkeypatch.setenv("XDG_CONFIG_HOME", str(tmp_path / "config"))
    monkeypatch.setenv("TRAINING_FRAMEWORK_RUNS", str(tmp_path / "runs"))     # its runs, and only them
    root = repo(tmp_path, session(), [1, 2])
    batch_dir, receipt = launch(root, here, capsys)
    wait_for(lambda: all((record(batch_dir, f"cpu/seeds/00{index}") or {}).get("finished") for index in (0, 1)),
             "both records")

    run_flows(root, "usage.spec.ts", MISSION=receipt["batch_id"])


def test_a_comparisons_tensorboard_command_in_a_browser(tmp_path, receipts, bridge_repository):  # noqa: F811
    batch_dir = batch(tmp_path / "here", "sweep-1")
    receipt(receipts, "sweep-1", batch_dir, this_machine())
    run_flows(bridge_repository, "tensorboard.spec.ts", MISSION="sweep-1")


def test_a_mission_is_extended_and_its_chain_shown_in_a_browser(tmp_path, here, monkeypatch, capsys):  # noqa: F811
    import json as _json

    from tests.launcher.test_host_end_to_end import launch, repo
    from tests.launcher.test_mission_chaining import after
    from tests.launcher.test_mission_extend import finished_mission, left_the_queue
    from tests.launcher.test_host_end_to_end import wait_for

    monkeypatch.setenv("TRAINING_FRAMEWORK_CODE_CHECK", "1")
    (tmp_path / "config" / "naavik").mkdir(parents=True)
    shutil.copy(here, tmp_path / "config" / "naavik" / "hosts.yaml")
    monkeypatch.setenv("XDG_CONFIG_HOME", str(tmp_path / "config"))
    batch_dir, mission = finished_mission(tmp_path / "trained", here, capsys)
    _, chained = launch(after(repo(tmp_path / "next", session(), [1]), mission), here, capsys)

    run_flows(tmp_path / "trained" / "repo", "extend.spec.ts", MISSION=mission, NEXT=chained["batch_id"])
    attempt = _json.loads((batch_dir / "receipt.json").read_text())["attempts"][-1]
    assert (attempt["attempt"], attempt["kind"], attempt["overrides"]) == (2, "extend", ["session_config.max_iterations=80"])
    wait_for(lambda: left_the_queue(mission), "the extension to end")


def test_a_hosts_and_the_projects_settings_are_changed_in_a_browser(tmp_path, bridge_repository, monkeypatch):
    folder = tmp_path / "config" / "naavik"
    folder.mkdir(parents=True)
    hosts_file = folder / "hosts.yaml"
    hosts_file.write_text("default_host: box\nhosts:\n  box:   # mine\n    connection: local\n"
                          "    scheduler: {builtin: {gpus: 1}}\n"
                          "    missions_directory: /d/m\n    datasets_directory: /d/s\n")
    monkeypatch.setenv("XDG_CONFIG_HOME", str(tmp_path / "config"))
    monkeypatch.setenv("XDG_STATE_HOME", str(tmp_path / "state"))
    project_file = bridge_repository / "naavik-project.yaml"
    project_file.write_text("code: {}   # kept\n")
    run_flows(bridge_repository, "settings.spec.ts")
    text = hosts_file.read_text()
    assert "# mine" in text and "gpus: 2" in text and "other-login" in text
    assert "# kept" in project_file.read_text() and "working_tree" in project_file.read_text()


def test_an_experiments_recorded_data_and_files_in_a_browser(on_a_cluster, bridge_repository):  # noqa: F811
    import struct
    import zlib

    import numpy as np

    from naavik.components.builtin.data_recording import SessionDataSaved

    def record(task, values):
        """Data files written in `task`'s latest session, each with its event."""
        session_dir = sorted((task / "sessions").glob("session_*"))[-1]
        with events.EventWriter(events.FileStore(session_dir / SESSION_EVENTS_FILE)) as writer:
            for name, iteration, array in values:
                path = f"data/{name}/{iteration}.npy"
                (session_dir / path).parent.mkdir(parents=True, exist_ok=True)
                np.save(session_dir / path, array)
                writer.emit(SessionDataSaved(name=name, iteration=iteration, path=path, kind="array",
                                             shape=array.shape, dtype=array.dtype.name))
        return session_dir

    first, second = sorted(path.parent for path in on_a_cluster.glob("tasks/*/*/*/config.yaml"))[:2]
    session_dir = record(first, [("attention", 1, np.ones((8, 8), np.float32)),
                                 ("attention", 2, np.arange(64, dtype=np.float32).reshape(8, 8)),
                                 ("picture", 1, np.linspace(0, 1, 60, dtype=np.float32).reshape(3, 4, 5))])
    record(second, [("attention", 2, np.full((8, 8), 10, np.float32))])

    def chunk(kind: bytes, data: bytes) -> bytes:
        return struct.pack(">I", len(data)) + kind + data + struct.pack(">I", zlib.crc32(kind + data))
    rows = b"".join(b"\x00" + bytes([255, 0, 0, 255] * 2) for _ in range(2))       # 2 × 2 red, RGBA
    (session_dir / "diagram.png").write_bytes(
        b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", struct.pack(">IIBBBBB", 2, 2, 8, 6, 0, 0, 0))
        + chunk(b"IDAT", zlib.compress(rows)) + chunk(b"IEND", b""))
    run_flows(bridge_repository, "session-data.spec.ts", MISSION=on_a_cluster.name,
              EXPERIMENT=first.relative_to(on_a_cluster / "tasks").as_posix(),
              EXPERIMENT_B=second.relative_to(on_a_cluster / "tasks").as_posix())


def test_checkpoint_imports_and_shared_component_edits_in_the_canvas(bridge_repository):
    root = bridge_repository
    (root / "shared-components").mkdir()
    (root / "shared-components" / "periodic.yaml").write_text(
        "# Keep this comment\ntimer: {call_every: 5}\n",
    )
    (root / "naavik-project.yaml").write_text("code: {}\n")
    (root / "settings.yaml").write_text(
        "includes: [shared-components/periodic.yaml]\n"
        "session_config: {rng_seed: 0, sessions_dir: runs, max_iterations: 2, device: cpu, "
        "components_package: naavik.components.builtin}\n"
        "import_components:\n"
        "  model: {checkpoint: runs/missing, instance_name: teacher}\n",
    )

    (root / "canvas_components.py").write_text(
        "from naavik.components import Resource, resource\n"
        "@resource('canvas_resource')\n"
        "class CanvasResource(Resource):\n"
        "    def setup(self, session): pass\n"
        "    def teardown(self, session): pass\n"
    )
    (root / "shared-components" / "whole.yaml").write_text("canvas_resource#keep: {}\ncanvas_resource#remove: {}\n")
    (root / "shared-components" / "selective.yaml").write_text("canvas_resource#other: {}\n")
    (root / "shared-mix.yaml").write_text(
        "includes:\n"
        "  - shared-components/whole.yaml\n"
        "  - {file: shared-components/selective.yaml, components: ['canvas_resource#other']}\n"
        "session_config: {rng_seed: 0, sessions_dir: runs, max_iterations: 2, device: cpu, "
        "components_package: canvas_components}\n"
    )

    run_flows(root, "component-canvas.spec.ts")
    assert (root / "shared-components" / "periodic.yaml").read_text() == (
        "# Keep this comment\ntimer: {call_every: 12}\n"
    )


def test_a_dependency_that_needs_a_config_is_a_red_pin_in_the_canvas(bridge_repository):
    (bridge_repository / "naavik-project.yaml").write_text("code: {}\n")
    (bridge_repository / "loader.yaml").write_text(
        "session_config: {rng_seed: 0, sessions_dir: runs, max_iterations: 2, device: cpu, "
        "components_package: naavik.components.builtin}\n"
        "load_batch: {}\n")
    run_flows(bridge_repository, "pin-needs-config.spec.ts")


def test_the_canvas_status_lists_what_is_wrong_and_an_auto_saved_edit_flashes_nothing(bridge_repository):
    (bridge_repository / "naavik-project.yaml").write_text("code: {}\n")
    (bridge_repository / "loader.yaml").write_text(
        "session_config: {rng_seed: 0, sessions_dir: runs, max_iterations: 2, device: cpu, "
        "components_package: naavik.components.builtin}\n"
        "load_batch: {}\n")
    run_flows(bridge_repository, "canvas-status.spec.ts")
    assert "max_iterations: 3" in (bridge_repository / "loader.yaml").read_text()


def test_a_components_lists_are_filled_in_as_fields_on_the_canvas_and_for_a_new_shared_one(bridge_repository):
    (bridge_repository / "naavik-project.yaml").write_text("code: {}\n")
    (bridge_repository / "optim.yaml").write_text(
        "session_config: {rng_seed: 0, sessions_dir: runs, max_iterations: 2, device: cpu, "
        "components_package: naavik.components.builtin}\n"
        "optimizer: {optimizer: {name: AdamW}}\n")
    run_flows(bridge_repository, "form-collections.spec.ts")
    assert "LinearLR" in (bridge_repository / "optim.yaml").read_text()
    shared = (bridge_repository / "shared-components" / "optimizer.yaml").read_text()
    assert "AdamW" in shared and "LinearLR" in shared


def test_every_figure_renderer_keeps_the_renderer_contract_in_a_browser(tmp_path):
    """Each drawing library's adapter (`bridge-ui/src/ui/figures/renderers/`) passes the one conformance
    suite, so any of them can draw every figure: the page it is checked on is built for this test only."""
    built = build_lab(tmp_path / "lab")
    assert built.returncode == 0, built.stdout[-3000:] + built.stderr[-3000:]
    flows = subprocess.run(["npx", "playwright", "test", "e2e/figures-conformance.spec.ts"], cwd=UI, capture_output=True,
                           text=True, timeout=600, env={**os.environ, "LAB_DIR": str(tmp_path / "lab")})
    assert flows.returncode == 0, flows.stdout[-6000:] + flows.stderr[-3000:]
