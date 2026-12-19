"""Which commit of naavik is running: the one it was installed from, else its
checkout's. Each case is a copy of the package in a directory of its own,
used by a process of its own."""

from __future__ import annotations

import json
import os
import shutil
import subprocess
import sys
from pathlib import Path

import pytest

import naavik
from tests.launcher.test_code_check import _managed, project, session

SHA = "a" * 40
ADDRESS = "https://example.org/naavik.git"


def install(site: Path, origin) -> Path:
    shutil.copytree(Path(naavik.__file__).resolve().parent, site / "naavik",
                    ignore=shutil.ignore_patterns("__pycache__", "static"))
    info = site / "naavik-0.5.0.dist-info"
    info.mkdir()
    (info / "METADATA").write_text("Metadata-Version: 2.1\nName: naavik\nVersion: 0.5.0\n")
    if origin is not None:
        (info / "direct_url.json").write_text(origin if isinstance(origin, str) else json.dumps(origin))
    return site


def from_git(commit=SHA):
    return {"url": ADDRESS, "vcs_info": {"vcs": "git", "commit_id": commit}}


def run(site: Path, *args):
    # The suite switches the code check off; here it is what is tested.
    env = {key: value for key, value in os.environ.items() if not key.endswith("_CODE_CHECK")}
    return subprocess.run([sys.executable, *args], capture_output=True, text=True, check=False, cwd=site.parent,
                          env={**env, "PYTHONPATH": str(site)})


def facts(site: Path) -> dict:
    done = run(site, "-c", "import json; from naavik.runs.facts import framework_facts; "
                           "print(json.dumps(framework_facts()))")
    assert done.returncode == 0, done.stderr
    found = json.loads(done.stdout.splitlines()[-1])
    assert Path(found["location"]) == (site / "naavik").resolve()
    return found


def repository(folder: Path, *, add: str) -> str:
    def git(*args):
        return subprocess.run(["git", "-c", "user.email=t@t", "-c", "user.name=t", *args], cwd=folder, check=True,
                              capture_output=True, text=True).stdout.strip()
    git("init", "-q")
    git("add", add)
    git("commit", "-qm", "x")
    return git("rev-parse", "HEAD")


@pytest.mark.parametrize("origin", [None, "{", {"url": "file:///x", "dir_info": {"editable": True}}, from_git()])
def test_an_environment_inside_another_repository_does_not_take_its_commit(tmp_path, origin):
    (tmp_path / "mine.txt").write_text("x")
    site = install(tmp_path / "env", origin)
    repository(tmp_path, add="mine.txt")
    found = facts(site)
    assert found.get("sha") == (SHA if isinstance(origin, dict) and "vcs_info" in origin else None)


def test_a_checkout_has_its_own_commit(tmp_path):
    site = install(tmp_path / "src", None)
    head = repository(tmp_path, add="src/naavik")
    found = facts(site)
    assert found["sha"] == head and found["dirty"]       # the dist-info beside it is not committed


@pytest.mark.parametrize("pinned, accepted", [(SHA, True), ("b" * 40, False)])
def test_a_naavik_installed_from_the_pinned_commit_passes_the_check(tmp_path, pinned, accepted):
    site = install(tmp_path / "env", from_git())
    root = project(tmp_path / "project", session(), requirements=f"naavik @ git+{ADDRESS}@{pinned}\ntorch==2.13.0\n")
    hosts = _managed(tmp_path / "targets.yaml", tmp_path)
    done = run(site, "-m", "naavik.cli", "validate", str(root / "batch.yaml"), "--hosts-file", str(hosts))
    assert (done.returncode == 0) is accepted and "were not checked" not in done.stderr, done.stderr
    assert (f"the framework here is {SHA[:12]}" in done.stderr) is not accepted
    if not accepted:
        assert "naavik update-requirements" in done.stderr
