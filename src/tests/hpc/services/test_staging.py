import json
import shutil
import subprocess
from pathlib import Path

import pytest

from naavik.hpc.__main__ import main
from naavik.hpc.errors import HpcError
from naavik.hpc.ports import ExecResult
from naavik.hpc.ports.repository import GitRepository
from naavik.hpc.ports.ssh import RsyncTransfer, SshExecutor
from naavik.hpc.services.staging import SourceStager
from tests.hpc.batch_repo import make_repo
from tests.hpc.fake_cluster import fake_cluster  # noqa: F401 (fixture)
from tests.hpc.test_cli_submit import handed_over_steps_ended, probed_identity, setup as cli_setup


def head(root):
    return subprocess.run(["git", "rev-parse", "HEAD"], cwd=root, capture_output=True,
                          text=True, check=True).stdout.strip()


def refs(root):
    return subprocess.run(["git", "for-each-ref", "--format=%(refname)"], cwd=root,
                          capture_output=True, text=True, check=True).stdout.split()


def test_a_bundle_stages_the_exact_commit_detached(fake_cluster, tmp_path):
    root = make_repo(tmp_path)
    sha = head(root)
    before = refs(root)
    (root / "batch.yaml").write_text("dirty: true\n")          # never staged
    target = str(tmp_path / "cluster" / "source")
    stager = SourceStager(GitRepository(root), SshExecutor("cluster"), RsyncTransfer("cluster"))
    stager.stage(sha, target)
    assert head(target) == sha
    assert "dirty" not in (tmp_path / "cluster" / "source" / "batch.yaml").read_text()
    assert subprocess.run(["git", "-C", target, "symbolic-ref", "-q", "HEAD"]).returncode != 0
    assert refs(root) == before                                 # temporary ref deleted


def test_fetch_clones_a_url_and_verifies_the_commit(fake_cluster, tmp_path):
    root = make_repo(tmp_path)
    stager = SourceStager(GitRepository(root), SshExecutor("cluster"), RsyncTransfer("cluster"),
                          strategy="fetch", url=str(root))
    stager.stage(head(root), str(tmp_path / "a"))
    assert head(tmp_path / "a") == head(root)
    with pytest.raises(HpcError, match="not reachable"):
        stager.stage("0" * 40, str(tmp_path / "b"))



def as_sha256(root):
    """`root`'s files, committed again in a repository that names its
    objects by SHA-256 (64 hex digits) instead of git's default SHA-1."""
    shutil.rmtree(root / ".git")
    for argv in (["init", "-q", "--object-format=sha256"], ["add", "-A"], ["commit", "-q", "-m", "init"]):
        subprocess.run(["git", "-c", "user.email=t@t", "-c", "user.name=t", *argv], cwd=root,
                       check=True, capture_output=True)
    return root


def test_a_bundle_stages_a_commit_of_a_sha256_repository(fake_cluster, tmp_path):
    root = as_sha256(make_repo(tmp_path))
    sha = head(root)
    assert len(sha) == 64
    target = str(tmp_path / "cluster" / "source")
    SourceStager(GitRepository(root), SshExecutor("cluster"), RsyncTransfer("cluster")).stage(sha, target)
    assert head(target) == sha
    assert subprocess.run(["git", "-C", target, "symbolic-ref", "-q", "HEAD"]).returncode != 0


class GitWithoutSha256:
    """A cluster whose git predates SHA-256 repositories (before 2.29):
    `git init --object-format` is an unknown option there."""

    def run(self, argv):
        if argv[:2] == ["git", "init"] and any(arg.startswith("--object-format") for arg in argv[2:]):
            return ExecResult(129, "", "error: unknown option `object-format=sha256'")
        return ExecResult(0, "", "")


class NoTransfer:
    def sync(self, local, remote, *, size=None):
        return 0


def test_an_older_git_on_the_cluster_stages_sha1_and_names_what_sha256_needs(tmp_path):
    sha1 = make_repo(tmp_path / "sha1")
    SourceStager(GitRepository(sha1), GitWithoutSha256(), NoTransfer()).stage(head(sha1), "/cluster/a")
    sha256 = as_sha256(make_repo(tmp_path / "sha256"))
    stager = SourceStager(GitRepository(sha256), GitWithoutSha256(), NoTransfer())
    with pytest.raises(HpcError, match=r"names its commits by sha256; git 2\.29 or later on the cluster"):
        stager.stage(head(sha256), "/cluster/b")


def test_a_sha256_repository_launches(fake_cluster, tmp_path, monkeypatch, capsys):
    root, path = cli_setup(tmp_path, monkeypatch)
    identity = probed_identity(path, capsys)
    root, path = cli_setup(tmp_path / "second", monkeypatch, identity)
    sha = head(as_sha256(root))
    assert main(["submit", str(root / "batch.yaml"), "--profiles", str(path), "--yes"]) == 0
    batch_dir = Path(capsys.readouterr().out.split("submitted: ")[1].splitlines()[0])
    assert json.loads((batch_dir / "receipt.json").read_text())["status"] == "submitted"
    assert head(batch_dir / "source") == sha
    assert handed_over_steps_ended(batch_dir)["setup"]["dependents"]["action"] == "release"
