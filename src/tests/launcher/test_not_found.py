"""`NotFound`: what was asked for does not exist, told apart by its type
(still an HpcError, and a LookupError where a lookup raised one)."""

import os

import pytest

from naavik.launcher.actions.receipts import load_receipt
from naavik.launcher.errors import Ambiguous, HpcError, NotFound
from naavik.runs.ids import new_run_id
from naavik.runs.registry import find_run


def test_a_mission_without_a_receipt_is_not_found(tmp_path):
    with pytest.raises(NotFound, match="no receipt for nowhere") as caught:
        load_receipt("nowhere", tmp_path)
    assert isinstance(caught.value, HpcError) and isinstance(caught.value, LookupError)


def test_a_damaged_receipt_is_an_error_but_not_a_missing_one(tmp_path):
    (tmp_path / "broken.json").write_text("{")
    with pytest.raises(HpcError, match="not valid JSON") as caught:
        load_receipt("broken", tmp_path)
    assert not isinstance(caught.value, NotFound)


def test_a_run_prefix_matching_nothing_is_not_found_and_two_runs_are_ambiguous(tmp_path):
    for _ in range(2):
        os.makedirs(tmp_path / new_run_id())
    with pytest.raises(NotFound, match="no run with an id starting with 'ZZZZ'"):
        find_run(tmp_path, "zzzz")
    with pytest.raises(Ambiguous, match="2 runs") as caught:
        find_run(tmp_path, "")
    assert isinstance(caught.value, LookupError) and not isinstance(caught.value, NotFound)
