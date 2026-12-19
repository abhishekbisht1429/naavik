"""`--limit` is a count: values that would silently mean something else are
refused (a negative limit used to slice off the newest entries)."""

from __future__ import annotations

import pytest

from naavik.cli import main


@pytest.mark.parametrize("argv", [
    ["missions", "--limit", "0"],
    ["missions", "--limit", "-1"],
    ["runs", "list", "--limit", "-2"],
    ["runs", "list", "--limit", "many"],
])
def test_a_limit_that_is_not_a_count_is_refused(argv, capsys):
    with pytest.raises(SystemExit) as exit_info:
        main(argv)
    assert exit_info.value.code == 2
    assert "--limit" in capsys.readouterr().err


def test_runs_list_limit_zero_still_means_all(tmp_path, capsys):
    registry = tmp_path / "registry"
    registry.mkdir()
    assert main(["runs", "list", "--limit", "0", "--registry", str(registry)]) == 0
    assert "no runs" in capsys.readouterr().out
