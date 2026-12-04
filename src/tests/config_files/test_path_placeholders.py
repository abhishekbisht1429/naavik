"""Path placeholders (`${path:NAME}`) in config files: found, filled, and
refused by everything that does not ask for them."""

from __future__ import annotations

import pickle

import pytest

from naavik.config_files import (
    ConfigFileError,
    PathPlaceholder,
    UnfilledPathError,
    check_no_interpolation,
    fill_paths,
    load_config,
    load_session,
    path_placeholders,
    unescape,
)


def _file(root, text, name="train.yaml"):
    path = root / name
    path.write_text(text, encoding="utf-8")
    return path


def test_placeholders_are_found_wherever_they_stand():
    config = {"data": {"root": "${path:imagenet}/train", "also": ["x", "${path:a}:${path:b-2}"]}, "n": 1}
    assert path_placeholders(config) == [
        PathPlaceholder("data.root", "imagenet"),
        PathPlaceholder("data.also.[1]", "a"), PathPlaceholder("data.also.[1]", "b-2")]


def test_filling_replaces_placeholders_and_nothing_else():
    config = {"root": "${path:a}/train", "items": ["${path:a}:${path:b}", 3, None], "note": "\\${path:a}"}
    filled = fill_paths(config, {"a": "/x", "b": "/y", "unused": "/z"}, "here")
    assert filled == {"root": "/x/train", "items": ["/x:/y", 3, None], "note": "\\${path:a}"}
    assert config["root"] == "${path:a}/train"
    check_no_interpolation(filled, "here")
    assert unescape(filled)["note"] == "${path:a}"


def test_a_config_without_placeholders_is_the_same_filled():
    assert fill_paths({"lr": 0.1, "names": ["a"]}, {}, "here") == {"lr": 0.1, "names": ["a"]}


def test_filling_names_every_placeholder_without_a_path():
    with pytest.raises(UnfilledPathError, match=r"here: .*\$\{path:b\} \(y\).*\$\{path:c\} \(z\.k\)") as caught:
        fill_paths({"x": "${path:a}", "y": "${path:b}", "z": {"k": "${path:c}/${path:b}"}}, {"a": "/x"}, "here")
    assert caught.value.names == ("b", "c")
    assert caught.value.unfilled[0] == PathPlaceholder("y", "b")
    copied = pickle.loads(pickle.dumps(caught.value))
    assert (str(copied), copied.unfilled) == (str(caught.value), caught.value.unfilled)


@pytest.mark.parametrize("text", [
    "${path:}", "${path: a}", "${path:a b}", "${path:a.b}", "${path}", "${Path:a}", "${oc.env:HOME}",
    "${path:a}/${other}", "$${path:a}{x} ${", "${path:${path:a}}",
])
def test_every_other_interpolation_is_refused_with_placeholders_allowed(text):
    with pytest.raises(ConfigFileError, match="interpolation") as caught:
        check_no_interpolation({"a": text}, "here", allow_path_placeholders=True)
    assert not isinstance(caught.value, UnfilledPathError)


def test_a_filled_path_cannot_complete_another_placeholder():
    filled = fill_paths({"a": "${path:${path:b}}"}, {"b": "/x"}, "here")
    with pytest.raises(ConfigFileError, match="interpolation"):
        check_no_interpolation(filled, "here")


def test_a_bare_string_is_located_too():
    with pytest.raises(UnfilledPathError, match=r"\(value\)"):
        check_no_interpolation("${path:a}", "here")


@pytest.mark.parametrize("load", [load_session, load_config])
def test_a_session_file_with_placeholders_is_refused_by_default(tmp_path, load):
    path = _file(tmp_path, "data:\n  root: ${path:imagenet}/train\n")
    with pytest.raises(UnfilledPathError, match=r"train\.yaml: .*\$\{path:imagenet\} \(data\.root\)"):
        load(path)


@pytest.mark.parametrize("text", [
    "root: ${path:imagenet}/train\n",
    "sessions:\n- root: ${path:imagenet}/train\n",
])
def test_a_caller_may_ask_for_the_placeholders(tmp_path, text):
    path = _file(tmp_path, text)
    assert load_session(path, allow_path_placeholders=True).session == {"root": "${path:imagenet}/train"}


def test_included_files_follow_the_same_rule(tmp_path):
    _file(tmp_path, "data:\n  root: ${path:imagenet}\n", "inner.yaml")
    _file(tmp_path, "includes: [inner.yaml]\n", "data.yaml")
    path = _file(tmp_path, "includes: [data.yaml]\nname: x\n")
    with pytest.raises(UnfilledPathError, match=r"inner\.yaml .*included via"):
        load_session(path)
    assert load_session(path, allow_path_placeholders=True).session == {
        "data": {"root": "${path:imagenet}"}, "name": "x"}


@pytest.mark.parametrize("text", [
    'includes: ["${path:shared}/data.yaml"]\n',
    'sessions:\n- includes: ["${path:shared}/data.yaml"]\n',
])
def test_an_included_file_cannot_be_named_by_a_placeholder(tmp_path, text):
    path = _file(tmp_path, text)
    with pytest.raises(ConfigFileError, match="includes cannot have path placeholders") as caught:
        load_session(path, allow_path_placeholders=True)
    assert not isinstance(caught.value, UnfilledPathError)


def test_other_interpolation_in_a_file_is_refused_with_placeholders_allowed(tmp_path):
    path = _file(tmp_path, "root: ${path:a}\nlr: ${common.lr}\n")
    with pytest.raises(ConfigFileError, match=r"lr is '\$\{common\.lr\}'; interpolation"):
        load_session(path, allow_path_placeholders=True)
