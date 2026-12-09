"""Where recorded values come from and what was recorded.

`provenance` places each session a summary compares: the campaign and
mission file it was launched from, its launch, and its experiment (whose
name holds its job and recipe). A session run without a launch
(`naavik run`) has none of these. `quantities` is the catalogue of what
sessions recorded: each scalar, tensor and table, by name.

Nothing here is new knowledge: the launch of a session is the launch whose
directory (or fetched copy) holds it, its file and campaign are what the
launch's receipt records, and its experiment is its task's name.
"""

from __future__ import annotations

import json
import os
from collections.abc import Sequence
from contextlib import ExitStack
from dataclasses import dataclass

from naavik.presentation.presentations import RecordedSession
from naavik.presentation.reading import recorded_scalars

#: The levels of provenance, outermost first.
LEVELS = ("campaign", "mission", "launch", "job", "recipe", "experiment", "session")


@dataclass(frozen=True)
class Provenance:
    """Where one session's values come from; None where it is not known or
    there is none (a session run without a launch has no launch)."""

    session_id: str
    session_dir: str
    #: The campaign of the file launched, and that file from its repository's root.
    campaign: str | None
    mission_file: str | None
    #: The launch's ID.
    launch: str | None
    #: The experiment's name, `<job>/<recipe>/<NNN>`.
    experiment: str | None

    @property
    def job(self) -> str | None:
        return _part(self.experiment, 0)

    @property
    def recipe(self) -> str | None:
        return _part(self.experiment, 1)

    def at(self, level: str) -> str | None:
        """Its name at `level` (one of `LEVELS`)."""
        return {"campaign": self.campaign, "mission": self.mission_file, "launch": self.launch, "job": self.job,
                "recipe": self.recipe, "experiment": self.experiment, "session": self.session_id}[level]


def _part(experiment: str | None, index: int) -> str | None:
    parts = (experiment or "").split("/")
    return parts[index] if len(parts) == 3 else None


@dataclass(frozen=True)
class ProvenanceNode:
    """One level of the tree: what is under one campaign, mission, launch,
    job, recipe, experiment, or a session itself."""

    level: str
    #: None: the sessions under it have no name at this level.
    name: str | None
    #: How many sessions are under it.
    sessions: int
    children: tuple[ProvenanceNode, ...]


@dataclass(frozen=True)
class SessionsProvenance:
    """The provenance of sessions: each one's, and all of them as a tree."""

    sessions: tuple[Provenance, ...]
    #: The campaigns, each holding its missions, and so on down to sessions.
    tree: tuple[ProvenanceNode, ...]


def provenance(summary, sources: Sequence = ()) -> SessionsProvenance:
    """Where the sessions of `summary` (a `reporting.Summary`) come from.
    `sources`: where the launches compared are read
    (`reporting.sources.mission_sources`); a session inside one of them is of
    that launch."""
    launches = [(os.path.realpath(source.path), source.mission, _receipt(source.mission)) for source in sources]
    placed = []
    for item in summary.sessions:
        real = os.path.realpath(item.record.session_dir)
        launch, receipt = next(((mission, receipt) for path, mission, receipt in launches
                                if real.startswith(path.rstrip(os.sep) + os.sep)), (None, None))
        campaign, mission_file = _launched_from(receipt)
        placed.append(Provenance(item.session_id, item.record.session_dir, campaign, mission_file, launch,
                                 item.record.task))
    return SessionsProvenance(tuple(placed), _tree(placed, 0))


def _receipt(launch: str) -> dict | None:
    """The launch's receipt on this machine; None when it cannot be read."""
    from naavik.launcher.services.receipt import default_receipts_dir

    try:
        with open(os.path.join(default_receipts_dir(), f"{launch}.json"), encoding="utf-8") as file:
            receipt = json.load(file)
    except (OSError, ValueError):
        return None
    return receipt if isinstance(receipt, dict) else None


def _launched_from(receipt: dict | None) -> tuple[str | None, str | None]:
    if receipt is None:
        return None, None
    from naavik.config_files.campaigns import launch_campaign, launched_file

    return launch_campaign(receipt), launched_file(receipt)


def _tree(placed: list[Provenance], depth: int) -> tuple[ProvenanceNode, ...]:
    if depth == len(LEVELS):
        return ()
    under: dict[str | None, list[Provenance]] = {}
    for each in placed:
        under.setdefault(each.at(LEVELS[depth]), []).append(each)
    return tuple(ProvenanceNode(LEVELS[depth], name, len(members), _tree(members, depth + 1))
                 for name, members in under.items())


@dataclass(frozen=True)
class Quantity:
    """Something sessions recorded, by name."""

    name: str
    #: "scalar", "tensor" or "table".
    kind: str
    #: How many of the sessions recorded it.
    sessions: int
    #: How many values (a scalar's) or files (a tensor's, a table's) there
    #: are, over those sessions, and the iterations they span.
    recordings: int
    first_iteration: int
    last_iteration: int
    #: Of a tensor or table, as the first session that has it recorded it
    #: last: a tensor's shape and element type, a table's (rows, columns)
    #: and column names, and the chart its config suggests.
    shape: tuple[int, ...] | None = None
    dtype: str | None = None
    columns: tuple[str, ...] | None = None
    view: str | None = None


def quantities(sessions: Sequence[RecordedSession]) -> list[Quantity]:
    """What `sessions` recorded, by name (a name recorded as two kinds is
    two quantities). Scalars that are in no event (written only to
    TensorBoard files) are not listed."""
    found: dict[tuple[str, str], dict] = {}

    def add(name: str, kind: str, iterations, described: dict) -> None:
        entry = found.setdefault((name, kind), {"sessions": 0, "recordings": 0, "first": min(iterations),
                                                "last": max(iterations), **described})
        entry["sessions"] += 1
        entry["recordings"] += len(iterations)
        entry["first"], entry["last"] = min(entry["first"], min(iterations)), max(entry["last"], max(iterations))

    with ExitStack() as held:
        for session in sorted({os.path.abspath(session.session_dir) for session in sessions}):
            recorded = held.enter_context(recorded_scalars(session))
            for name, series in recorded.series.items():
                add(name, "scalar", series.iterations, {})
            for name, saved in recorded.saved.items():
                add(name, saved.kind, list(saved.files), {
                    "shape": tuple(int(size) for size in saved.shape), "dtype": saved.dtype,
                    "columns": None if saved.columns is None else tuple(saved.columns), "view": saved.view})
    return [Quantity(name=name, kind=kind, sessions=entry["sessions"], recordings=entry["recordings"],
                     first_iteration=int(entry["first"]), last_iteration=int(entry["last"]),
                     shape=entry.get("shape"), dtype=entry.get("dtype"), columns=entry.get("columns"),
                     view=entry.get("view"))
            for (name, kind), entry in sorted(found.items())]


__all__ = ["LEVELS", "Provenance", "ProvenanceNode", "Quantity", "SessionsProvenance", "provenance", "quantities"]
