"""Per-task launch checks: DDP topology against the group's resources, and
the engine options a task may be started with."""

from __future__ import annotations

import math
from collections.abc import Mapping

from naavik.engine_options import ENGINE_OPTION_DEFAULTS
from naavik.launcher import framework
from naavik.launcher.config.schema import WHOLE_POOL, Resources
from naavik.launcher.errors import Problem, ProblemKind

#: Engine options a manifest may pass, each taking one value. Everything
#: else is refused: `--config`, `--resume-session`, `--extend-session`, and
#: `--override` would make the task run something other than its config,
#: `--debug` bypasses the supervision loop that handles interrupts, and
#: argparse prefix abbreviations would hide either.
ENGINE_OPTIONS = tuple(ENGINE_OPTION_DEFAULTS)
DEFAULT_PROCESS_TIMEOUT_ON_JOIN = ENGINE_OPTION_DEFAULTS["--process_timeout_on_join"]


def check_topology(session: Mapping, resources: Resources, pool: int | None = None) -> list[Problem]:
    """Why `session` would not run on its group's `resources`: one of its own
    (a device it cannot name, a `ddp` it cannot configure), or its not
    fitting those resources (`ProblemKind.LAUNCH_SETTING`: the GPUs or CPUs
    its device and ddp need). `pool`: the GPUs of the host's pool when it is
    known here (a session that gets the whole pool, `WHOLE_POOL`; None:
    counted on the host)."""
    if resources.gpus == WHOLE_POOL:
        return _device_problems(session, pool) + _ddp_problems(session, resources, pool)
    return _device_problems(session, resources.gpus) + _ddp_problems(session, resources, resources.gpus)


def gpus_needed(session: Mapping) -> int:
    """The fewest GPUs the session runs with: what its device and its nccl
    processes need."""
    config = session.get("session_config")
    device = config.get("device") if isinstance(config, Mapping) else None
    needed = 0
    if isinstance(device, str) and device.startswith("cuda"):
        index = device.partition(":")[2]
        needed = int(index) + 1 if index.isdigit() else 1
    if framework.is_listed_component(session, "ddp"):
        ddp = framework.component_entry_of(session, "ddp")
        if isinstance(ddp, Mapping) and ddp.get("backend") == "nccl" and isinstance(ddp.get("world_size"), int):
            needed = max(needed, ddp["world_size"])
    return needed


def _device_problems(session: Mapping, gpus: int | None) -> list[Problem]:
    """`session_config.device`: a device a session can name at all, and
    against the GPUs the task will see: its group's, renumbered from 0 (so
    `cuda:N` needs N < gpus), and none in a group that asks for none. Caught
    here, not in the running task."""
    config = session.get("session_config")
    device = config.get("device") if isinstance(config, Mapping) else None
    if not isinstance(device, str):
        return []
    spelling_problem = framework.device_spelling_problem(device)
    if spelling_problem is not None:
        return [Problem(spelling_problem)]
    if not device.startswith("cuda"):
        return []
    if gpus is None:
        return []
    if gpus == 0:
        return [_unfit(f"session_config.device is {device!r} but the group requests no GPUs")]
    _, _, index = device.partition(":")
    if index.isdigit() and int(index) >= gpus:
        return [_unfit(
            f"session_config.device is {device!r} but the task sees only its group's "
            f"{gpus} GPU(s), numbered from 0; use 'cuda' (or cuda:0..cuda:{gpus - 1})"
        )]
    return []


def _unfit(message: str) -> Problem:
    """A session's not fitting its group's resources: mended where they are set."""
    return Problem(message, ProblemKind.LAUNCH_SETTING)


def _ddp_problems(session: Mapping, resources: Resources, gpus: int | None) -> list[Problem]:
    whole_pool = resources.gpus == WHOLE_POOL
    if not framework.is_listed_component(session, "ddp"):
        if not whole_pool and gpus > 1:
            return [_unfit(
                f"requests {gpus} GPUs but configures no 'ddp'; a single "
                "process uses at most one"
            )]
        return []
    ddp = framework.component_entry_of(session, "ddp")
    if not isinstance(ddp, Mapping):
        return [Problem("'ddp' must be configured with a mapping")]
    world_size = ddp.get("world_size")
    if isinstance(world_size, bool) or not isinstance(world_size, int) or world_size < 1:
        return [Problem(
            "ddp.world_size must be set explicitly to a positive integer "
            f"(got {world_size!r}); it is never derived from the resources"
        )]
    backend = ddp.get("backend")
    if backend == "nccl":
        if whole_pool:
            return [] if gpus is None or world_size <= gpus else [_unfit(
                f"ddp backend 'nccl' runs one process per GPU: world_size {world_size} is more than "
                f"the {gpus} GPU(s) of the host's pool")]
        if gpus < 1 or world_size != gpus:
            return [_unfit(
                f"ddp backend 'nccl' needs world_size == gpus >= 1; got "
                f"world_size {world_size}, gpus {gpus}"
            )]
        return []
    if backend not in (None, "gloo"):
        return [Problem(f"ddp backend {backend!r} is not supported for HPC batches (nccl, gloo)")]
    problems: list[Problem] = []
    if backend is None and not whole_pool and gpus >= 1:
        # Mended in the session (it says its backend), though only GPUs make it matter.
        problems.append(Problem(
            "the group requests GPUs but ddp.backend is not set (the engine "
            "default is 'gloo'); set it explicitly"
        ))
    if resources.cpus is not None and world_size > resources.cpus:
        problems.append(_unfit(
            f"ddp backend 'gloo' runs world_size {world_size} processes but "
            f"the group requests only {resources.cpus} CPUs"
        ))
    return problems


def ddp_notes(session: Mapping) -> list[str]:
    """Advice, not refusals: several gloo processes on a GPU all run on the
    same device of their host, their gradients synced through host memory;
    nccl gives each process a GPU of its own."""
    config = session.get("session_config")
    device = config.get("device") if isinstance(config, Mapping) else None
    if not (isinstance(device, str) and device.startswith("cuda")):
        return []
    if not framework.is_listed_component(session, "ddp"):
        return []
    ddp = framework.component_entry_of(session, "ddp")
    if not isinstance(ddp, Mapping) or ddp.get("backend") not in (None, "gloo"):
        return []
    world_size = ddp.get("world_size")
    if isinstance(world_size, bool) or not isinstance(world_size, int) or world_size < 2:
        return []
    return [
        f"session_config.device is {device!r} with ddp backend 'gloo' (world_size {world_size}): every "
        "process of a host runs on the same GPU and gradients go through host memory; ddp.backend: nccl "
        "gives each process a GPU of its own"
    ]


def parse_engine_options(options: tuple[str, ...]) -> tuple[float, list[str]]:
    """The `--process_timeout_on_join` value the task will use, and the
    problems with `options`."""
    problems: list[str] = []
    timeout = DEFAULT_PROCESS_TIMEOUT_ON_JOIN
    index = 0
    while index < len(options):
        token = options[index]
        name, _, inline = token.partition("=")
        if name not in ENGINE_OPTIONS:
            problems.append(
                f"training.engine_options: '{token}' is not allowed (allowed: "
                f"{', '.join(ENGINE_OPTIONS)}; config changes belong in "
                "overrides)"
            )
            index += 1
            continue
        if inline:
            value = inline
            index += 1
        elif index + 1 < len(options):
            value = options[index + 1]
            index += 2
        else:
            problems.append(f"training.engine_options: '{name}' needs a value")
            break
        try:
            number = float(value)
        except ValueError:
            number = math.nan
        if not math.isfinite(number) or number < 0:
            problems.append(
                f"training.engine_options: '{name}' needs a finite "
                f"non-negative number; got {value!r}"
            )
        elif name == "--stop-sync-poll-interval" and number == 0:
            problems.append(f"training.engine_options: '{name}' needs a positive number; got {value!r}")
        elif name == "--process_timeout_on_join":
            timeout = number
    return timeout, problems
