"""A selection asked for again, as the bridge asks for it on every request:
what is kept of it is never stale. A session changed, added or removed in
between is presented as it is now."""

import shutil

import yaml

from naavik import events, presentation
from naavik.components.builtin.observability import SessionMetrics
from naavik.presentation import Selection
from naavik.session.session_events import SESSION_EVENTS_FILE

LR = "optimizer.optimizer.kwargs.lr"


def run(root, name, lr, *, seed=1, acc=0.5):
    directory = root / name / "session_20261031_120000"
    directory.mkdir(parents=True, exist_ok=True)
    config = {"session_config": {"rng_seed": seed, "sessions_dir": str(directory.parent), "max_iterations": 1,
                                 "components_package": "my_project.components"},
              "optimizer": {"optimizer": {"kind": "sgd", "kwargs": {"lr": lr}}}}
    (directory / "config.yaml").write_text(yaml.safe_dump(config), encoding="utf-8")
    with events.EventWriter(events.FileStore(directory / SESSION_EVENTS_FILE)) as writer:
        writer.emit(SessionMetrics(iteration=1, values={"acc": acc}))
    return directory


def points(selection):
    across = presentation.across(selection, "acc", LR)
    return sorted((point.x, point.mean) for line in across.lines for point in line.points)


def test_a_session_changed_added_or_removed_between_requests_is_presented_as_it_is_now(tmp_path):
    selection = Selection(directories=(str(tmp_path),))
    run(tmp_path, "a", 0.1, acc=0.5)
    removed = run(tmp_path, "b", 0.2, acc=0.6)
    assert points(selection) == [(0.1, 0.5), (0.2, 0.6)]
    assert points(selection) == [(0.1, 0.5), (0.2, 0.6)]        # asked again, nothing changed
    run(tmp_path, "a", 0.3, acc=0.5)                             # its setting changed
    shutil.rmtree(removed.parent)
    run(tmp_path, "c", 0.4, acc=0.8)
    assert points(selection) == [(0.3, 0.5), (0.4, 0.8)]
    assert [line.session_id for line in presentation.curves(selection, "acc").lines] == [
        "a/session_20261031_120000", "c/session_20261031_120000"]


def test_another_way_of_grouping_the_same_sessions_is_its_own_selection(tmp_path):
    for seed in (1, 2):
        run(tmp_path, f"s{seed}", 0.1, seed=seed, acc=0.5 + seed / 10)
    run(tmp_path, "t", 0.2, acc=0.9)
    grouped = Selection(directories=(str(tmp_path),))
    each = Selection(directories=(str(tmp_path),), seed_groups=False)
    def groups(selection):
        return {line.group for line in presentation.curves(selection, "acc").lines}

    assert len(groups(grouped)) == 2 and None not in groups(grouped)
    assert groups(each) == {None}                                    # not grouped: each session alone
    assert len(groups(grouped)) == 2
