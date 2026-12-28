"""Where recorded values come from and what was recorded.

`provenance` places each selected session: the campaign and mission file it
was launched from, its launch, and its experiment (whose name holds its job
and recipe). A session run without a launch (`naavik run`) has none of
these. `quantities` is the catalogue of what sessions recorded: each scalar,
tensor and table, by name.
"""

from __future__ import annotations

from collections.abc import Sequence
from contextlib import ExitStack
from dataclasses import dataclass

import numpy as np

from naavik.presentation import selecting
from naavik.presentation.expressions import sessions_of
from naavik.presentation.presentations import RecordedSession, Selection
from naavik.presentation.reading import recorded_scalars, session_key
from naavik.presentation.values import views_of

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


def provenance(selection: Selection) -> SessionsProvenance:
    """Where the sessions `selection` names come from."""
    found = [Provenance(each.session.session_id, each.session.session_dir, each.campaign, each.mission_file,
                        each.launch, each.experiment) for each in selecting.placed(selection)]
    return SessionsProvenance(tuple(found), _tree(found, 0))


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
    #: "scalar", "tensor", "table", "summary" or "picture".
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
    #: What it can be drawn as (`recorded_value`'s `view`); a scalar, as curves.
    views: tuple[str, ...] = ("line",)
    #: The iterations it was recorded at, in any of those sessions, as runs
    #: (first, last, step): recorded at every iteration from 1 to 157 is
    #: ((1, 157, 1),); every tenth, ((10, 150, 10),).
    recorded_at: tuple[tuple[int, int, int], ...] = ()


def quantities(sessions: Selection | Sequence[RecordedSession]) -> list[Quantity]:
    """What `sessions` (a `Selection`, or the sessions themselves) recorded, by name (a name recorded as two kinds is
    two quantities). Scalars that are in no event (written only to
    TensorBoard files) are not listed."""
    found: dict[tuple[str, str], dict] = {}

    def add(name: str, kind: str, iterations, described: dict) -> None:
        entry = found.setdefault((name, kind), {"sessions": 0, "recordings": 0, "first": min(iterations),
                                                "last": max(iterations), **described})
        entry["sessions"] += 1
        entry["recordings"] += len(iterations)
        entry.setdefault("at", []).append(np.asarray(list(iterations), np.int64))
        entry["first"], entry["last"] = min(entry["first"], min(iterations)), max(entry["last"], max(iterations))

    with ExitStack() as held:
        for session in sorted({session_key(session.session_dir, session.host): session
                               for session in sessions_of(sessions)}.items()):
            recorded = held.enter_context(recorded_scalars(session[1].session_dir, store=session[1].store,
                                                           host=session[1].host))
            for name, series in recorded.series.items():
                add(name, "scalar", series.iterations, {})
            for name, saved in recorded.saved.items():
                add(name, saved.kind, list(saved.files), {
                    "shape": tuple(int(size) for size in saved.shape), "dtype": saved.dtype,
                    "columns": None if saved.columns is None else tuple(saved.columns), "view": saved.view})
    return [Quantity(name=name, kind=kind, sessions=entry["sessions"], recordings=entry["recordings"],
                     first_iteration=int(entry["first"]), last_iteration=int(entry["last"]),
                     shape=entry.get("shape"), dtype=entry.get("dtype"), columns=entry.get("columns"),
                     view=entry.get("view"),
                     views=("line",) if kind == "scalar" else views_of(kind, entry["shape"]),
                     recorded_at=_runs(np.unique(np.concatenate(entry["at"]))))
            for (name, kind), entry in sorted(found.items())]


def _runs(iterations: np.ndarray) -> tuple[tuple[int, int, int], ...]:
    """Iterations in order, each once, as runs (first, last, step) of evenly spaced ones."""
    if len(iterations) > 2:                                    # the usual case, without a walk: evenly spaced
        first, last, step = int(iterations[0]), int(iterations[-1]), int(iterations[1]) - int(iterations[0])
        if np.array_equal(iterations, np.arange(first, last + 1, step)):
            return ((first, last, step),)
    at = iterations.tolist()
    runs, start = [], 0
    while start < len(at):
        end, step = start, 1
        if start + 1 < len(at):
            end, step = start + 1, at[start + 1] - at[start]
            while end + 1 < len(at) and at[end + 1] - at[end] == step:
                end += 1
        runs.append((at[start], at[end], step))
        start = end + 1
    return tuple(runs)


__all__ = ["LEVELS", "Provenance", "ProvenanceNode", "Quantity", "SessionsProvenance", "provenance", "quantities"]
