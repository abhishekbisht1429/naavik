"""An experiment stays in the queue (`Row.in_queue`) after its record is
written, until its wrapper ends and the scheduler no longer has its job
element: what follows it waits for its last log lines, and a page showing
it keeps refreshing."""

from __future__ import annotations

import json
import time

from tests.hpc.test_end_to_end import environment, session  # noqa: F401 (fixture)
from tests.launcher.test_host_end_to_end import TIMEOUT, here, launch, record, repo, wait_for  # noqa: F401 (fixture)


def test_a_first_attempt_with_its_record_is_in_the_queue_until_its_element_ends(tmp_path, here, capsys):
    from naavik.launcher.actions.hosts import HostSelection
    from naavik.launcher.actions.listing import mission_status
    from naavik.launcher.actions.reporting import OperationReporter
    from naavik.launcher.ports.local import LocalExecutor
    from naavik.launcher.scheduler.host_submitter import job_states

    batch_dir, receipt = launch(repo(tmp_path, session(), [1, 2, 3, 4]), here, capsys)
    names = [f"cpu/seeds/{index:03d}" for index in range(4)]
    wait_for(lambda: any(record(batch_dir, name) for name in names), "a record")
    (ref,) = [node["job_ref"] for node in json.loads((batch_dir / "receipt.json").read_text())["nodes"].values()]
    seen_recorded_in_queue = False
    deadline = time.monotonic() + TIMEOUT
    while True:
        rows = {row.name: row for row in mission_status(receipt["batch_id"], receipts_dir=None,
                                                         selection=HostSelection(), report=OperationReporter()).rows}
        still = job_states(LocalExecutor())([ref])        # read after: an element gone then is gone now
        for index, name in enumerate(names):
            if f"{ref}_{index}" in still:
                assert rows[name].in_queue, (name, rows[name])
                seen_recorded_in_queue |= rows[name].record is not None
        if not still:
            break
        assert time.monotonic() < deadline, "timed out waiting for the runner to end"
        time.sleep(0.1)
    rows = {row.name: row for row in mission_status(receipt["batch_id"], receipts_dir=None,      # read after the last element ended
                                                     selection=HostSelection(), report=OperationReporter()).rows}
    assert all(not row.in_queue and row.record for row in rows.values())
    assert seen_recorded_in_queue, "never saw a recorded experiment while its element was still queued"
