"""One experiment of a launched mission as data (`experiment_detail`), and
the structured fields of its status row, read on a local target."""

import json

import pytest

from tests.hpc.fake_cluster import fake_cluster  # noqa: F401 (fixture)
from tests.launcher.test_local_target import launched  # noqa: F401 (fixture)
from naavik.launcher.actions.experiments import experiment_detail
from naavik.launcher.actions.hosts import HostSelection
from naavik.launcher.actions.listing import mission_status
from naavik.launcher.actions.reporting import OperationReporter
from naavik.launcher.errors import NotFound
from naavik.launcher.services.batches import BatchView, as_json

EXPERIMENT = "probes/frozen/001"


def read(batch_dir, name=EXPERIMENT):
    return experiment_detail(batch_dir.name, name, receipts_dir=None, selection=HostSelection(),
                             report=OperationReporter())


def test_an_experiments_row_carries_its_overrides_and_attempt(launched):
    batch_dir, *_ = launched
    status = mission_status(batch_dir.name, receipts_dir=None, selection=HostSelection(),
                            report=OperationReporter())
    rows = {row.name: row for row in status.rows}
    experiment = rows[EXPERIMENT]
    assert experiment.attempt == 1 and experiment.record is None
    assert isinstance(experiment.variant, list) and all(
        {"address", "value"} <= set(item) for item in experiment.variant)
    assert rows["setup"].variant is None and rows["setup"].attempt is None
    assert rows["setup"].record["status"] == "built"


def test_an_experiments_detail_has_its_config_attempts_record_and_checkpoints(launched):
    batch_dir, *_ = launched
    found = read(batch_dir)
    assert found.row.name == EXPERIMENT and isinstance(found.config, dict)
    assert [job.attempt for job in found.attempts] == [1] and found.checkpoints == []
    task = batch_dir / "tasks" / EXPERIMENT
    checkpoint = task / "sessions" / "session_1" / "checkpoints" / "iteration_5"
    checkpoint.mkdir(parents=True)
    (checkpoint / "manifest.json").write_text(json.dumps({"iteration": 5, "total_iterations": 10}))
    (task / "record.json").write_text(json.dumps({"exit_status": 0, "run_directories": ["r"]}))
    found = read(batch_dir)
    assert found.row.state == "done" and found.row.record["exit_status"] == 0
    assert [(item.iteration, item.total_iterations) for item in found.checkpoints] == [(5, 10)]


def test_an_unknown_experiment_is_not_found(launched):
    batch_dir, *_ = launched
    with pytest.raises(NotFound, match="'nowhere' is not an experiment of this mission"):
        read(batch_dir, "nowhere")


def test_the_missions_json_listing_keeps_its_text_form(launched):
    batch_dir, *_ = launched
    status = mission_status(batch_dir.name, receipts_dir=None, selection=HostSelection(),
                            report=OperationReporter())
    # What `naavik missions --json --experiments` prints for it.
    (entry,) = as_json([BatchView(status.receipt, "local", rows=status.rows)], tasks=True)
    assert entry["tasks"]
    assert not {"variant", "attempt", "record"} & set().union(*entry["tasks"])


def test_an_experiments_config_text_is_its_file_on_the_host_as_written(launched):
    batch_dir, *_ = launched
    config = batch_dir / "tasks" / EXPERIMENT / "config.yaml"
    written = config.read_text() + "# a note the parsed config drops\nextra_rate: 3e-4\n"
    config.write_text(written)
    found = read(batch_dir)
    assert found.config_text == written
    assert found.config["extra_rate"] == "3e-4"          # YAML 1.1 reads it as text
    assert "3e-4" in found.config_text and "# a note" in found.config_text


def test_an_experiment_without_a_config_on_its_host_has_no_config_text(launched):
    batch_dir, *_ = launched
    (batch_dir / "tasks" / EXPERIMENT / "config.yaml").unlink()
    found = read(batch_dir)
    assert found.config is None and found.config_text is None


@pytest.mark.parametrize("content", [b"key: [unclosed\n", b"\xff\xfe not text\n"])
def test_a_config_that_cannot_be_read_has_neither_value_nor_text(launched, content):
    batch_dir, *_ = launched
    (batch_dir / "tasks" / EXPERIMENT / "config.yaml").write_bytes(content)
    found = read(batch_dir)
    assert found.config is None and found.config_text is None
