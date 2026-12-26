"""What a launch's receipt says of what its experiments run (analysis or
training) and, for an analysis, of the checkpoint each one analyses."""

from naavik.launcher.services.receipt import (
    analysed_checkpoints, compacted, experiment_kinds, launch_kind)

TRAINED = "train-20261220T090000Z-0123456789ab"


def session(kind=None, checkpoint=None, seed=0):
    made = {"session_config": {"rng_seed": seed, "max_iterations": 4}}
    if kind is not None:
        made["session_type"] = kind
    if checkpoint is not None:
        made["trained_model"] = {"model_checkpoint_path": checkpoint}
    return made


def receipt(sessions, **more):
    return {"batch_id": "eval-1", "experiment_sessions": compacted(sessions), **more}


def test_a_launch_is_an_analysis_when_each_experiment_runs_an_analysis_session():
    analysis = receipt({"run/a/000": session("analysis"), "run/a/001": session("analysis", seed=1)})
    assert launch_kind(analysis) == "analysis"
    assert experiment_kinds(analysis) == {"run/a/000": "analysis", "run/a/001": "analysis"}


def test_a_session_that_says_no_type_is_a_training():
    training = receipt({"cpu/seeds/000": session(), "cpu/seeds/001": session("training", seed=1)})
    assert launch_kind(training) == "training"


def test_a_launch_running_both_is_mixed_and_each_experiment_says_its_own():
    # The first experiment's session is the one the others are recorded against: either way round.
    for names in (("a/x/000", "b/y/000"), ("b/y/000", "a/x/000")):
        kinds = {"a/x/000": "analysis", "b/y/000": None}
        both = receipt({name: session(kinds[name]) for name in names})
        assert launch_kind(both) == "mixed"
        assert experiment_kinds(both) == {"a/x/000": "analysis", "b/y/000": "training"}


def test_a_receipt_from_before_sessions_were_recorded_says_no_kind():
    assert launch_kind({"batch_id": "old"}) is None and experiment_kinds({"batch_id": "old"}) is None
    assert launch_kind({"batch_id": "odd", "experiment_sessions": "not a mapping"}) is None


def test_what_an_analysis_analyses_is_as_its_receipt_records_it():
    recorded = {"run/at-4/000": {"mission": TRAINED, "experiment": "cpu/seeds/000", "iteration": 4}}
    assert analysed_checkpoints(receipt({"run/at-4/000": session("analysis")}, experiment_sources=recorded)) == recorded


def test_an_earlier_analysis_is_read_from_the_checkpoint_its_session_names():
    """One launched before receipts recorded what each experiment analyses: on
    the training's host (its folder), or here (the training's fetched copy,
    a folder named as the launch is)."""
    run = "tasks/cpu/seeds/001/sessions/session_1/checkpoints"
    earlier = receipt({
        "run/at-2000/000": session("analysis", f"/scratch/missions/{TRAINED}/{run}/2000"),
        "run/at-4000/000": session("analysis", f"/home/me/project/fetched/{TRAINED}/{run}/4000", seed=1),
        "run/at-x/000": session("analysis", "/somewhere/else/weights.pt", seed=2),
    }, source_missions=[TRAINED])
    assert analysed_checkpoints(earlier) == {
        "run/at-2000/000": {"mission": TRAINED, "experiment": "cpu/seeds/001", "iteration": 2000},
        "run/at-4000/000": {"mission": TRAINED, "experiment": "cpu/seeds/001", "iteration": 4000},
    }


def test_a_training_analyses_nothing():
    assert analysed_checkpoints(receipt({"cpu/seeds/000": session()})) == {}
    assert analysed_checkpoints({"batch_id": "old"}) == {}
