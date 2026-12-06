"""Review and run downloads before compiling an upload."""

from __future__ import annotations

import os
import tempfile
import time
from collections import defaultdict
from collections.abc import Callable
from dataclasses import dataclass, replace
from pathlib import Path

from naavik.launcher.actions.cancellation import Cancellation, check
from naavik.launcher.actions.reporting import Reporter
from naavik.launcher.compile.workstation_data import WorkstationDownloadsRequired
from naavik.launcher.errors import HpcError, PlanChanged


@dataclass(frozen=True)
class WorkstationFetchPlan:
    required: WorkstationDownloadsRequired
    prepare: Callable[[Reporter], object]

    @property
    def would_do(self) -> tuple[str, ...]:
        return self.required.would_do


def prepare_workstation_fetch(prepare: Callable[[Reporter], object], report: Reporter) -> WorkstationFetchPlan:
    try:
        prepare(report)
    except WorkstationDownloadsRequired as required:
        return WorkstationFetchPlan(required, prepare)
    raise HpcError("All workstation data for this launch is present")


def fetch_workstation_data(plan: WorkstationFetchPlan, *, report: Reporter,
                           cancellation: Cancellation | None = None) -> list[str]:
    from naavik.launcher.remote.lease import Lease, LeaseError
    from naavik.launcher.remote.runtime import ProcessProbe, StdlibFilesystem, current_process_owner
    from naavik.launcher.services.evaluation import fetch_here

    check(cancellation, "checking the workstation downloads")
    try:
        current = prepare_workstation_fetch(plan.prepare, report).required
    except HpcError as error:
        raise PlanChanged("The workstation downloads changed. Review the current launch.") from error
    if current.identity != plan.required.identity:
        raise PlanChanged("The workstation downloads changed. Review the current launch.")
    by_source = defaultdict(list)
    for item in current.downloads:
        by_source[item.copy.source].append(item)
    done = []
    for source, items in by_source.items():
        check(cancellation, f"downloading to {source}")
        output = Path(source)
        filesystem = StdlibFilesystem()

        def wait_for_lease(seconds):
            check(cancellation, f"waiting for the download lease at {source}")
            time.sleep(seconds)

        lease = Lease(filesystem, ProcessProbe(), source, current_process_owner(),
                      sleep=wait_for_lease, notify=report.progress)
        try:
            lease.acquire()
            try:
                if filesystem.exists(source):
                    raise PlanChanged(f"{source} appeared on this machine. Review the current launch.")
                # Publish the source as a unit. A failed split or interrupted fetch leaves no
                # partial source for a later launch to upload.
                with tempfile.TemporaryDirectory(prefix=".naavik-dataset-", dir=output.parent) as folder:
                    partial = Path(folder, output.name)
                    for item in items:
                        check(cancellation, f"downloading {item.dataset}")
                        requirement = item.requirement
                        staged = replace(requirement, path=str(partial),
                                         location=str(partial / requirement.requirement["subpath"]))
                        entry = {**item.entry, requirement.requirement["path"]: str(partial)}
                        fetch_here(current.sha, current.manifest, staged, entry,
                                   current.repository, current.profile, progress=report.progress)
                        if not Path(staged.location).exists():
                            raise HpcError(f"Download did not create {requirement.location}")
                    check(cancellation, f"publishing {source}")
                    if filesystem.exists(source):
                        raise PlanChanged(f"{source} appeared on this machine. Review the current launch.")
                    os.rename(partial, output)
            finally:
                lease.release()
        except (OSError, LeaseError) as error:
            raise HpcError(f"Could not install the workstation dataset at {source}: {error}") from error
        done.append(source)
    return done
