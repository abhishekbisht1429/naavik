"""From a `Selection` to the sessions it names: the one place of this package
that knows how sessions are found, compared and launched.

Finding sessions, the settings they differ in and their seed groups is
`naavik.reporting`'s (`discover_sessions`, `summarize_sessions`); a launch's
file and campaign are what its receipt records (`naavik.launcher`,
`naavik.config_files.campaigns`). What they refuse is raised here as this
package's `PresentationError`.
"""

from __future__ import annotations

import hashlib
import os
import pickle
import threading
from collections import OrderedDict
from dataclasses import dataclass, field
from typing import Any

from naavik.presentation.linking import Analysed
from naavik.presentation.presentations import (MissingLaunch, NotFetched, PresentationError, RecordedSession,
                                               Selection)


@dataclass(frozen=True)
class Placed:
    """Where a selected session comes from, as far as it is recorded."""

    session: RecordedSession
    campaign: str | None
    mission_file: str | None
    launch: str | None
    experiment: str | None


@dataclass
class _Selected:
    """What a selection was made into: reporting's summary of it, where its
    launches are read, and (made when first asked) its settings."""

    summary: Any
    sources: list
    settings: tuple | None = field(default=None)


#: How many selections are kept, each with what it was made into (the least recently asked forgotten first).
KEPT_SELECTIONS = 8
#: By the selection and a digest of what discovery found for it: anything found otherwise (a session
#: changed, added or removed; a record, a launch) is another key, so what is kept is never stale.
_kept: OrderedDict[tuple[Selection, str], _Selected] = OrderedDict()
_keeping = threading.Lock()


def _selected(selection: Selection) -> _Selected:
    """The selection made into its summary: the sessions are found on every
    call (so a change is seen); the summary, and what is derived from it, are
    made again only when what was found differs."""
    from naavik.reporting import ReportError, discover_sessions, summarize_sessions
    from naavik.reporting.sources import NotFetched as CopiesMissing, mission_sources, session_roots
    from naavik.reporting.summary import DEFAULT_IGNORED_KEYS, DEFAULT_SEED_KEYS

    try:
        sources = mission_sources(selection.launches, fetched=selection.fetched)
        roots = session_roots(runs=selection.runs) + [source.path for source in sources] + list(selection.directories)
        # The sessions' own event stores are read by this package (`reading`): not by discovery as well.
        discovery = discover_sessions(*roots, include=selection.include, exclude=selection.exclude,
                                      metrics_from_events=False)
        key = (selection, hashlib.sha256(pickle.dumps((discovery, sources), pickle.HIGHEST_PROTOCOL)).hexdigest())
        with _keeping:
            kept = _kept.get(key)
            if kept is not None:
                _kept.move_to_end(key)
                return kept
        summary = summarize_sessions(
            discovery, None, group_by_seed=selection.seed_groups,
            seed_keys=DEFAULT_SEED_KEYS if selection.seed_keys is None else selection.seed_keys,
            ignored_keys=DEFAULT_IGNORED_KEYS if selection.ignored_keys is None else selection.ignored_keys,
            configurations=_configurations(selection, sources, discovery))
    except CopiesMissing as error:
        raise NotFetched([MissingLaunch(copy.index, copy.mission, copy.message) for copy in error.missing]) from None
    except ReportError as error:
        raise PresentationError(str(error)) from None
    made = _Selected(summary, sources)
    with _keeping:
        _kept[key] = made
        while len(_kept) > KEPT_SELECTIONS:
            _kept.popitem(last=False)
    return made


def _configurations(selection: Selection, sources, discovery) -> dict[str, str]:
    """The selected launches' runs, each with its configuration (`comparison.configurations.run_configurations`:
    the rule the launches' overview groups by), when the selection groups by the usual keys; none otherwise."""
    from naavik.reporting.summary import usual_keys

    if not (selection.seed_groups and sources and usual_keys(selection.seed_keys, selection.ignored_keys)):
        return {}
    from naavik.comparison.configurations import run_configurations

    return run_configurations(sources, discovery.sessions)


def _summary(selection: Selection):
    """(reporting's summary of the selection -- its sessions, the settings they
    differ in and their seed groups, no tag reported: every value is this
    package's to compute -- and where its launches are read). Shared by every
    caller asking for the same selection: read, never changed."""
    selected = _selected(selection)
    return selected.summary, selected.sources


def _session(item) -> RecordedSession:
    """A summarised session as this package reads it: one with TensorBoard
    files is given with the scalars the summary read (those files and its
    events merged, as reports show them); one without is read from its events."""
    return RecordedSession(item.session_id, item.record.session_dir, item.group,
                           item.record.scalars if item.record.writers else None)


def sessions_of(selection: Selection) -> list[RecordedSession]:
    """The sessions `selection` names, each with its seed group."""
    summary, _ = _summary(selection)
    return [_session(item) for item in summary.sessions]


def placed(selection: Selection) -> list[Placed]:
    """The sessions `selection` names, each with where it comes from: a
    session inside a launch's directory (or fetched copy) is of that launch,
    whose receipt says the file it was made from."""
    summary, sources = _summary(selection)
    return [Placed(_session(item), campaign, mission_file, launch, item.record.task)
            for item, (launch, campaign, mission_file) in zip(summary.sessions, _launches_of(summary, sources))]


def _launches_of(summary, sources) -> list[tuple[str | None, str | None, str | None]]:
    """Each summarised session's (launch, its campaign, the file it was made
    from): of the launch whose directory (or fetched copy) holds it; Nones
    for a session under no launch."""
    from naavik.config_files.campaigns import launch_campaign, launched_file
    from naavik.launcher.actions.receipts import load_receipt

    launches = []
    for source in sources:
        _, receipt = load_receipt(source.mission)
        launches.append((os.path.realpath(source.path).rstrip(os.sep) + os.sep, source.mission,
                         launch_campaign(receipt), launched_file(receipt)))
    found = []
    for item in summary.sessions:
        real = os.path.realpath(item.record.session_dir) if launches else ""
        _, launch, campaign, mission_file = next((each for each in launches if real.startswith(each[0])),
                                                 (None, None, None, None))
        found.append((launch, campaign, mission_file))
    return found


def settings_of(selection: Selection) -> tuple[list[str], list[tuple[RecordedSession, dict[str, Any]]], list[Analysed]]:
    """(the settings the selected sessions differ in, seeds left out when they
    are grouped; each session with its value of every one of them; those of
    the sessions that analysed a checkpoint -- their record names its source
    -- each with where it stands). An analysis stands by which analysis it is
    (its session file and its own settings), the training session and the
    checkpoint it analysed, and that training session's settings; a seed of
    the analysis's own, and the training's seeds, are kept as seeds."""
    selected = _selected(selection)
    if selected.settings is None:
        selected.settings = _settings(selected.summary, selected.sources)
    columns, rows, analysed = selected.settings
    return list(columns), list(rows), list(analysed)


def _settings(summary, sources) -> tuple[list[str], list[tuple[RecordedSession, dict[str, Any]]], list[Analysed]]:
    from naavik.reporting.summary import SOURCE_PREFIX

    columns = [column.name for column in summary.columns if not column.seed]
    rows = [(_session(item), {name: item.hyperparameters.get(name) for name in columns}) for item in summary.sessions]
    own = [column for column in summary.columns if not column.name.startswith(SOURCE_PREFIX)]
    trained = [column for column in summary.columns
               if column.name.startswith(SOURCE_PREFIX) and column.name != f"{SOURCE_PREFIX}iteration"]
    analysed = []
    for item, (launch, _, _) in zip(summary.sessions, _launches_of(summary, sources)):
        source = item.record.source
        iteration = source.get("iteration") if isinstance(source, dict) else None
        if isinstance(iteration, bool) or not isinstance(iteration, int):
            continue                       # not an analysis of a checkpoint
        total = source.get("total_iterations")

        def said(of_columns, item=item) -> tuple:
            return tuple((column.name, item.hyperparameters.get(column.name)) for column in of_columns)

        analysed.append(Analysed(
            session=_session(item),
            analysis=(item.record.config_file, said(own)),
            analysis_group=(item.record.config_file, said([column for column in own if not column.seed])),
            trained=(str(source.get("mission")), str(source.get("experiment"))),
            checkpoint=iteration,
            training={column.name[len(SOURCE_PREFIX):]: item.hyperparameters.get(column.name)
                      for column in trained if not column.seed},
            training_seed=said([column for column in trained if column.seed]),
            started=(os.path.basename(os.path.normpath(item.record.session_dir)), item.session_id),
            launch=launch, experiment=item.record.task,
            total_iterations=total if isinstance(total, int) and not isinstance(total, bool) and total > 0 else None))
    return columns, rows, analysed


__all__ = ["Placed", "placed", "sessions_of", "settings_of"]
