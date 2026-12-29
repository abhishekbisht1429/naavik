"""Where a launch's files are reached now.

A receipt records the machine its launch went to. For one launched with
`connection: local` that is the hostname this machine had then; a later
container has another, and may still hold the launch's folder (a volume used
again). The folder says which launch it holds (`plan.json`), so it is asked,
here and nowhere else; the recorded hostname stays what is shown as where the
launch ran (`ports.targets.target_of_receipt`).

This is about files only: whether a process started under another hostname
still runs cannot be told from them.
"""

from __future__ import annotations

import json
import os
from dataclasses import dataclass

from naavik.launcher.ports.targets import Target, target_of_receipt, this_machine


@dataclass(frozen=True)
class LaunchPlace:
    """Where a launch's files are reached now, or why that is not known."""

    #: How they are reached from here; None when they cannot be (`problem`),
    #: or when the receipt does not record a host (no `problem`).
    target: Target | None
    #: Why they cannot be reached, said after the launch's id ("ran on ...").
    problem: str | None = None
    #: What was seen of its folder here, with a `problem`.
    seen: str | None = None
    #: Its folder here holds another launch.
    another: bool = False

    @property
    def refusal(self) -> str:
        """`problem` and what was seen, said after the launch's id."""
        return f"{self.problem} ({self.seen})"


def launch_place(receipt: dict) -> LaunchPlace:
    """Where the files of `receipt`'s launch are reached now: on its SSH host;
    on this machine when it was launched here, or when its folder here names
    it. Reads at most the folder's `plan.json`. HpcError for a receipt whose
    target is not valid."""
    recorded = target_of_receipt(receipt)
    if recorded is None or not recorded.is_local:
        return LaunchPlace(recorded)
    here, folder = this_machine(), receipt["batch_dir"]
    held, seen = _launch_in(folder)
    if held == receipt["batch_id"]:
        return LaunchPlace(here)
    if held is not None:
        return LaunchPlace(None, "is not in its folder on this machine", seen, another=True)
    if recorded == here:
        return LaunchPlace(here)          # launched here: what its folder lacks is said by who reads it
    return LaunchPlace(None, f"ran on the machine {recorded} itself (connection: local there), which this machine "
                             "cannot reach", seen)


def _launch_in(folder: str) -> tuple[str | None, str]:
    """(the launch `folder` holds, None when it does not say; what was seen there)."""
    path = os.path.join(folder, "plan.json")
    try:
        with open(path, encoding="utf-8") as file:
            plan = json.load(file)
    except FileNotFoundError:
        return None, (f"{folder} has no plan.json, which names its launch" if os.path.isdir(folder)
                      else f"{folder} is not here")
    except OSError as error:
        return None, f"{path} cannot be read: {error.strerror}"
    except ValueError as error:
        return None, f"{path} is not valid JSON: {error}"
    held = plan.get("batch_id") if isinstance(plan, dict) else None
    if not isinstance(held, str):
        return None, f"{path} does not name its launch"
    return held, f"{folder} holds {held}"
