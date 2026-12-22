"""What was made ready on a host and lost files since (a scratch purge, or by
hand) is made again: an upload is sent again, an environment built again, a
prepared source prepared again; what is whole is reused."""

from __future__ import annotations

import json
import os
from datetime import timedelta
from pathlib import Path

import pytest

from naavik.launcher.ports.local import LocalFilesystem
from naavik.launcher.ports.ssh import SshExecutor, SshFilesystem
from naavik.launcher.remote.lease import KeyMismatch, MARKER_SUFFIX, check_marker, write_marker
from tests.hpc.fake_cluster import fake_cluster  # noqa: F401 (fixture)
from tests.hpc.services.test_artifact_services import CLOCK, compiled_for, local_data, prepare_batch, run, upload_batch

FS = LocalFilesystem()


@pytest.fixture(params=["local", "ssh"])
def filesystem(request, fake_cluster):
    return LocalFilesystem() if request.param == "local" else SshFilesystem(SshExecutor("cluster"))


def test_a_filesystem_counts_the_files_and_links_a_place_holds(filesystem, tmp_path):
    place = tmp_path / "data"
    (place / "a" / "b").mkdir(parents=True)
    (place / "one.jpg").write_bytes(b"1")
    (place / "a" / "two.jpg").write_bytes(b"2")
    (place / "a" / "b" / "three.jpg").write_bytes(b"3")
    os.symlink(place / "one.jpg", place / "a" / "link.jpg")
    (place / "empty").mkdir()
    assert filesystem.file_count(str(place)) == 4               # folders are not counted
    assert filesystem.file_count(str(place / "one.jpg")) == 1
    assert filesystem.file_count(str(place / "empty")) == 0
    assert filesystem.file_count(str(tmp_path / "nothing")) is None


def held(place: Path, count: int) -> None:
    place.mkdir(parents=True, exist_ok=True)
    for index in range(count):
        (place / f"{index}.bin").write_bytes(b"x")


def test_a_ready_place_that_lost_files_is_not_ready_and_says_so(tmp_path):
    place = tmp_path / "env"
    held(place, 3)
    write_marker(FS, str(place), "k1")
    assert check_marker(FS, str(place), "k1") is True
    (place / "0.bin").unlink()
    said = []
    assert check_marker(FS, str(place), "k1", said.append) is False
    assert said == [f"{place} was ready but holds 2 of its 3 files (deleted since: by a scratch purge, or by hand); "
                    "it is made again"]
    with pytest.raises(KeyMismatch):                            # another key is still refused
        check_marker(FS, str(place), "k2")


def test_a_place_that_gained_files_is_still_ready(tmp_path):
    place = tmp_path / "env"
    held(place, 2)
    write_marker(FS, str(place), "k1")
    (place / "__pycache__").mkdir()
    (place / "__pycache__" / "cached.pyc").write_bytes(b"c")    # written as it is used
    assert check_marker(FS, str(place), "k1") is True


def test_a_marker_from_before_markers_counted_is_ready_unless_the_caller_knows_what_it_holds(tmp_path):
    place = tmp_path / "data"
    held(place, 1)
    Path(str(place) + MARKER_SUFFIX).write_text(json.dumps({"key": "k1"}))
    assert check_marker(FS, str(place), "k1") is True
    assert check_marker(FS, str(place), "k1", files=1) is True
    said = []
    assert check_marker(FS, str(place), "k1", said.append, files=5) is False
    assert "holds 1 of its 5 files" in said[0]
    for name in os.listdir(place):
        os.unlink(place / name)
    os.rmdir(place)
    assert check_marker(FS, str(place), "k1", said.append, files=5) is False
    assert said[-1].startswith(f"{place} was ready but is gone")


def test_an_upload_that_lost_files_on_its_host_is_sent_again(tmp_path):
    local = local_data(tmp_path)
    make = upload_batch(tmp_path, local)
    first = make()
    run(first, tmp_path)
    upload = next(a for a in first.plan.artifacts if a.kind == "upload")
    Path(upload.location, "a.jpg").unlink()                     # purged
    reviewed, said = [], []
    run(make(clock=CLOCK + timedelta(minutes=1)), tmp_path, progress=said.append,
        review=lambda plan, summary: reviewed.append(summary) or True)
    assert len(reviewed[0].uploads) == 1
    assert any("holds 1 of its 2 files" in line for line in said)
    assert Path(upload.location, "a.jpg").read_bytes() == b"12345"


def test_an_upload_marked_before_markers_counted_is_checked_against_what_is_sent(tmp_path):
    local = local_data(tmp_path)
    make = upload_batch(tmp_path, local)
    first = make()
    run(first, tmp_path)
    upload = next(a for a in first.plan.artifacts if a.kind == "upload")
    Path(upload.location + MARKER_SUFFIX).write_text(json.dumps({"key": upload.key}))
    reviewed = []
    run(make(clock=CLOCK + timedelta(minutes=1)), tmp_path, review=lambda plan, summary: reviewed.append(summary) or True)
    assert reviewed[0].uploads == []                            # whole: reused
    for name in os.listdir(upload.location):
        os.unlink(Path(upload.location, name))                  # its folders kept, its files purged
    reviewed.clear()
    run(make(clock=CLOCK + timedelta(minutes=2)), tmp_path, review=lambda plan, summary: reviewed.append(summary) or True)
    assert len(reviewed[0].uploads) == 1
    assert sorted(os.listdir(upload.location)) == ["a.jpg", "b.jpg"]


def test_an_environment_that_lost_files_is_built_again(tmp_path):
    compiled = compiled_for(tmp_path)
    location = Path(compiled.plan.environment["location"])
    held(location, 3)
    write_marker(FS, str(location), compiled.plan.environment["key"])
    (location / "1.bin").unlink()
    said = []
    receipt, submitter = run(compiled, tmp_path, progress=said.append)
    assert [node for _, node, _, _ in submitter.submitted] == ["setup", "group-probes"]
    assert any("holds 2 of its 3 files" in line for line in said)


def test_a_prepared_source_that_lost_files_is_prepared_again(tmp_path):
    compiled = prepare_batch(tmp_path)
    artifact = next(a for a in compiled.plan.artifacts if a.kind == "prepare")
    held(Path(artifact.location), 2)
    write_marker(FS, artifact.location, artifact.key)
    os.unlink(Path(artifact.location, "0.bin"))
    said = []
    receipt, submitter = run(compiled, tmp_path, progress=said.append)
    assert "prepare-inat-0" in [node for _, node, _, _ in submitter.submitted]
    assert any(line.startswith("data source 'inat': ") and "holds 1 of its 2 files" in line for line in said)


def test_the_setup_job_builds_again_an_environment_that_lost_files(tmp_path):
    from tests.hpc.remote.test_bootstrap import make_cluster_batch, record, run_bootstrap

    plan = make_cluster_batch(tmp_path, "dependency")
    assert run_bootstrap(plan).returncode == 0 and record(plan)["status"] == "built"
    location = Path(plan.environment["location"])
    site = next(location.glob("lib/python*/site-packages"))
    lost = next(path for path in site.rglob("*.py") if path.is_file())
    lost.unlink()                                               # purged
    result = run_bootstrap(plan)
    assert result.returncode == 0 and record(plan)["status"] == "built"
    assert "was ready but holds" in result.stdout + result.stderr
    assert lost.exists()
    assert run_bootstrap(plan).returncode == 0 and record(plan)["status"] == "already ready"
