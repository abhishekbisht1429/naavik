"""JSON text with every mapping's keys in order, those of a mapping mixing numbers and texts too."""

import hashlib
import json

import pytest

from naavik.launcher.names import hash_value
from naavik.runs.registry import config_sha256
from naavik.sorted_json import sorted_json

MIXED = {"stages": {"name": "a", 3: "b", 1.5: "c", "2": "d"}, "list": [{4: 1, "x": {5: 2, "y": 3}}]}


@pytest.mark.parametrize("value", [
    {"b": 1, "a": {"d": [1, {"z": None, "y": True}], "c": 0.1}},
    {"stages": {10: "b", 9: "a"}},                # numbers alone: by size, as before
    [1, "a", None], "text", {},
])
@pytest.mark.parametrize("options", [{}, {"separators": (",", ":")}, {"indent": 2}])
def test_what_json_orders_by_itself_is_written_as_it_always_was(value, options):
    assert sorted_json(value, **options) == json.dumps(value, sort_keys=True, **options)


def test_the_fingerprint_of_a_launch_is_what_it_always_was():
    config = {"session_config": {"rng_seed": 1}, "optimizer": {"kwargs": {"lr": 0.1}}}
    written = b'{"optimizer":{"kwargs":{"lr":0.1}},"session_config":{"rng_seed":1}}'
    assert hash_value(config) == config_sha256(config) == hashlib.sha256(written).hexdigest()


def test_mixed_keys_are_written_the_same_in_whatever_order_they_came():
    turned = {"list": [{"x": {"y": 3, 5: 2}, 4: 1}], "stages": {"2": "d", 1.5: "c", 3: "b", "name": "a"}}
    assert sorted_json(MIXED) == sorted_json(turned)
    assert hash_value(MIXED) == hash_value(turned)
    assert json.loads(sorted_json(MIXED)) == {
        "stages": {"1.5": "c", "2": "d", "3": "b", "name": "a"}, "list": [{"4": 1, "x": {"5": 2, "y": 3}}]}


def test_another_value_under_a_mixed_key_is_another_text():
    assert hash_value({3: "a", "name": "b"}) != hash_value({3: "c", "name": "b"})
    # `3` and `"3"` are two keys: which has which value is told apart.
    assert sorted_json({3: "a", "3": "b", "x": 0}) != sorted_json({3: "b", "3": "a", "x": 0})
    assert sorted_json({3: "a", "3": "b", "x": 0}) == sorted_json({"x": 0, "3": "b", 3: "a"})


def test_a_value_that_is_not_json_is_refused_or_written_by_default_as_json_does():
    with pytest.raises(TypeError, match="not JSON serializable"):
        sorted_json({"a": object()})
    assert sorted_json({3: 1j, "a": 0}, default=repr) == '{"3": "1j", "a": 0}'
