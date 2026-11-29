"""A YAML file changed the way a person would: only what differs is
rewritten, comments and the rest's text kept; never overwritten blindly."""

import hashlib

import pytest
import yaml

from naavik.config_files import yaml_loader
from naavik.launcher.errors import PlanError, ProblemKind
from naavik.yaml_edit import write_mapping

MISSION = """\
# a mission
name: sweep   # its name
jobs:
  gpu:
    per_experiment: {gpus: 1}
    recipes:
      - name: base    # the baseline
        overrides:
          - {path: optimizer.lr, value: 0.1}
      - name: other
"""


def sha(text: str) -> str:
    return hashlib.sha256(text.encode()).hexdigest()


def read(path):
    return yaml.load(path.read_text(), Loader=yaml_loader())


def test_only_what_differs_is_rewritten_and_every_comment_is_kept(tmp_path):
    path = tmp_path / "mission.yaml"
    path.write_text(MISSION)
    new = yaml.safe_load(MISSION)
    new["jobs"]["gpu"]["recipes"][0]["vary"] = [{"path": "session_config.rng_seed", "values": [1, 2]}]
    del new["jobs"]["gpu"]["per_experiment"]
    new["note"] = "why"
    written = write_mapping(path, new, expected_sha256=sha(MISSION))
    text = path.read_text()
    assert written == sha(text) and read(path) == new
    for kept in ("# a mission", "name: sweep   # its name", "- name: base    # the baseline",
                 "- {path: optimizer.lr, value: 0.1}"):
        assert kept in text
    assert "per_experiment" not in text


def test_a_string_the_loader_would_read_as_something_else_stays_a_string(tmp_path):
    path = tmp_path / "new.yaml"
    new = {"lr": "3e-4", "flag": "yes", "padded": " x", "empty": "", "list": [1, {"b": "on"}]}
    write_mapping(path, new, expected_sha256=None)
    assert read(path) == new


def test_a_file_is_never_overwritten_without_the_hash_it_was_read_with(tmp_path):
    path = tmp_path / "mission.yaml"
    path.write_text(MISSION)
    for expected in (None, sha("something else")):
        with pytest.raises(PlanError) as refused:
            write_mapping(path, {"name": "x"}, expected_sha256=expected)
        assert refused.value.located[0].kind is ProblemKind.CONFLICT
    assert path.read_text() == MISSION
    with pytest.raises(PlanError, match="no longer exists"):
        write_mapping(tmp_path / "gone.yaml", {"name": "x"}, expected_sha256=sha(MISSION))


def test_a_check_that_refuses_the_bytes_writes_nothing(tmp_path):
    path = tmp_path / "mission.yaml"
    path.write_text(MISSION)

    def refuse(data: bytes) -> None:
        assert b"note: why" in data
        raise PlanError(["not a valid mission"])

    with pytest.raises(PlanError, match="not a valid mission"):
        write_mapping(path, {**yaml.safe_load(MISSION), "note": "why"}, expected_sha256=sha(MISSION),
                      check=refuse)
    assert path.read_text() == MISSION and not list(tmp_path.glob("*.tmp"))


def test_a_file_that_is_not_a_mapping_is_not_written_as_one(tmp_path):
    path = tmp_path / "list.yaml"
    path.write_text("- a\n- b\n")
    with pytest.raises(PlanError, match="does not hold a mapping"):
        write_mapping(path, {"a": 1}, expected_sha256=sha("- a\n- b\n"))
