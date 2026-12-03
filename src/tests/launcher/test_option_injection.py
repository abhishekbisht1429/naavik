"""A value from a hosts file, mission file or receipt that is handed to `ssh`,
`rsync` or `git` can never be read as one of their options (such as
`-oProxyCommand=...` or `--upload-pack=...`, which run commands)."""

from __future__ import annotations

import copy
import json
import os
import stat

import pytest

from naavik.launcher import HpcError, PlanError, ProblemKind
from naavik.launcher.config.schema import parse_mission_file, parse_profiles
from naavik.launcher.ports import ExecResult
from naavik.launcher.ports.ssh import RsyncTransfer, SshExecutor
from naavik.launcher.ports.targets import target_of_receipt
from naavik.launcher.services.staging import SourceStager

HOSTS = {
    "default_host": "cluster",
    "hosts": {
        "cluster": {
            "connection": {"ssh": "cluster"},
            "missions_directory": "/m",
            "datasets_directory": "/d",
            "scheduler": {"builtin": {}},
        },
    },
}

MISSION = {
    "format_version": 1,
    "name": "sweep",
    "code_to_run": {"commit": {"transfer": {"git_clone": {"url": "https://example.org/r.git"}}}},
    "code": {"framework_from": "installed", "python_paths": ["."]},
    "base": {"config_file": "configs/train.yaml"},
    "jobs": {"probes": {"per_experiment": {"walltime": "01:00:00", "gpus": 1},
                        "recipes": [{"name": "frozen"}]}},
}

#: Values that `ssh`, `rsync` or `git` would read as options, or that no
#: host or URL has.
UNSAFE = ["-oProxyCommand=touch pwned", "--upload-pack=touch pwned", "cluster -oX=y",
          "clu\nster", "clu\x00ster"]


def _hosts_with(ssh):
    raw = copy.deepcopy(HOSTS)
    raw["hosts"]["cluster"]["connection"] = {"ssh": ssh}
    return raw


@pytest.mark.parametrize("value", UNSAFE)
def test_an_unsafe_ssh_host_in_the_hosts_file_is_refused_at_its_field(value):
    with pytest.raises(PlanError) as raised:
        parse_profiles(_hosts_with(value), None, "hosts.yaml")

    [problem] = raised.value.located
    assert problem.kind is ProblemKind.INVALID_VALUE
    assert problem.location.as_json()["path"] == ["hosts", "cluster", "connection", "ssh"]
    assert "connection.ssh" in problem.message


@pytest.mark.parametrize("value", ["cluster", "me@login.example.org", "login-1.cluster",
                                   "ssh://me@login.example.org:2222"])
def test_ordinary_ssh_hosts_are_still_accepted(value):
    assert parse_profiles(_hosts_with(value), None, "hosts.yaml").ssh_host == value


@pytest.mark.parametrize("value", UNSAFE)
def test_an_unsafe_clone_url_in_a_mission_file_is_refused_at_its_field(value):
    raw = copy.deepcopy(MISSION)
    raw["code_to_run"]["commit"]["transfer"]["git_clone"]["url"] = value
    with pytest.raises(PlanError) as raised:
        parse_mission_file(raw, "m.yaml")

    [problem] = raised.value.located
    assert problem.kind is ProblemKind.INVALID_VALUE
    assert problem.location.as_json()["path"] == ["code_to_run", "commit", "transfer", "git_clone", "url"]


def test_an_ordinary_clone_url_is_still_accepted():
    parse_mission_file(copy.deepcopy(MISSION), "m.yaml")


@pytest.mark.parametrize("value", UNSAFE)
def test_a_receipt_with_an_unsafe_ssh_host_is_refused(value):
    with pytest.raises(HpcError, match="ssh_host"):
        target_of_receipt({"ssh_host": value})


@pytest.mark.parametrize("value", UNSAFE)
def test_the_ssh_and_rsync_adapters_refuse_an_unsafe_host(value):
    with pytest.raises(ValueError):
        SshExecutor(value)
    with pytest.raises(ValueError):
        RsyncTransfer(value)


def test_ssh_receives_the_host_after_the_end_of_its_options(tmp_path):
    recorded = tmp_path / "argv.json"
    fake_ssh = tmp_path / "ssh"
    fake_ssh.write_text(
        "#!/usr/bin/env python3\n"
        "import json, sys\n"
        f"json.dump(sys.argv[1:], open({str(recorded)!r}, 'w'))\n"
    )
    fake_ssh.chmod(fake_ssh.stat().st_mode | stat.S_IXUSR)

    SshExecutor("cluster", ssh=(os.fspath(fake_ssh),)).run_bytes(["true"])

    argv = json.loads(recorded.read_text())
    assert argv.index("--") == argv.index("cluster") - 1


class _RecordingExecutor:
    def __init__(self):
        self.commands: list[list[str]] = []

    def run(self, argv, context=None, timeout=None):
        self.commands.append(list(argv))
        return ExecResult(0, "", "")


def test_git_receives_the_clone_url_after_the_end_of_its_options():
    executor = _RecordingExecutor()
    url = "https://example.org/r.git"
    SourceStager(None, executor, None, strategy="fetch", url=url).stage("a" * 40, "/m/src")

    [clone] = [argv for argv in executor.commands if "clone" in argv]
    assert clone.index("--") == clone.index(url) - 1


@pytest.mark.parametrize("value", UNSAFE)
def test_the_source_stager_refuses_an_unsafe_clone_url(value):
    with pytest.raises(ValueError):
        SourceStager(None, _RecordingExecutor(), None, strategy="fetch", url=value)
