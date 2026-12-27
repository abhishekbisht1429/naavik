"""`ask_at_launch`: a value a session file leaves to whoever launches it. The file as written checks clean, with
a note of what it asks; a session built from it directly is refused, naming the place."""

from __future__ import annotations

import importlib
import sys

import pytest

from tests.session import check_components
from naavik.session import TrainingSession, check_session_config
from naavik.session.ask_at_launch import ASK_AT_LAUNCH, asked_in, place_text

PACKAGE = "tests.session.check_components"


@pytest.fixture(autouse=True)
def components():
    """Registered again for each test (the suite resets registrations)."""
    importlib.reload(sys.modules.get(PACKAGE) or importlib.import_module(PACKAGE))
    check_components.CONSTRUCTED.clear()
    yield
    check_components.CONSTRUCTED.clear()


def config(tmp_path, settings=None, **components):
    data = {"session_config": {"rng_seed": 1, "sessions_dir": str(tmp_path), "max_iterations": 1,
                               "components_package": PACKAGE, "show_execution_graph": False, **(settings or {})}}
    data.update(components)
    return data


def test_every_place_asked_is_found_where_it_is_written():
    session = {"a": {"lr": ASK_AT_LAUNCH, "steps": [1, {"size": ASK_AT_LAUNCH}]}, "b": "ask_at_launch_later", "c": ASK_AT_LAUNCH}
    assert [place_text(at) for at in asked_in(session)] == ["a.lr", "a.steps[1].size", "c"]


def test_a_file_that_asks_a_value_checks_clean_and_says_what_it_asks(tmp_path):
    result = check_session_config(config(tmp_path, needs_counted={}, counted={"size": ASK_AT_LAUNCH}))
    assert result.problems == []
    (note,) = result.notes
    assert "asked at launch" in note and "counted.size" in note
    assert check_components.CONSTRUCTED == []


def test_what_it_does_not_ask_is_checked_as_before(tmp_path):
    asked = config(tmp_path, counted={"size": ASK_AT_LAUNCH}, countd={})
    (problem,) = check_session_config(asked).problems
    assert "'countd'" in problem


def test_a_session_setting_may_be_asked_but_not_where_its_components_come_from(tmp_path):
    result = check_session_config(config(tmp_path, {"rng_seed": ASK_AT_LAUNCH, "max_iterations": ASK_AT_LAUNCH},
                                         counted={"size": 2}))
    assert result.problems == [] and "session_config.rng_seed" in result.notes[0]
    (problem,) = check_session_config(config(tmp_path, {"components_package": ASK_AT_LAUNCH})).problems
    assert "components_package cannot be asked at launch" in problem


def test_a_session_is_not_built_from_a_value_nobody_gave(tmp_path):
    with pytest.raises(ValueError, match=r"counted\.size is asked at launch \(ask_at_launch\).*--override counted\.size=VALUE"):
        TrainingSession(config(tmp_path, needs_counted={}, counted={"size": ASK_AT_LAUNCH}))
    assert check_components.CONSTRUCTED == []
    TrainingSession(config(tmp_path, needs_counted={}, counted={"size": 2}))        # given: built as ever
