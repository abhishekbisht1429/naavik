"""The hosts of the hosts file and what one is doing, from the bridge, as
`naavik hosts` shows them (a mission launched with the `host` scheduler on
this machine; `nvidia-smi` a fake)."""

import json
import os
import shutil
import sys

import pytest

pytest.importorskip("fastapi")

from naavik.cli import main as naavik_cli  # noqa: E402
from naavik.launcher.ports.local import LocalExecutor  # noqa: E402
from naavik.launcher.scheduler.host_submitter import HostSubmitter  # noqa: E402
from tests.hpc.test_end_to_end import environment, session  # noqa: F401,E402 (fixture)
from tests.launcher.test_host_end_to_end import here, launch, repo, wait_for  # noqa: F401,E402 (fixture)
from tests.launcher.test_host_runner import FAKE_NVIDIA_SMI, with_memory_totals  # noqa: E402


@pytest.fixture
def busy_host(tmp_path, here, monkeypatch, capsys):  # noqa: F811
    """`here` as the default hosts file, one GPU, and a mission's experiment
    running on it (CPU only: the GPU is used by something else), cancelled
    when the test ends."""
    bin_dir = tmp_path / "bin"
    bin_dir.mkdir()
    (bin_dir / "nvidia-smi").write_text(f"#!{sys.executable}\n{FAKE_NVIDIA_SMI}")
    (bin_dir / "nvidia-smi").chmod(0o755)
    with_memory_totals(tmp_path)
    monkeypatch.setenv("PATH", f"{bin_dir}{os.pathsep}{os.environ['PATH']}")
    monkeypatch.setenv("FAKE_GPUS", "0:GPU-a")
    monkeypatch.setenv("FAKE_MEMORY", "GPU-a:5000")
    (tmp_path / "config" / "naavik").mkdir(parents=True)
    shutil.copy(here, tmp_path / "config" / "naavik" / "hosts.yaml")
    monkeypatch.setenv("XDG_CONFIG_HOME", str(tmp_path / "config"))
    batch_dir, receipt = launch(repo(tmp_path, session(tmp_path / "progress", max_iterations=1_000_000), [1]),
                                here, capsys)
    wait_for(lambda: (batch_dir / "tasks" / "cpu" / "seeds" / "000" / "sessions").exists(),
             "the experiment to start")
    yield batch_dir, receipt
    assert HostSubmitter(LocalExecutor()).cancel(receipt["nodes"]["group-cpu"]["job_ref"]).ok


def test_the_hosts_are_listed_as_the_hosts_file_names_them(api, busy_host):
    listed = api.get("/api/v1/hosts")
    assert listed.status_code == 200, listed.text
    assert listed.json()["items"] == [{"name": "cluster", "transport": "local", "scheduler": "host",
                                       "problem": None}]


def test_a_hosts_usage_is_what_naavik_hosts_shows(api, busy_host, capsys):
    batch_dir, receipt = busy_host
    served = api.get("/api/v1/hosts/cluster/usage")
    assert served.status_code == 200, served.text
    usage = served.json()
    assert naavik_cli(["hosts", "cluster", "--json"]) == 0
    cli = json.loads(capsys.readouterr().out)
    assert usage["gpus"] == cli["gpus"] and usage["gpu_problem"] is None
    (job,) = usage["jobs"]
    assert job["job"] == f"{receipt['nodes']['group-cpu']['job_ref']}_0" and job["state"] == "running"
    assert (job["mission"], job["experiment"]) == (batch_dir.name, "cpu/seeds/000")
    assert usage["gpus"][0]["busy_outside"]
    assert any("uses earlier names" in warning for warning in usage["warnings"])   # the hosts file's


def test_a_host_not_in_the_hosts_file_is_refused_naming_those_it_has(api, busy_host):
    refused = api.get("/api/v1/hosts/nowhere/usage")
    assert (refused.status_code, refused.json()["code"]) == (422, "invalid")
    assert "host 'nowhere' not found (have: cluster)" in refused.json()["message"]


def test_a_job_of_a_launch_made_under_an_earlier_hostname_is_named_by_its_launch(api, busy_host):
    batch_dir, _ = busy_host
    path = os.path.join(os.environ["XDG_STATE_HOME"], "naavik", "submissions", f"{batch_dir.name}.json")
    with open(path) as file:
        receipt = json.load(file)
    with open(path, "w") as file:
        json.dump({**receipt, "target": {"transport": "local", "host": "earlier-container"}}, file)
    (job,) = api.get("/api/v1/hosts/cluster/usage").json()["jobs"]
    assert (job["mission"], job["experiment"]) == (batch_dir.name, "cpu/seeds/000")
