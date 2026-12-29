"""`runs.views.run_differences`: what differs between two runs, as data
(the text `naavik runs diff` prints is made from it)."""

from pathlib import Path

import yaml

from naavik.runs.registry import Run
from naavik.runs.compare import Change, run_differences
from naavik.runs.views import difference


def run(root: Path, run_id: str, *, config=None, code=None, environment=None, ranks=None) -> Run:
    events = []
    if config is not None:
        name = f"{run_id}-config"
        (root / "configs").mkdir(parents=True, exist_ok=True)
        (root / "configs" / f"{name}.yaml").write_text(yaml.safe_dump(config))
        events.append({"event": "session", "config_sha256": name})
    record = {"code": code, "environment": environment or {}}
    return Run(run_id, root / run_id, record, events, ranks or {})


def test_everything_that_differs_is_named_with_both_sides(tmp_path):
    a = run(tmp_path, "A", config={"lr": 0.1, "seed": 1, "only_a": {}, "same": 3},
            code={"sha": "a" * 40}, environment={"torch": "2.0", "cuda": "12"},
            ranks={0: {"name": "A100"}, 1: {"device": "cuda:1"}})
    b = run(tmp_path, "B", config={"lr": 0.2, "seed": 2, "same": 3, "only_b": None},
            code={"sha": "b" * 40, "dirty": True}, environment={"torch": "2.1"},
            ranks={0: {"name": "H100"}})
    found = run_differences(a, b, tmp_path, ignored=("seed",))
    assert (found.left, found.right) == ("A", "B")
    assert found.code == ({"sha": "a" * 40}, {"sha": "b" * 40, "dirty": True})
    assert found.config == [Change("lr", 0.1, 0.2),
                            Change("only_a", {}, None, in_left=True, in_right=False),
                            Change("only_b", None, None, in_left=False, in_right=True)]
    assert found.environment == [Change("cuda", "12", None, True, False), Change("torch", "2.0", "2.1")]
    assert found.ranks == [Change("0", "A100", "H100"), Change("1", "cuda:1", None, True, False)]
    assert found.not_compared == ["seed"] and found.any
    text = difference(a, b, tmp_path, ignored=("seed",))
    assert f"code    {'a' * 10} | {'b' * 10} (dirty)" in text
    assert f"git diff {'a' * 12} {'b' * 12}" in text
    assert "config  only_a: {} | (absent)" in text and "config  only_b: (absent) | null" in text
    assert "env     cuda: 12 | None" in text and "rank 1  cuda:1 | None" in text
    assert "(not compared, they differ by construction: seed;" in text


def test_runs_that_agree_have_no_differences(tmp_path):
    a = run(tmp_path, "A", config={"lr": 0.1}, code={"sha": "c" * 40}, environment={"x": 1})
    b = run(tmp_path, "B", config={"lr": 0.1}, code={"sha": "c" * 40}, environment={"x": 1})
    found = run_differences(a, b, tmp_path)
    assert not found.any and found.code is None and found.not_compared == []
    assert "no differences in code, config, environment, or devices" in difference(a, b, tmp_path)


def test_a_run_without_a_stored_config_or_code_compares_what_it_has(tmp_path):
    a = run(tmp_path, "A", code={"sha": None, "error": "not a repository"})
    b = run(tmp_path, "B", config={"lr": 0.1}, code={"sha": "d" * 40})
    found = run_differences(a, b, tmp_path)
    assert found.config == [Change("lr", None, 0.1, in_left=False, in_right=True)]
    text = difference(a, b, tmp_path)
    assert "code    ? (see show) |" in text and "git diff" not in text
