"""Doing a prepared action only as it was prepared: a plan keeps the call
that prepared it (`again`) and what it would do (`would_do`, as it is told);
the action makes it again just before it acts and refuses, doing nothing,
when it would now do something else (`PlanChanged`)."""

from __future__ import annotations

from naavik.launcher.actions.reporting import Reporter
from naavik.launcher.errors import PlanChanged


def progress_only(report: Reporter) -> Reporter:
    """`report`, passed only progress (steps, and how far long ones are):
    what preparing again finds was reported when it was prepared first."""
    from naavik.launcher.actions.reporting import OperationAmountDone, OperationProgress, OperationReporter

    def passed_on(data) -> None:
        if isinstance(data, OperationProgress):
            report.progress(data.text)
        elif isinstance(data, OperationAmountDone):
            report.amount_done(data)

    return OperationReporter(listeners=[passed_on], live_terminal=report.live_terminal, client=report.client)


def prepared_again(plan, report: Reporter, *, subject: str):
    """`plan` as its prepare call makes it now; PlanChanged (naming
    `subject`, what it acts on) when it would do something else than it did
    when it was prepared."""
    fresh = plan.again(progress_only(report))
    if fresh.would_do != plan.would_do:
        was, now = set(plan.would_do), set(fresh.would_do)
        changes = [f"no longer: {item}" for item in plan.would_do if item not in now]
        changes += [f"now also: {item}" for item in fresh.would_do if item not in was]
        raise PlanChanged(f"{subject} changed since this was prepared ("
                          + "; ".join(changes or ["in its order"]) + "); nothing was done; "
                          "prepare it again to see what it would do now")
    return fresh
