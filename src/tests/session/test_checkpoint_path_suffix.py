"""A checkpoint path ending in `.tmp` (the suffix of an unfinished save) is
refused when saving, instead of being written and then refused when read."""

from __future__ import annotations

import pytest

from naavik.components.builtin import Checkpointer
from naavik.session import TrainingSession
from naavik.session.checkpoint_format import CheckpointFormatError
from tests.test_utils import make_config


def test_a_checkpoint_path_ending_in_tmp_is_refused_when_saving(tmp_path):
    session = TrainingSession(make_config(tmp_path / "sessions", max_iterations=1))
    with session:
        next(session)
        with pytest.raises(CheckpointFormatError, match="must not end in '.tmp'"):
            Checkpointer.save_checkpoint(session, tmp_path / "saved.tmp")
        assert not (tmp_path / "saved.tmp").exists()
        saved = Checkpointer.save_checkpoint(session, tmp_path / "saved")
    assert Checkpointer.load_checkpoint(saved).iteration == 1
