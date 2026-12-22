"""Analyses of training runs from launches that varied different settings (one
its seed, one not): each is compared by its training run's value of every
setting some source's launch varied and of every seed key, read from the
training config its record keeps (`source.training_config`) where its own
launch did not vary it; only where the sources differ in it."""

from __future__ import annotations

import json

from naavik.reporting import discover_sessions, summarize_sessions
from naavik.reporting.summary import DEFAULT_IGNORED_KEYS

from .helpers import config, losses, write_session

LR = {"component": "optimizer", "path": ["optimizer", "kwargs", "lr"]}
SEED = {"path": ["session_config", "rng_seed"]}
INTO = {"component": "trained_model", "path": ["model_checkpoint_path"]}
SEED_COLUMN, LR_COLUMN = "source session_config.rng_seed", "source optimizer:optimizer.kwargs.lr"


def trained(lr, seed) -> dict:
    """A training session's config, as its checkpoint's manifest keeps it."""
    return config(lr=lr, seed=seed)


def analysis(root, name, *, variant, training=None, iteration=6000):
    """An analysis run (`eval/<name>`) of a checkpoint whose launch varied `variant`
    ([(address, value)]); `training`: the config its record keeps (None: an older record)."""
    task_dir = root / "tasks" / "eval" / name
    checkpoint = f"/m/train/tasks/{name}/checkpoints/{iteration}"
    write_session(task_dir / "sessions", losses(2.0, 1.0),
                  config(seed=0, sessions_dir=str(task_dir / "sessions"),
                         trained_model={"model_checkpoint_path": checkpoint}))
    (task_dir / "variant.json").write_text("[]")
    source = {"mission": f"train-{name.split('/')[0]}", "experiment": name, "checkpoint": checkpoint,
              "iteration": iteration, "into": INTO,
              "variant": [{"address": address, "value": value} for address, value in variant]}
    if training is not None:
        source["training_config"] = training
    (task_dir / "record.json").write_text(json.dumps({"exit_status": 0, "source": source}))


def by_session(result, column):
    return {session.session_id: session.hyperparameters.get(column) for session in result.sessions}


def test_a_launch_that_did_not_vary_the_seed_is_compared_by_the_seed_its_runs_trained_with(tmp_path):
    for index, seed in enumerate((41, 42)):                                  # launch a varied lr and the seed
        analysis(tmp_path, f"a/{index}", variant=[(LR, 0.01), (SEED, seed)], training=trained(0.01, seed))
    analysis(tmp_path, "b/0", variant=[(LR, 0.01)], training=trained(0.01, 7))   # launch b: its seed fixed, 7
    result = summarize_sessions(discover_sessions(tmp_path), ["loss"])
    assert by_session(result, SEED_COLUMN) == {"eval/a/0": 41, "eval/a/1": 42, "eval/b/0": 7}
    assert {column.name: column.seed for column in result.columns}[SEED_COLUMN] is True
    # Seeds are grouped over, so the three runs of lr 0.01 are one group, seeds 41, 42 and 7.
    assert [sorted(group.seeds) for group in result.groups] == [["41", "42", "7"]]


def test_a_setting_one_launch_varied_is_read_for_the_runs_of_a_launch_that_fixed_it(tmp_path):
    analysis(tmp_path, "a/0", variant=[(LR, 0.01)], training=trained(0.01, 1))
    analysis(tmp_path, "a/1", variant=[(LR, 0.1)], training=trained(0.1, 1))
    analysis(tmp_path, "b/0", variant=[], training=trained(0.05, 1))      # launch b varied nothing: lr 0.05 in its file
    result = summarize_sessions(discover_sessions(tmp_path), ["loss"])
    assert by_session(result, LR_COLUMN) == {"eval/a/0": 0.01, "eval/a/1": 0.1, "eval/b/0": 0.05}
    assert len(result.groups) == 3
    # The seed is the same in every training run: not a column, and not said as shared either.
    assert SEED_COLUMN not in [column.name for column in result.columns]
    assert SEED_COLUMN not in result.shared


def test_a_training_config_never_parts_records_that_agree_from_older_ones_without_it(tmp_path):
    analysis(tmp_path, "a/0", variant=[(LR, 0.01)])                         # an older record: no training config
    analysis(tmp_path, "a/1", variant=[(LR, 0.01)], training=trained(0.01, 3))
    result = summarize_sessions(discover_sessions(tmp_path), ["loss"])
    assert SEED_COLUMN not in [column.name for column in result.columns]
    assert [sorted(group.members) for group in result.groups] == [["eval/a/0", "eval/a/1"]]


def test_a_value_the_training_config_does_not_have_is_not_made_up(tmp_path):
    analysis(tmp_path, "a/0", variant=[(LR, 0.01), (SEED, 1)], training=trained(0.01, 1))
    without_lr = {key: value for key, value in config(seed=2).items() if key != "optimizer"}   # a run with no optimizer
    analysis(tmp_path, "b/0", variant=[(SEED, 2)], training=without_lr)
    result = summarize_sessions(discover_sessions(tmp_path), ["loss"])
    assert by_session(result, LR_COLUMN) == {"eval/a/0": 0.01, "eval/b/0": "absent"}   # as before


def test_a_source_setting_ignored_is_not_read_from_the_training_config(tmp_path):
    for index, seed in enumerate((41, 42)):
        analysis(tmp_path, f"a/{index}", variant=[(SEED, seed)], training=trained(0.01, seed))
    analysis(tmp_path, "b/0", variant=[], training=trained(0.01, 7))
    result = summarize_sessions(discover_sessions(tmp_path), ["loss"], ignored_keys=[*DEFAULT_IGNORED_KEYS, SEED_COLUMN])
    assert SEED_COLUMN not in [column.name for column in result.columns]
