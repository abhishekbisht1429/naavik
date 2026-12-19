"""An analysis task keeps, with its source, the config of the training session
that saved its checkpoint (`training_config`, from the checkpoint's manifest):
every setting of that run, where `variant` says only what its launch varied."""

from __future__ import annotations

import json

from naavik.launcher.remote.task import TRAINING_CONFIG, with_training_config
from naavik.session.checkpoint_format import FORMAT_VERSION

TRAINING = {"session_config": {"rng_seed": 7, "max_iterations": 4}, "model": {"lr": 0.1}}


def _checkpoint(tmp_path, manifest: dict | str) -> str:
    directory = tmp_path / "train" / "tasks" / "cpu" / "seeds" / "000" / "checkpoints" / "iteration_4"
    directory.mkdir(parents=True)
    (directory / "manifest.json").write_text(manifest if isinstance(manifest, str) else json.dumps(manifest))
    return str(directory)


def _source(checkpoint) -> dict:
    return {"mission": "train", "experiment": "cpu/seeds/000", "checkpoint": checkpoint, "iteration": 4,
            "variant": [{"address": {"path": ["model", "lr"]}, "value": 0.1}]}


def test_a_task_keeps_the_config_its_checkpoint_was_trained_with_beside_what_its_source_says(tmp_path):
    checkpoint = _checkpoint(tmp_path, {"format_version": FORMAT_VERSION, "iteration": 4, "config": TRAINING})
    source = _source(checkpoint)
    kept = with_training_config(source)
    assert kept == {**source, TRAINING_CONFIG: TRAINING}                     # its seed too, which no launch varied
    assert TRAINING_CONFIG not in source                                     # the planned source is left as it was


def test_a_checkpoint_that_says_no_config_leaves_the_source_as_it_was(tmp_path):
    older = _checkpoint(tmp_path, {"format_version": FORMAT_VERSION, "iteration": 4})
    assert with_training_config(_source(older)) == _source(older)
    single_file = tmp_path / "model.pt"                                     # written before checkpoints had a manifest
    single_file.write_bytes(b"")
    assert with_training_config(_source(str(single_file))) == _source(str(single_file))
    assert with_training_config(_source(None)) == _source(None)             # chosen when the task starts: none yet
    assert with_training_config(None) is None


def test_a_manifest_that_cannot_be_read_is_said_and_the_task_goes_on(tmp_path, capsys):
    broken = _checkpoint(tmp_path, "{not json")
    assert with_training_config(_source(broken)) == _source(broken)
    assert "the training config of its checkpoint is not kept with its source" in capsys.readouterr().out
    newer = _checkpoint(tmp_path / "newer", {"format_version": FORMAT_VERSION + 1, "config": TRAINING})
    assert with_training_config(_source(newer)) == _source(newer)
    assert "format version" in capsys.readouterr().out
