"""How a quantity of an analysis is combined over its batches, as chosen
where its results are shown: kept on this machine, apart from the sessions
(what they recorded stays as written) and from the session file (whose
`data_recorder` may say a strategy of its own; a choice stands in place of
it).

A choice is for a quantity of an analysis session file of a repository. They
are an event store (`naavik.events`), `$XDG_STATE_HOME/naavik/presentation/
events.jsonl`, read by folding: each `CombineChanged` sets or removes one
choice, and the latest for (repository, session file, quantity) wins. Each
write holds the store's file lock (`services.file_lock`)."""

from __future__ import annotations

from dataclasses import dataclass
from pathlib import Path

from naavik import events
from naavik.launcher.errors import HpcError
from naavik.launcher.services.file_lock import FileLock
from naavik.quantities import CombineChoice

EVENTS_FILE = "events.jsonl"
LOCK_FILE = "lock"


@events.event_type("presentation.combine_changed")
@dataclass(frozen=True)
class CombineChanged:
    """The choice for `quantity` of the analyses of `session_file` set
    (`present`) or removed."""

    #: The repository the session file is of, by its path.
    repository: str
    #: The analysis session file, as its launches record it (`configs/probe.yaml`).
    session_file: str
    quantity: str
    #: What `naavik.quantities.CombineChoice` takes; None each when removed.
    combine: str | None
    weight: str | None
    sample_axis: str | None
    present: bool


def choices_dir() -> Path:
    from naavik.paths import app_dir

    return app_dir("state") / "presentation"


def _named(repository: Path | str, session_file: str, quantity: str) -> tuple[str, str, str]:
    for what, name in (("an analysis session file", session_file), ("a quantity", quantity)):
        if not isinstance(name, str) or not name.strip():
            raise HpcError(f"a combine strategy is chosen for a quantity of an analysis session file; got {name!r} as {what}")
    return str(Path(repository).resolve()), session_file, quantity


def choose_combine(repository: Path | str, session_file: str, quantity: str, choice: CombineChoice | None, *,
                   directory: Path | None = None) -> dict[tuple[str, str], CombineChoice]:
    """Set the choice for `quantity` of the analyses of `session_file` (in
    `repository`), or remove it (`choice` None: what the session file says
    stands again); the repository's choices now, as `combine_choices` gives
    them."""
    root, session_file, quantity = _named(repository, session_file, quantity)
    said = {"combine": None, "weight": None, "sample_axis": None} if choice is None else choice.as_json()
    folder = directory if directory is not None else choices_dir()
    lock = FileLock(folder / LOCK_FILE)
    lock.acquire({"operation": "choose combine"}, wait=True)
    try:
        writer = events.EventWriter(events.FileStore(folder / EVENTS_FILE))
        try:
            writer.emit(CombineChanged(root, session_file, quantity, present=choice is not None, **said))
        finally:
            writer.close("succeeded")
    finally:
        lock.release()
    return combine_choices(repository, directory=folder)


def combine_choices(repository: Path | str, *, directory: Path | None = None) -> dict[tuple[str, str], CombineChoice]:
    """Every choice made for `repository`'s analyses, by (analysis session
    file, quantity), in the order each was first chosen: what
    `naavik.presentation` takes as `combines`."""
    root = str(Path(repository).resolve())
    store = (directory if directory is not None else choices_dir()) / EVENTS_FILE
    chosen: dict[tuple[str, str], CombineChoice | None] = {}
    if store.is_file():
        reader = events.EventReader(events.FileStore(store))
        cursor = None
        while (result := reader.read(cursor)).events:
            cursor = result.cursor
            for event in result.events:
                change = event.data
                if event.type != "presentation.combine_changed" or change["repository"] != root:
                    continue
                key = (change["session_file"], change["quantity"])
                chosen[key] = (CombineChoice(change["combine"], change["weight"], change["sample_axis"])
                               if change["present"] else None)
    return {key: choice for key, choice in chosen.items() if choice is not None}


__all__ = ["CombineChanged", "choices_dir", "choose_combine", "combine_choices"]
