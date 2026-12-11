"""Finding a task's checkpoints on the cluster (used by `resume` and `fetch`).

A checkpoint directory is complete when its `manifest.json` exists (it is
written last; a directory still being written is named `*.tmp`). Each task's
checkpoints live under `tasks/<task>/sessions/session_*/checkpoints*/`, and
a resumed task continues in the same session directory, so this finds the
checkpoints of every attempt.
"""

from __future__ import annotations

import base64
from typing import NamedTuple

import yaml

from naavik.launcher.errors import HpcError


class FoundCheckpoint(NamedTuple):
    """A complete checkpoint on the cluster, as its manifest describes it."""
    path: str
    iteration: int | None
    #: The iterations the run was resolved to; None for a checkpoint written
    #: before manifests recorded it.
    total_iterations: int | None = None
    #: When it was written (the manifest's `created_at`, ISO 8601); None when
    #: it was not read.
    created_at: str | None = None


class FoundConfigs(dict):
    """Each task's session config (`tasks/<task>/config.yaml`), parsed, by
    task; and `texts`: each one's text exactly as the file has it (comments,
    and how each value is written, kept), for showing it as it is."""

    def __init__(self) -> None:
        super().__init__()
        self.texts: dict[str, str] = {}


# For each task, after a line naming it (`T <task>`): every manifest.json of a
# checkpoint directory (`M <path>`; written last; a directory still being
# written ends in `.tmp`), then the iteration, the run's total iterations and
# when it was written, as grep finds them (`<path>:"<key>": <value>`), one
# grep per task (the shell names the manifests: no argument-length limit);
# with configs asked (`$2` = 1), the task's config (`C <task> <base64>`); with
# the plan asked (`$3` = 1), the mission's plan.json first (`P <base64>`), or
# why it cannot be read (`E <cat's message>`).
_FIND = r"""
cd "$1" || exit 3
if [ "$3" = 1 ]; then
  if [ -f plan.json ] && [ -r plan.json ]; then printf 'P\t%s\n' "$(base64 < plan.json | tr -d '\n')"
  else printf 'E\t%s\n' "$(cat "$1/plan.json" 2>&1 >/dev/null | tr '\n' ' ')"; fi
fi
configs=$2
shift 3
for t in "$@"; do
  printf 'T\t%s\n' "$t"
  for m in tasks/$t/sessions/session_*/checkpoints*/*/manifest.json; do
    [ -f "$m" ] && printf 'M\t%s\n' "$m"
  done
  for m in tasks/$t/sessions/session_*/checkpoints*/*/manifest.json; do
    [ -f "$m" ] && printf '%s\n' "$m"
  done | xargs grep -H -o -E '"(iteration|total_iterations|created_at)": *("[^"]*"|[0-9]*)' 2>/dev/null
  if [ "$configs" = 1 ] && [ -f "tasks/$t/config.yaml" ]; then
    printf 'C\t%s\t%s\n' "$t" "$(base64 < "tasks/$t/config.yaml" | tr -d '\n')"
  fi
done
true
"""

#: PyYAML's libyaml loader where it has one (a config is parsed many times faster).
_SAFE_LOADER = getattr(yaml, "CSafeLoader", yaml.SafeLoader)


class Listed(NamedTuple):
    """What `find_checkpoints` found: {task: [FoundCheckpoint]}, the tasks'
    configs (empty unless asked), and the mission's plan.json parsed (None
    unless asked, or when it has none)."""
    checkpoints: dict[str, list[FoundCheckpoint]]
    configs: FoundConfigs
    plan: dict | None
    #: Why the plan asked for could not be read ("" when it was, or was not asked).
    plan_problem: str = ""


def find_checkpoints(executor, batch_dir: str, tasks: list[str], *, configs: bool, plan: bool = False) -> Listed:
    """Every complete checkpoint of `tasks` in the mission folder `batch_dir`
    (no tensor is read), and, when asked, the tasks' configs (`FoundConfigs`:
    parsed, and their texts) and the mission's plan, in one command."""
    import json

    checkpoints: dict[str, list[FoundCheckpoint]] = {task: [] for task in tasks}
    found_configs = FoundConfigs()
    if not tasks and not plan:
        return Listed(checkpoints, found_configs, None)
    result = executor.run(["sh", "-c", _FIND, "sh", batch_dir, str(int(configs)), str(int(plan)), *tasks])
    if result.status != 0:
        raise HpcError(f"cannot list checkpoints in {batch_dir}: {result.stderr.strip()}")
    task = None
    read: dict[str, dict[str, str]] = {}            # checkpoint directory -> {key: first value}
    found_plan = None
    plan_problem = ""
    for line in result.stdout.splitlines():
        if line.startswith("T\t"):
            _gathered(checkpoints, task, read, batch_dir)
            task, read = line[2:], {}
        elif line.startswith("C\t"):
            parts = line.split("\t")
            if len(parts) != 3:
                continue
            try:
                text = base64.b64decode(parts[2]).decode("utf-8")
                found_configs[parts[1]] = yaml.load(text, Loader=_SAFE_LOADER)
            except (ValueError, yaml.YAMLError):   # UnicodeDecodeError is a ValueError
                continue
            found_configs.texts[parts[1]] = text
        elif line.startswith("M\t") and task is not None:
            read.setdefault(line[2:].rsplit("/", 1)[0], {})
        elif line.startswith("P\t"):
            try:
                found_plan = json.loads(base64.b64decode(line[2:]).decode("utf-8"))
            except ValueError as error:
                plan_problem = f"it is not JSON ({error})"
        elif line.startswith("E\t"):
            plan_problem = line[2:].strip()
        elif task is not None and ':"' in line:
            manifest, _, match = line.partition(':"')
            key, _, value = match.partition('":')
            directory = manifest.rsplit("/", 1)[0]
            read.setdefault(directory, {}).setdefault(key, value.strip().strip('"'))   # the first, as `head -1`
    _gathered(checkpoints, task, read, batch_dir)
    if plan and not plan_problem and not isinstance(found_plan, dict):
        plan_problem = "it is not a plan"
    return Listed(checkpoints, found_configs, found_plan if isinstance(found_plan, dict) else None, plan_problem)


def _gathered(checkpoints: dict[str, list[FoundCheckpoint]], task: str | None, read: dict[str, dict[str, str]],
              batch_dir: str) -> None:
    """Each checkpoint directory read for `task` added to its checkpoints (one still being written left out)."""
    if task not in checkpoints:
        return
    for directory, values in read.items():
        if directory.endswith(".tmp"):
            continue
        checkpoints[task].append(FoundCheckpoint(
            f"{batch_dir}/{directory}", _count(values.get("iteration", "")), _count(values.get("total_iterations", "")),
            values.get("created_at") or None))


def _count(text: str) -> int | None:
    return int(text) if text.isdigit() else None


def newest(found: list[tuple]) -> tuple | None:
    """The checkpoint with the highest iteration (ties: the later name), of
    items that start `(path, iteration)`."""
    usable = [item for item in found if item[1] is not None]
    return max(usable, key=lambda item: (item[1], item[0])) if usable else None
