"""`read_yaml` reads YAML as session files are read, through OmegaConf's
public API, whatever OmegaConf version is installed; the editor's scalars
(`scalar_texts`) are tagged as that read types them."""

from __future__ import annotations

import math

import pytest
import yaml
from omegaconf import OmegaConf

from naavik.config_files import load_session, read_yaml
from naavik.launcher.config.edits import scalar_texts

#: Scalars whose reading differs between YAML readers.
SCALARS = [
    "3e-4", "1e3", "-1.5E+2", "1_000.5", "1.", "-.5", ".inf", "-.Inf", "1_000", "0x10", "0o17",
    "+1", "1:30", "2026-11-29", "2026-11-29T10:00:00Z", "yes", "on", "True", "off", "~", "null",
    "NULL", "'3e-4'", '"1.5"', "'yes'", "${a.b}", "\\${a}", "plain text", "''",
]

DOCUMENTS = [
    "a: 3e-4\nb: [1e3, 2026-11-29, yes, ~, '1.5']\nc: {d: .inf, e: '${a}'}\nf: ${a}\n",
    "- 1\n- 2e3\n- {x: on}\n",
    "---\nkey: value\n",
    "base: &base {lr: 1e-3}\nother: *base\nmerged:\n  <<: *base\n  wd: 0.05\n",
    "text: |\n  line one\n  line two\nfolded: >\n  folded\n  text\n",
    "1: int key\ntrue: bool key\n1.5: float key\n",
]


def _same(read, expected) -> bool:
    """Equal, and of the same type all the way down (NaN equals NaN)."""
    if type(read) is not type(expected):
        return False
    if isinstance(read, dict):
        return list(read) == list(expected) and all(_same(read[k], expected[k]) for k in read)
    if isinstance(read, list):
        return len(read) == len(expected) and all(map(_same, read, expected))
    if isinstance(read, float) and math.isnan(read):
        return math.isnan(expected)
    return read == expected


@pytest.mark.parametrize("text", DOCUMENTS)
def test_a_document_reads_as_omegaconf_reads_it(text):
    expected = OmegaConf.to_container(OmegaConf.create(text), resolve=False)
    assert _same(read_yaml(text), expected)
    assert _same(read_yaml(text.encode("utf-8")), expected)


@pytest.mark.parametrize("text", [*SCALARS, ".nan"])
def test_one_scalar_reads_as_the_same_value_in_a_document(text):
    expected = OmegaConf.to_container(OmegaConf.create(f"value: {text}\n"), resolve=False)["value"]
    assert _same(read_yaml(text), expected)


def test_a_block_scalar_alone_reads_as_its_text():
    assert read_yaml("|\n  line one\n  line two\n") == "line one\nline two\n"


@pytest.mark.parametrize("text", ["", "# only a comment\n", "---\n"])
def test_an_empty_text_reads_as_none(text):
    assert read_yaml(text) is None


@pytest.mark.parametrize("text", [
    "a: 1\na: 2\n",              # a key written twice
    "a: [1\n",                   # not YAML
    "--- 1\n--- 2\n",            # two documents
    "a: !custom x\n",            # an unknown tag
    "null: x\n",                 # a key OmegaConf refuses
    "a: !!set {x}\n",            # a value OmegaConf refuses
])
def test_what_does_not_read_raises_a_yaml_error(text):
    with pytest.raises(yaml.YAMLError):
        read_yaml(text)


SESSION = """\
session_config:
  max_iterations: 1_000
  note: '3e-4'
  started: 2026-11-29
  enabled: yes
  missing: ~
optimizer:
  lr: 3e-4
  betas: [0.9, 1e-1]
defaults: &defaults {wd: 5e-2}
scheduler:
  <<: *defaults
  warmup: 10
"""


def _at(value, path):
    for part in path:
        value = value[part]
    return value


def test_each_scalar_is_tagged_as_the_session_reads_it(tmp_path):
    path = tmp_path / "session.yaml"
    path.write_text(SESSION, encoding="utf-8")
    session = load_session(path).session
    texts = scalar_texts(SESSION.encode("utf-8"))
    tags = {"null": type(None), "bool": bool, "int": int, "float": float, "str": str}
    assert texts, "the session has scalars"
    for place, scalar in texts.items():
        assert type(_at(session, place)) is tags[scalar.tag], place
    assert {place: scalar.text for place, scalar in texts.items()
            if place[0] == "optimizer"} == {("optimizer", "lr"): "3e-4",
                                            ("optimizer", "betas", 0): "0.9",
                                            ("optimizer", "betas", 1): "1e-1"}
    assert texts[("session_config", "note")].tag == "str"
    assert texts[("session_config", "started")].tag == "str"


def test_a_merged_value_is_found_once_where_it_is_written():
    texts = scalar_texts(SESSION.encode("utf-8"))
    assert texts[("defaults", "wd")].tag == "float"
    assert not any("<<" in place for place in texts)
    assert ("scheduler", "warmup") in texts


def test_a_key_that_reads_as_a_number_is_found_by_its_text():
    texts = scalar_texts(b"steps:\n  1: 3e-4\n  '2': x\n")
    assert texts[("steps", "1")].tag == "float" and texts[("steps", "2")].tag == "str"
