"""`reporting.sources.tensorboard_command`: the command showing a report's
sessions in TensorBoard, each under its name, as TensorBoard reads it."""

import os
import shlex

from tensorboard.backend.event_processing.data_ingester import _parse_event_files_spec

from naavik.reporting.sources import tensorboard_command


def read_by_tensorboard(command: str) -> dict:
    """What TensorBoard would show: each directory and its name."""
    words = shlex.split(command)
    assert words[:2] in (["tensorboard", "--logdir"], ["tensorboard", "--logdir_spec"]) and len(words) == 3
    if words[1] == "--logdir":
        return {os.path.realpath(words[2]): None}
    return _parse_event_files_spec(words[2])


def test_each_session_is_shown_under_its_name(tmp_path):
    sessions = {"cpu/seeds/000": str(tmp_path / "m1" / "a"), "cpu/seeds/001": str(tmp_path / "m1" / "b"),
                "01JDX0000000000000000000AB": str(tmp_path / "runs" / "s 1")}
    assert read_by_tensorboard(tensorboard_command(sessions)) == {
        os.path.realpath(directory): name for name, directory in sessions.items()}


def test_names_are_made_readable_and_unique_and_one_session_needs_none(tmp_path):
    shown = read_by_tensorboard(tensorboard_command({
        "a:b,c": str(tmp_path / "x:1"), "/abs": str(tmp_path / "y"), "a_b_c": str(tmp_path / "z")}))
    assert shown == {os.path.realpath(tmp_path / "x:1"): "a_b_c", os.path.realpath(tmp_path / "y"): "abs",
                     os.path.realpath(tmp_path / "z"): "a_b_c-2"}
    assert read_by_tensorboard(tensorboard_command({"only": str(tmp_path / "one")})) == {
        os.path.realpath(tmp_path / "one"): None}
    assert tensorboard_command({}) is None


def test_the_same_directory_is_shown_once_and_a_comma_in_a_path_shows_their_parent(tmp_path):
    assert read_by_tensorboard(tensorboard_command({"a": str(tmp_path / "s"), "b": str(tmp_path / "s")})) == {
        os.path.realpath(tmp_path / "s"): None}
    shown = read_by_tensorboard(tensorboard_command({"a": str(tmp_path / "p,q"), "b": str(tmp_path / "r")}))
    assert shown == {os.path.realpath(tmp_path): None}
