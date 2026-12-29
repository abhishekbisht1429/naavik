"""An attempt's output (the log `naavik logs` prints) as `output.text`
events, read where the mission ran: here, or over SSH."""

from __future__ import annotations

import pytest

from naavik.launcher.actions.experiments import experiment_log
from naavik.launcher.actions.hosts import HostSelection
from naavik.launcher.actions.reporting import RecordingReporter
from tests.hpc.fake_cluster import fake_cluster  # noqa: F401 (fixture)
from tests.hpc.test_end_to_end import environment, session  # noqa: F401 (fixture)
from tests.launcher.test_events_command import TASK, over_ssh
from tests.launcher.test_host_end_to_end import here, launch, record, repo, wait_for  # noqa: F401


def text_of(store) -> str:
    found, cursor = [], None
    while (result := store.read(cursor)).events:
        found.extend(result.events)
        cursor = result.cursor
    assert {event.type for event in found} == {"output.text"}
    return "".join(event.data["text"] for event in found)


@pytest.mark.parametrize("transport", ["local", "ssh"])
def test_an_attempts_output_reads_as_its_log(tmp_path, here, fake_cluster, transport, capsys):
    if transport == "ssh":
        over_ssh(here)
    batch_dir, receipt = launch(repo(tmp_path, session(), [1]), here, capsys)
    wait_for(lambda: record(batch_dir, TASK), "the task's record")

    log = experiment_log(batch_dir.name, TASK, receipts_dir=None, selection=HostSelection(),
                         report=RecordingReporter())
    ref = receipt["nodes"]["group-cpu"]["job_ref"]
    written = (batch_dir / "logs" / "cpu" / f"{ref}_0.out").read_text()
    assert written and text_of(log.output) == written
