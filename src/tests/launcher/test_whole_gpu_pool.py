"""A session launched directly holds every GPU of its host's pool: the
runner waits for all of it, hands all of it over, and refuses a pool that
became too small for the session (a resume is checked the same way)."""

from __future__ import annotations

import os

import pytest

from naavik.launcher.config.schema import Resources
from naavik.launcher.scheduler.host import HostDialect, HostSettings
from tests.launcher.test_builtin_gpu_scheduler import _limited
from tests.launcher.test_host_dialect import _directives, _task_set
from tests.launcher.test_host_runner import (  # noqa: F401 (fixture)
    host,
    intervals,
    job,
    submit,
    wait_final,
    wait_for,
)

WHOLE = Resources(None, None, "all", None, None, {}, min_gpus=2)


def with_minimum(path, count):
    lines = path.read_text().splitlines()
    lines.insert(1, f"#TFHOST min-gpus={count}")
    path.write_text("\n".join(lines) + "\n")
    return path


@pytest.mark.parametrize("pool, limit, held", [("all", None, "GPU-a,GPU-b"), ("1", None, "GPU-b"), ("all", 1, "GPU-a"),
                                               ("all", 5, "GPU-a,GPU-b")])
def test_the_session_holds_the_whole_pool(host, pool, limit, held):
    batch, started = host
    script = job(batch, "g", "true", gpus="all", pool=pool)
    data = wait_final(submit(batch, started, script if limit is None else _limited(script, limit)))
    assert data["elements"] == {"0": "completed"}
    assert intervals(batch)[("g", 0)][2] == held


def test_an_empty_pool_runs_without_gpus(host):
    batch, started = host
    data = wait_final(submit(batch, started, job(batch, "g", "true", gpus="all", pool="")))
    assert data["elements"] == {"0": "completed"}
    assert not intervals(batch)[("g", 0)][2]


def test_it_waits_until_all_of_the_pool_is_free(host):
    batch, started = host
    submit(batch, started, job(batch, "one", "sleep 2", gpus=1, pool="all"))
    wait_for(lambda: ("one", 0) in intervals(batch), "the first job to hold a GPU")
    wait_final(submit(batch, started, job(batch, "two", "true", gpus="all", pool="all")))
    spans = intervals(batch)
    assert spans[("two", 0)][0] >= spans[("one", 0)][1] and spans[("two", 0)][2] == "GPU-a,GPU-b"


def test_a_pool_too_small_for_the_session_fails_with_the_reason(host):
    batch, started = host
    data = wait_final(submit(batch, started, with_minimum(job(batch, "g", "true", gpus="all", pool="0"), 2)))
    assert data["elements"] == {"0": "failed"}
    assert "requests 2 GPU(s) per experiment, but at most 1" in data["error"]
    assert not intervals(batch)


def test_a_machine_without_gpus_runs_what_needs_none(host, tmp_path, monkeypatch):
    empty = tmp_path / "no-gpus-bin"
    empty.mkdir()
    (empty / "nvidia-smi").write_text("#!/bin/sh\nexit 127\n")
    (empty / "nvidia-smi").chmod(0o755)
    monkeypatch.setenv("PATH", f"{empty}{os.pathsep}{os.environ['PATH']}")
    batch, started = host
    assert wait_final(submit(batch, started, job(batch, "a", "true", gpus="all", pool="all")))["elements"] == {"0": "completed"}
    data = wait_final(submit(batch, started, job(batch, "b", "true", gpus="all", pool="0")))
    assert data["elements"] != {"0": "completed"} and "cannot use the GPU pool" in data["error"]


def test_the_script_and_the_checks_carry_the_pool_and_its_minimum():
    directives = _directives(HostDialect(HostSettings()).render(_task_set(resources=WHOLE), "b", "/b", ["run"], None))
    assert (directives["gpus"], directives["min-gpus"]) == ("all", "2")
    assert HostDialect(HostSettings(gpus=2)).check_resources(WHOLE, "jobs.g") == []
    (problem,) = HostDialect(HostSettings(gpus=1)).check_resources(WHOLE, "jobs.g")
    assert "requests 2 GPU(s)" in problem
