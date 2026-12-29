"""How a quantity of an analysis is combined over its batches, as chosen
where results are shown (`actions.combine_choices`): kept on this machine
as an event store read by folding (the latest choice wins), each for a
quantity of an analysis session file of one repository."""

from __future__ import annotations

import pytest

from naavik.launcher.actions.combine_choices import choices_dir, choose_combine, combine_choices
from naavik.launcher.errors import HpcError
from naavik.quantities import CombineChoice

PROBE = "configs/probe.yaml"


@pytest.fixture
def state(tmp_path, monkeypatch):
    monkeypatch.setenv("XDG_STATE_HOME", str(tmp_path / "state"))
    return tmp_path / "state"


def test_the_latest_choice_for_a_quantity_of_a_session_file_stands(state, tmp_path):
    repository = tmp_path / "project"
    assert combine_choices(repository) == {}                                   # nothing chosen: nothing is kept
    choose_combine(repository, PROBE, "loss", CombineChoice("mean", weight="n"))
    choose_combine(repository, PROBE, "acts", CombineChoice("concat", sample_axis="sample"))
    choose_combine(repository, "configs/other.yaml", "loss", CombineChoice("none"))
    now = choose_combine(repository, PROBE, "loss", CombineChoice("sum"))
    assert now == combine_choices(repository) == {
        (PROBE, "loss"): CombineChoice("sum"), (PROBE, "acts"): CombineChoice("concat", sample_axis="sample"),
        ("configs/other.yaml", "loss"): CombineChoice("none")}
    assert choices_dir() == state / "naavik" / "presentation" and (choices_dir() / "events.jsonl").is_file()


def test_a_choice_removed_is_gone_and_one_made_again_stands(state, tmp_path):
    repository = tmp_path / "project"
    choose_combine(repository, PROBE, "loss", CombineChoice("max"))
    assert choose_combine(repository, PROBE, "loss", None) == {}
    assert choose_combine(repository, PROBE, "never chosen", None) == {}       # removing nothing is not refused
    assert choose_combine(repository, PROBE, "loss", CombineChoice("last")) == {(PROBE, "loss"): CombineChoice("last")}


def test_a_choice_is_for_one_repository_however_its_path_is_written(state, tmp_path):
    here, there = tmp_path / "here", tmp_path / "there"
    choose_combine(here, PROBE, "loss", CombineChoice("mean"))
    choose_combine(there, PROBE, "loss", CombineChoice("max"))
    assert combine_choices(here / "configs" / "..") == {(PROBE, "loss"): CombineChoice("mean")}
    assert combine_choices(str(there)) == {(PROBE, "loss"): CombineChoice("max")}


@pytest.mark.parametrize("session_file, quantity", [("", "loss"), (PROBE, " "), (None, "loss")])
def test_a_choice_that_names_no_session_file_or_quantity_is_refused(state, tmp_path, session_file, quantity):
    with pytest.raises(HpcError, match="a combine strategy is chosen for a quantity of an analysis session file"):
        choose_combine(tmp_path, session_file, quantity, CombineChoice("mean"))
    assert combine_choices(tmp_path) == {}


@pytest.mark.parametrize("given, said", [
    ({"combine": "median"}, "combine is one of mean, sum, min, max, last, concat, none; got 'median'"),
    ({"combine": "sum", "weight": "n"}, "a weight is what a mean weighs each value by: with combine 'sum' it has no use"),
    ({"combine": "mean", "weight": "n", "sample_axis": "sample"}, "a sample axis or a weight, not both"),
    ({"combine": "mean", "weight": ""}, "weight is a non-empty name; got ''"),
])
def test_a_choice_that_does_not_read_is_refused_saying_why(given, said):
    with pytest.raises(ValueError, match=said):
        CombineChoice(**given)
