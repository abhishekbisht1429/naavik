"""Where a checkpoint an import names is while the session is only looked at
(the session canvas, `check_session_config`), before anything is built: a
path in the repository, a launch's checkpoint found on this machine, or not
known until a launch gives or finds it. No checkpoint is read here."""

from __future__ import annotations

from collections.abc import Mapping
from pathlib import Path

from naavik.session.ask_at_launch import ASK_AT_LAUNCH, is_asked
from naavik.session.checkpoint_references import is_reference


class CheckpointUnreadable(ValueError):
    """An import's checkpoint is not readable here; the session may still
    find it where it is built."""


class CheckpointAtLaunch(CheckpointUnreadable):
    """An import's checkpoint is one a launch gives or finds: not known
    here, and nothing wrong."""


def previewed_checkpoint(checkpoint: str, root: Path,
                         launch_checkpoints: Mapping[str, Mapping[str, str]] | None = None) -> str:
    """The directory `checkpoint`, as an import writes it, is read from here:
    a path under `root`, or what `launch_checkpoints` says of a launch's
    checkpoint (reference -> {"path"} or {"problem"}). CheckpointAtLaunch or
    CheckpointUnreadable, saying why, when there is none."""
    # What the text is comes first: only a path is one under `root`.
    if is_asked(checkpoint):
        raise CheckpointAtLaunch(f"its checkpoint is given at launch ({ASK_AT_LAUNCH}), so what it brings in is "
                                 "known then")
    if is_reference(checkpoint):
        found = (launch_checkpoints or {}).get(checkpoint, {})
        if "problem" in found:
            raise CheckpointUnreadable(found["problem"])
        if "path" not in found:
            raise CheckpointAtLaunch(f"its checkpoint is found when it is launched ({checkpoint}), so what it "
                                     "brings in is known then")
        return found["path"]
    path = (root / checkpoint).resolve()
    if not path.is_relative_to(root) or "${" in checkpoint:
        raise CheckpointUnreadable(f"its checkpoint is not in this repository ({checkpoint})")
    return str(path)
