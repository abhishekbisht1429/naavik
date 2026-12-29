"""Deprecation: `naavik.util.deprecated` for code (the standard decorator),
and `deprecated=` on registration for component names a config uses."""

from __future__ import annotations

import warnings

import pytest

from naavik.components import LifecycleHook, hook
from naavik.session import TrainingSession
from naavik.util import deprecated
from tests.test_utils import build_session


# Code -------------------------------------------------------------------------------------


def test_a_deprecated_function_warns_when_called_and_says_so():
    @deprecated("old() is deprecated; use new()")
    def old():
        return 1

    with pytest.warns(DeprecationWarning, match="use new"):
        assert old() == 1
    assert old.__deprecated__ == "old() is deprecated; use new()"


def test_a_deprecated_method_property_and_class_warn_when_used():
    class Thing:
        @deprecated("Thing.size is deprecated; use length")
        def size(self):
            return 2

        @property
        @deprecated("Thing.width is deprecated; use length")
        def width(self):
            return 3

    @deprecated("Gone is deprecated; use Thing", category=FutureWarning)
    class Gone:
        pass

    with pytest.warns(DeprecationWarning, match="use length"):
        assert Thing().size() == 2
    with pytest.warns(DeprecationWarning, match="use length"):
        assert Thing().width == 3
    with pytest.warns(FutureWarning, match="use Thing"):
        Gone()


# Component names --------------------------------------------------------------------------


def declare(name="old_probe", **registration):
    @hook(name, **registration)
    class Probe(LifecycleHook):
        call_every = 1

        def pre_session(self, session):
            pass

        def post_session(self, session):
            pass

        def pre_iteration_callback(self, session):
            pass

        def post_iteration_callback(self, session):
            pass

    return Probe


def test_building_a_deprecated_component_warns_with_its_replacement(tmp_path):
    declare(deprecated="old_probe is deprecated; use new_probe")
    with pytest.warns(FutureWarning, match="use new_probe") as caught:
        build_session(tmp_path, {"old_probe": {}})
    assert sum("new_probe" in str(w.message) for w in caught) == 1


def test_declaring_or_subclassing_a_deprecated_component_does_not_warn(tmp_path):
    with warnings.catch_warnings():
        warnings.simplefilter("error")
        probe = declare(deprecated="old_probe is deprecated; use new_probe")

        @hook("new_probe")
        class NewProbe(probe):
            pass

        build_session(tmp_path, {"new_probe": {}})     # the subclass is not deprecated


def test_the_same_class_under_another_name_is_not_deprecated(tmp_path):
    probe = declare(deprecated="old_probe is deprecated; use new_probe")
    hook("new_probe")(probe)
    with warnings.catch_warnings():
        warnings.simplefilter("error")
        build_session(tmp_path, {"new_probe": {}})


def test_restoring_a_deprecated_component_warns_and_restores_it(tmp_path):
    declare(deprecated="old_probe is deprecated; use new_probe")
    with pytest.warns(FutureWarning):
        session = build_session(tmp_path, {"old_probe": {}})
    with session:
        next(session)
    with pytest.warns(FutureWarning, match="use new_probe"):
        restored = TrainingSession.from_state(session.get_state())
    assert "old_probe" in {component.name for component in restored.get_all_hooks()}


def test_a_deprecation_must_say_what_replaces_it():
    for given in ("", "  ", 3):
        with pytest.raises(TypeError, match="non-empty string"):
            declare(deprecated=given)


# Deprecations a configuration triggers ----------------------------------------------------

import os
import subprocess
import sys
from pathlib import Path

import naavik
from naavik.components.config import parse_session_config
from naavik.util import ConfigDeprecationWarning

_SRC = str(Path(naavik.__file__).resolve().parents[1])
_ALIASES_MESSAGE = "'aliases' entry is deprecated"


def test_a_deprecated_config_key_warns_with_a_config_deprecation_warning():
    with pytest.warns(ConfigDeprecationWarning, match=_ALIASES_MESSAGE) as caught:
        parse_session_config({"aliases": {}})
    assert all(issubclass(w.category, DeprecationWarning) for w in caught)


def _read_config_in_a_library_module(tmp_path, *python_options, env=None):
    """Run a script that reads a config with a deprecated key from a module
    other than `__main__`, where Python hides a plain DeprecationWarning."""
    (tmp_path / "reads_a_config.py").write_text(
        "from naavik.components.config import parse_session_config\n"
        "parse_session_config({'aliases': {}})\n"
        "from naavik.util import deprecated\n"
        "deprecated('an_api() is deprecated; use another')(lambda: None)()\n"
    )
    environment = {k: v for k, v in os.environ.items() if k != "PYTHONWARNINGS"}
    environment.update({"PYTHONPATH": os.pathsep.join([_SRC, str(tmp_path)]), **(env or {})})
    return subprocess.run(
        [sys.executable, *python_options, "-c", "import reads_a_config"],
        capture_output=True, text=True, env=environment, check=False,
    )


def test_a_deprecated_config_key_is_shown_by_default_and_an_api_deprecation_is_not(tmp_path):
    result = _read_config_in_a_library_module(tmp_path)
    assert result.returncode == 0, result.stderr
    assert _ALIASES_MESSAGE in result.stderr
    assert "ConfigDeprecationWarning" in result.stderr
    assert "an_api() is deprecated" not in result.stderr


def test_warning_options_given_to_python_still_decide(tmp_path):
    turned_into_errors = _read_config_in_a_library_module(tmp_path, "-W", "error::DeprecationWarning")
    assert turned_into_errors.returncode != 0
    assert _ALIASES_MESSAGE in turned_into_errors.stderr

    ignored = _read_config_in_a_library_module(tmp_path, env={"PYTHONWARNINGS": "ignore"})
    assert ignored.returncode == 0, ignored.stderr
    assert _ALIASES_MESSAGE not in ignored.stderr
