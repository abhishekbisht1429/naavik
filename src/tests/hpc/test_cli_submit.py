"""`probe-python` and `submit` through the real cluster adapters (SSH, rsync,
Slurm, Git staging), against fake `ssh`/`rsync`/`sbatch` executables on this
machine. The bootstrap really builds a venv (with a stub framework wheel)."""

from __future__ import annotations

import copy
import json
import sys
import time
from pathlib import Path

import yaml

from naavik.hpc.__main__ import main
from tests.hpc.batch_repo import MANIFEST, PROFILE, make_repo
from tests.hpc.fake_cluster import fake_cluster, submitted_jobs  # noqa: F401 (fixture)
from tests.hpc.stub_framework import FILES, build_wheel, pinned_line


def handed_over_steps_ended(batch_dir: Path, timeout: float = 300) -> dict:
    """Wait until every step a launch started on the login node has ended
    (a launch hands them over and returns): their ends, by node id."""
    deadline = time.monotonic() + timeout
    ends = {}
    for directory in sorted(Path(batch_dir).glob("nodes/*/login")):
        end = directory / "exit.json"
        while not end.exists() and time.monotonic() < deadline:
            time.sleep(0.1)
        ends[directory.parent.name] = json.loads(end.read_text())
    return ends


def setup(tmp_path, monkeypatch, identity=None):
    monkeypatch.setenv("XDG_CACHE_HOME", str(tmp_path / "cache"))
    monkeypatch.setenv("XDG_STATE_HOME", str(tmp_path / "state"))
    wheels = tmp_path / "wheels"
    wheels.mkdir(parents=True)
    requirements = pinned_line("training-framework",
                               build_wheel(wheels, "training-framework", "0.5.0", FILES))
    root = make_repo(tmp_path, manifest=copy.deepcopy(MANIFEST), requirements=requirements,
                     extra_files={"my_project/components.py": "COMPONENTS = True\n"})
    profile = copy.deepcopy(PROFILE)
    cluster = profile["profiles"]["cluster"]
    cluster["roots"] = {key: str(tmp_path / "cluster" / key) for key in ("batches", "envs", "data")}
    cluster["hooks"] = {}
    cluster["setup_location"] = "login"
    cluster["env"] = {"bootstrap_python": sys.executable}
    if identity is not None:
        cluster["env"]["site_python_identity"] = identity
    path = tmp_path / "hpc.yaml"
    path.write_text(yaml.safe_dump(profile))
    return root, path


def probed_identity(path, capsys):
    assert main(["probe-python", "--profiles", str(path)]) == 0
    return yaml.safe_load(capsys.readouterr().out)["base_python"]["on_host"]["identity"]


def test_probe_python_then_submit_runs_the_whole_protocol(fake_cluster, tmp_path, monkeypatch, capsys):
    root, path = setup(tmp_path, monkeypatch)
    identity = probed_identity(path, capsys)
    root, path = setup(tmp_path / "second", monkeypatch, identity)

    assert main(["submit", str(root / "batch.yaml"), "--profiles", str(path), "--yes"]) == 0
    output = capsys.readouterr().out
    assert "environment: will be built" in output and "submitted:" in output

    (job,) = submitted_jobs(fake_cluster)
    batch_dir = Path(output.split("submitted: ")[1].splitlines()[0])
    # Held until the build, started on the login node, succeeds.
    assert job["argv"] == ["--parsable", "--kill-on-invalid-dep=yes", "--hold",
                           f"{batch_dir}/groups/probes/group-probes.sbatch"]
    receipt = json.loads((batch_dir / "receipt.json").read_text())
    assert receipt["status"] == "submitted"
    assert (receipt["nodes"]["setup"]["status"], receipt["nodes"]["setup"]["job_ref"]) == ("submitted", "login:setup")
    assert receipt["nodes"]["group-probes"]["held_until"] == "setup"
    assert handed_over_steps_ended(batch_dir)["setup"]["dependents"]["action"] == "release"
    setup_record = json.loads((batch_dir / "nodes" / "setup" / "record.json").read_text())
    assert setup_record["status"] == "built"
    assert (batch_dir / "source" / "batch.yaml").exists()      # staged by bundle


def test_an_identity_mismatch_stops_submit_with_the_block_to_paste(fake_cluster, tmp_path, monkeypatch, capsys):
    root, path = setup(tmp_path, monkeypatch)
    stale = dict(probed_identity(path, capsys), executable="/old/python3")
    root, path = setup(tmp_path / "second", monkeypatch, stale)
    assert main(["submit", str(root / "batch.yaml"), "--profiles", str(path), "--yes"]) == 2
    error = capsys.readouterr().err
    assert "does not match its python_environment.venv.base_python" in error
    assert "base_python:" in error
    assert not submitted_jobs(fake_cluster)


def test_a_non_interactive_submit_needs_yes(fake_cluster, tmp_path, monkeypatch, capsys):
    root, path = setup(tmp_path, monkeypatch)
    identity = probed_identity(path, capsys)
    root, path = setup(tmp_path / "second", monkeypatch, identity)
    monkeypatch.setattr("sys.stdin", open("/dev/null"))
    assert main(["submit", str(root / "batch.yaml"), "--profiles", str(path)]) == 1
    captured = capsys.readouterr()
    assert "pass --yes" in captured.err and "staged:" in captured.out
    assert not submitted_jobs(fake_cluster)


def test_a_failed_submit_still_reports_the_batch_and_receipt(fake_cluster, tmp_path, monkeypatch, capsys):
    root, path = setup(tmp_path, monkeypatch)
    identity = probed_identity(path, capsys)
    root, path = setup(tmp_path / "second", monkeypatch, identity)
    monkeypatch.setenv("FAKE_SBATCH", "refuse")
    assert main(["submit", str(root / "batch.yaml"), "--profiles", str(path), "--yes"]) == 2
    captured = capsys.readouterr()
    assert "failed: " in captured.out and "receipt: " in captured.out
    assert "invalid partition" in captured.err
