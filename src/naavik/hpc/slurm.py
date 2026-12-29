"""The Slurm `SchedulerDialect`: pure validation and script rendering.

The only module (with the future Slurm submitter and job probe) that knows
`sbatch` directives, arrays, signals, and partitions.
"""

from __future__ import annotations

import math
import re
import shlex
from collections.abc import Mapping

from naavik.launcher.compile.plan import JobNode
from naavik.launcher.ports.shell import launched, render_context
from naavik.launcher.scheduler.common import task_body
from dataclasses import dataclass

from naavik.launcher.config.editable import ByHand, Safe
from naavik.launcher.config.schema import Resources

#: Directives the dialect sets itself; neither the profile's defaults nor a
#: group's scheduler_options may set them.
OWNED_DIRECTIVES = frozenset({
    "array", "dependency", "kill-on-invalid-dep", "output", "error",
    "signal", "nodes", "ntasks", "ntasks-per-node", "chdir", "job-name",
    "time", "cpus-per-task", "mem", "gres", "gpus", "partition", "account",
    "qos", "parsable", "wrap",
})
#: Owned directives the *profile* (site policy) may still set as defaults.
PROFILE_DIRECTIVES = frozenset({"account", "qos"})


def _unsafe(value) -> bool:
    """Control characters (a newline would start another #SBATCH line)."""
    return any(ord(char) < 32 or ord(char) == 127 for char in str(value))
_DIRECTIVE = re.compile(r"\A[a-z][a-z0-9-]*\Z")


@dataclass(frozen=True)
class SlurmSettings:
    defaults: dict
    partitions: dict
    max_array_size: int


# Its settings in a hosts file (`SchedulerBundle`) --------------------------------------

#: Earlier names of its settings, by the mapping they are keys of.
EARLIER_SETTING_NAMES = {
    "": {"defaults": "sbatch_options", "max_array_size": "max_array_size"},
    "partitions": {"gpu": "gpu_jobs", "cpu": "cpu_jobs"},
}
SAFE_SETTINGS = (
    Safe(("partitions", "gpu_jobs"), unset_means="none: jobs with GPUs are refused"),
    Safe(("partitions", "cpu_jobs"), unset_means="none: jobs without GPUs are refused"),
    Safe(("max_array_size",), unset_means="required"),
    Safe(("sbatch_options", "account"), unset_means="none: Slurm decides"),
    Safe(("sbatch_options", "qos"), unset_means="none: Slurm decides"),
)
BY_HAND_SETTINGS = (
    ByHand(("sbatch_options",), "Options other than account and qos can change how and what Slurm runs.",
           "scheduler:\n  slurm:\n    sbatch_options: {account: r00000, constraint: a100}"),
)


def parse_settings(raw, where, problems, reader_class, names: str = "hosts_file") -> SlurmSettings:
    """The settings of a host with `scheduler: {slurm: {...}}`
    (`names="plan"`: as a plan records them: `defaults`, `partitions: {gpu,
    cpu}`)."""
    options_key, partition_suffix = (("sbatch_options", "_jobs") if names == "hosts_file"
                                     else ("defaults", ""))
    reader = reader_class(raw, where, problems, {options_key, "partitions", "max_array_size"})
    defaults = reader.get(options_key, {})
    if not isinstance(defaults, Mapping) or not all(
            isinstance(key, str) and key
            and isinstance(value, (str, int)) and not isinstance(value, bool)
            for key, value in defaults.items()
    ):
        problems.add(f"{where}.{options_key} must map option names (strings) to string "
                     "or integer values")
        defaults = {}
    partitions_reader = reader_class(reader.get("partitions", {}), reader.at("partitions"),
                                     problems, {f"gpu{partition_suffix}", f"cpu{partition_suffix}"})
    # Kept inside as `gpu` / `cpu` (plans name them so).
    partitions = {kind: partitions_reader.string(f"{kind}{partition_suffix}") for kind in ("gpu", "cpu")}
    return SlurmSettings(
        defaults=dict(defaults),
        partitions={kind: name for kind, name in partitions.items() if name is not None},
        max_array_size=reader.positive_int("max_array_size", 1000, required=True),
    )


class SlurmDialect:
    name = "slurm"

    def __init__(self, settings: SlurmSettings):
        self.settings = settings

    #: Slurm has no pool of naavik's.
    gpu_pool = None

    @property
    def max_task_set_size(self) -> int:
        return self.settings.max_array_size

    def check_profile(self) -> list[str]:
        problems = []
        for key, value in self.settings.defaults.items():
            if _unsafe(key) or _unsafe(value):
                problems.append(f"scheduler.slurm.sbatch_options: '{key}' contains a control character")
            elif key in PROFILE_DIRECTIVES:
                continue
            elif not _DIRECTIVE.match(key) or key in OWNED_DIRECTIVES:
                problems.append(f"scheduler.slurm.sbatch_options: '{key}' is not allowed")
        for kind, partition in self.settings.partitions.items():
            if _unsafe(partition):
                problems.append(f"scheduler.slurm.partitions.{kind}_jobs contains a control character")
        return problems

    def check_resources(self, resources: Resources, where: str) -> list[str]:
        problems = []
        for scheduler, options in resources.scheduler_options.items():
            if scheduler != self.name:
                problems.append(
                    f"{where}.scheduler_options.{scheduler}: options for a "
                    f"scheduler other than the selected '{self.name}'"
                )
                continue
            for key, value in options.items():
                if not isinstance(key, str) or not _DIRECTIVE.match(key):
                    problems.append(f"{where}.scheduler_options.slurm: bad option name {key!r}")
                elif key in OWNED_DIRECTIVES:
                    problems.append(
                        f"{where}.scheduler_options.slurm.{key} is set by the "
                        "HPC layer and cannot be overridden"
                    )
                elif isinstance(value, bool) or not isinstance(value, (str, int)):
                    problems.append(
                        f"{where}.scheduler_options.slurm.{key} must be a string or integer"
                    )
                elif _unsafe(value):
                    problems.append(
                        f"{where}.scheduler_options.slurm.{key} contains a control character"
                    )
        missing = [key for key in ("walltime", "cpus", "memory")
                   if getattr(resources, key) is None]
        if missing:
            problems.append(
                f"{where}: {', '.join(missing)} must be given on a Slurm host (only the "
                "builtin scheduler runs an experiment without a limit)")
        if resources.gpus > 0 and "gpu" not in self.settings.partitions:
            problems.append(f"{where}: requests GPUs but the host sets no scheduler.slurm.partitions.gpu_jobs")
        if resources.gpus == 0 and "cpu" not in self.settings.partitions:
            problems.append(f"{where}: requests no GPUs but the host sets no scheduler.slurm.partitions.cpu_jobs")
        return problems

    def signal_lead(self, process_timeout_on_join: float, stop_grace: int) -> int:
        return int(math.ceil(process_timeout_on_join)) + stop_grace

    def render(self, node: JobNode, batch_id: str, batch_dir: str,
               command: list[str], signal_lead: int | None, *,
               array_indices: list[int] | None = None, resume_table: str | None = None) -> str:
        """`array_indices`: run only these elements of the group's task set
        (a later attempt); `resume_table`: a table mapping each index to the
        checkpoint it resumes from, read into `{checkpoint}`."""
        # Deterministic, so a job whose reference was lost can be found by
        # name (submission receipt, B11).
        directives = [f"--job-name={batch_id}.{node.id}", "--nodes=1", "--ntasks=1"]
        resources = node.resources
        log_dir = f"{batch_dir}/logs/{node.group or node.id}"
        if resources is not None:
            directives += [
                f"--time={resources.walltime}",
                f"--cpus-per-task={resources.cpus}",
                f"--mem={resources.memory}",
            ]
            if resources.gpus:
                directives.append(f"--gres=gpu:{resources.gpus}")
            partition = self.settings.partitions.get("gpu" if resources.gpus else "cpu")
            if partition:
                directives.append(f"--partition={partition}")
            options = dict(self.settings.defaults)
            options.update(resources.scheduler_options.get(self.name, {}))
            directives += [f"--{key}={value}" for key, value in sorted(options.items())]
        if node.kind == "task_set":
            throttle = f"%{node.max_parallel}" if node.max_parallel else ""
            elements = (",".join(str(index) for index in sorted(array_indices))
                        if array_indices else f"0-{node.task_count - 1}")
            directives.append(f"--array={elements}{throttle}")
            directives.append(f"--output={log_dir}/%A_%a.out")
        else:
            directives.append(f"--output={log_dir}/%j.out")
        if signal_lead is not None:
            directives.append(f"--signal=B:USR1@{signal_lead}")
        directives.append(f"--chdir={node.context.working_directory}")

        unsafe = [directive for directive in directives if _unsafe(directive)]
        if unsafe:   # validation refuses these first; never render them
            raise ValueError(f"refusing to render directives with control characters: {unsafe!r}")
        lines = ["#!/bin/bash"]
        lines += [f"#SBATCH {directive}" for directive in directives]
        lines.append("set -eo pipefail")
        lines += render_context(node.context)
        command = launched(node.context, command)
        if node.kind == "task_set":
            lines += _task_body(batch_dir, node.group, command, resume_table)
        else:
            lines.append("exec " + shlex.join(command))
        return "\n".join(lines) + "\n"


def _task_body(batch_dir: str, group: str, command: list[str],
               resume_table: str | None = None) -> list[str]:
    """A task-set element's lines, indexed by Slurm's array variable."""
    return task_body(batch_dir, group, command, "SLURM_ARRAY_TASK_ID", resume_table)
