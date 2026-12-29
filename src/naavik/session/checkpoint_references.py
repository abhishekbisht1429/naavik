"""Checkpoint references: a launch's checkpoint named where a checkpoint's
path goes (an import's `checkpoint`, `trained_model.model_checkpoint_path`,
any field marked `ChoosesCheckpoint`).

`launch:<launch id>/<experiment>@<iteration>` names that experiment's
complete checkpoint at that iteration; `@latest` its newest complete one.
A launch resolves each reference in its experiments' configs when it is
compiled (`naavik launch`, `naavik run`, `validate`, the control room's
preview), where the run will start: the path it has on the host the
experiment runs on, copied there when the checkpoint is on another host,
and recorded with the experiment (`Task.checkpoints`). `@latest` is fixed
then, so a resume takes the same checkpoint. A session built directly from
a config, outside a launch, cannot resolve one, and says so.
"""

from __future__ import annotations

import re
from collections.abc import Iterator
from dataclasses import dataclass
from typing import Any

#: What every reference starts with.
PREFIX = "launch:"
LATEST = "latest"
_REFERENCE = re.compile(r"^launch:(?P<launch>[^/\s@]+)/(?P<experiment>[^@\s]+)@(?P<which>\d+|latest)$")
FORM = "launch:<launch id>/<experiment>@<iteration or latest>"


@dataclass(frozen=True)
class CheckpointReference:
    """A launch's checkpoint, as a reference names it."""

    launch: str
    experiment: str
    #: The iteration of the checkpoint; None: the newest complete one.
    iteration: int | None = None

    def __str__(self) -> str:
        return f"{PREFIX}{self.launch}/{self.experiment}@{LATEST if self.iteration is None else self.iteration}"


def is_reference(value: Any) -> bool:
    """Whether `value` is written as a reference (a string starting with
    `launch:`), well formed or not."""
    return isinstance(value, str) and value.startswith(PREFIX)


def parse_reference(text: str) -> CheckpointReference:
    """`text` as a reference; ValueError saying the form when it is not one."""
    found = _REFERENCE.match(text) if isinstance(text, str) else None
    if found is None:
        raise ValueError(f"{text!r} is not a checkpoint reference: write {FORM} "
                         "(such as launch:pretrain-20261201T080000Z-0123456789ab/base/000@2000)")
    which = found["which"]
    return CheckpointReference(found["launch"], found["experiment"], None if which == LATEST else int(which))


def references_in(value: Any, at: tuple = ()) -> Iterator[tuple[tuple, str]]:
    """(the keys and list positions to it, the text) of every string in
    `value` written as a reference, in order."""
    if is_reference(value):
        yield at, value
    elif isinstance(value, dict):
        for key, item in value.items():
            yield from references_in(item, (*at, key))
    elif isinstance(value, list):
        for index, item in enumerate(value):
            yield from references_in(item, (*at, index))


def unresolved_problem(text: str, where: str) -> str:
    """What a session built directly says of a reference it was given."""
    return (f"{where} is a checkpoint reference ({text}): it is resolved when a launch is compiled "
            "(naavik run or naavik launch, which find the checkpoint on the host the run starts on); "
            "a session built directly needs the checkpoint's path")
