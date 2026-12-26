"""Mission files compared as plans (`naavik.comparison.plans`): line by line, matched by name."""

from __future__ import annotations

from naavik.comparison.plans import ABSENT, plans_compared, text_difference


def plan(*, time="10:00", rates=(0.001, 0.0001), extra_job=False) -> dict:
    made = {"name": "sweep", "jobs": {"probes": {"time": time, "recipes": [
        {"name": "lr", "config_file": "configs/train.yaml",
         "vary": [{"component": "optimizer", "path": "optimizer.kwargs.lr", "values": list(rates)},
                  {"path": "session_config.rng_seed", "values": [1, 2]}]}]}}}
    if extra_job:
        made["jobs"]["long"] = {"time": "2:00:00", "recipes": [{"name": "one", "config_file": "configs/train.yaml"}]}
    return made


def test_plans_are_compared_line_by_line_matched_by_name():
    found = plans_compared([plan(), plan(time="20:00", rates=(0.001, 0.0001, 0.00003), extra_job=True)])

    lines = {line.path: line for line in found.lines}
    # A job by its name, a recipe by its name, a varied setting by the setting it names.
    rates = lines["jobs", "probes", "recipes", "lr", "vary", "optimizer: optimizer.kwargs.lr", "values"]
    assert rates.values == ([0.001, 0.0001], [0.001, 0.0001, 0.00003]) and rates.differs
    assert lines["jobs", "probes", "time"].groups == ((0,), (1,))
    seeds = lines["jobs", "probes", "recipes", "lr", "vary", "session_config.rng_seed", "values"]
    assert seeds.groups == ((0, 1),) and not seeds.differs
    # A job only one plan has: the other does not say it.
    only = lines["jobs", "long", "time"]
    assert only.values == (ABSENT, "2:00:00") and only.groups == ((0,), (1,))


def test_among_several_plans_each_line_says_who_agrees_and_a_side_without_a_plan_is_in_no_group():
    found = plans_compared([plan(), None, plan(time="20:00"), plan()])

    (time,) = [line for line in found.lines if line.path == ("jobs", "probes", "time")]
    assert time.groups == ((0, 3), (2,))
    assert time.values[1] is ABSENT


def test_two_files_texts_are_compared_line_by_line(tmp_path):
    (tmp_path / "a.yaml").write_text("name: sweep\ntime: '10:00'\n")
    (tmp_path / "b.yaml").write_text("name: sweep\ntime: '20:00'\n")

    found = text_difference("file:a.yaml", "file:b.yaml", root=tmp_path)

    assert not found.same and found.problems == ()
    assert "-time: '10:00'" in found.difference and "+time: '20:00'" in found.difference
    assert found.difference.startswith("--- file:a.yaml\n+++ file:b.yaml\n")
    same = text_difference("file:a.yaml", "file:a.yaml", root=tmp_path)
    assert same.same and same.difference == ""


def test_a_text_that_cannot_be_read_is_said_and_nothing_outside_the_repository_is_read(tmp_path):
    root = tmp_path / "repo"
    root.mkdir()
    (root / "a.yaml").write_text("name: sweep\n")
    (tmp_path / "secret.yaml").write_text("token: 1\n")

    found = text_difference("file:a.yaml", "file:../secret.yaml", root=root)

    assert not found.same and found.difference == ""
    assert found.problems == ("file:../secret.yaml: ../secret.yaml is not in the repository",)
    (missing,) = text_difference("file:a.yaml", "file:gone.yaml", root=root).problems
    assert missing.startswith("file:gone.yaml: gone.yaml cannot be read")
