"""Which experiments are the same configuration, answered once for whoever
groups runs: the overview's configurations, a report's seed groups, a
chart's bands.

The rule is `config.same_configuration`: equal in every setting but the
seed, compared by what they mean (component by component, defaults filled
in, a path filled in when launched compared as written), whatever launch
each is of. The code is not a setting: one configuration run on two commits
is one, and says both (`Replicates.commits`).

`run_configurations` gives the rule to those who read runs from folders
(`naavik.reporting`, `naavik.presentation`): each run of an experiment of the
launches read, with its configuration's key."""

from __future__ import annotations

import os
from dataclasses import dataclass
from pathlib import Path
from typing import Any, Iterable, Sequence

from naavik.comparison.config import SEEDS, ConfigComparison, Fact, config_comparison, same_configuration
from naavik.comparison.effective import (
    CHECKPOINT, EffectiveConfig, effective_configs, is_analysis, launch_experiments)
from naavik.launcher.errors import HpcError


@dataclass(frozen=True)
class Replicates:
    """Experiments of the same configuration but the seed, from any launches."""

    experiments: tuple[str, ...]
    #: Each one's seed, in that order (None: it has none).
    seeds: tuple[Any, ...]
    #: The launches they are of, each once, the first met first.
    launches: tuple[str, ...]
    #: The commits those launches ran, each once (one not known is left out): more than one, and the same
    #: configuration ran on code that may differ.
    commits: tuple[str, ...]

    @property
    def key(self) -> str:
        """What names it among the experiments compared: its first experiment."""
        return self.experiments[0]


@dataclass(frozen=True)
class Configurations:
    """`configurations`' answer."""

    #: The experiments placed, in the order given (one whose session is not known is left out: `problems`).
    experiments: tuple[str, ...]
    #: Their groups of the same configuration, in the order first met.
    groups: tuple[Replicates, ...]
    #: Every setting compared (those that differ and those shared; with `apart_checkpoints`, but the checkpoint
    #: each was given), each with every compared one's value: `column_of` says which is whose.
    facts: tuple[Fact, ...]
    #: The comparison they come from (`config_comparison`), over the experiments and those compared beside them.
    comparison: ConfigComparison

    @property
    def problems(self) -> tuple[str, ...]:
        return self.comparison.problems

    @property
    def defaults_filled(self) -> bool:
        return self.comparison.defaults_filled

    def column_of(self, experiment: str) -> int | None:
        """Where `experiment`'s (or one compared beside them's) value is in each of `facts`; None: it is left out."""
        return self._columns.get(experiment)

    def group_of(self, experiment: str) -> int | None:
        """The group (`groups`) `experiment` is in; None: it is not placed."""
        return self._groups.get(experiment)

    @property
    def _columns(self) -> dict[str, int]:
        return _once(self, "_columns_", lambda: {
            experiment: index for index, experiment in enumerate(self.comparison.experiments)})

    @property
    def _groups(self) -> dict[str, int]:
        return _once(self, "_groups_", lambda: {
            experiment: index for index, group in enumerate(self.groups) for experiment in group.experiments})


def _once(owner, name: str, make):
    found = owner.__dict__.get(name)
    if found is None:
        found = make()
        object.__setattr__(owner, name, found)
    return found


def configurations(configs: Iterable[EffectiveConfig], *, beside: Iterable[EffectiveConfig] = (),
                   defaults="catalog", apart_checkpoints: bool = False) -> Configurations:
    """`configs` (experiments, as `effective_configs` gives them) in their
    groups of the same configuration. `beside`: others compared with them and
    not grouped (session files as written, to place configurations by);
    `defaults`: as `config_comparison`'s; `apart_checkpoints`: the checkpoint
    each one was given (a `from_mission`'s) does not tell configurations apart
    (analyses: what each analysed is its own matter)."""
    configs = list(configs)
    found = config_comparison([*configs, *beside], defaults=defaults)
    position = {experiment: index for index, experiment in enumerate(found.experiments)}
    placed = [config for config in configs if config.experiment in position]
    columns = [position[config.experiment] for config in placed]
    facts = tuple(fact for fact in (*found.varying, *found.shared)
                  if not (apart_checkpoints and any(value.origin is not None and value.origin.kind == CHECKPOINT
                                                    for value in fact.values)))
    sliced = ConfigComparison(
        experiments=tuple(config.experiment for config in placed), components=(),
        varying=tuple(Fact(fact.component, fact.path, tuple(fact.values[column] for column in columns))
                      for fact in facts), shared=())
    seed_fact = next((fact for fact in facts if (fact.component, fact.path) in SEEDS), None)
    of = {config.experiment: config for config in placed}

    def seed(experiment: str) -> Any:
        value = None if seed_fact is None else seed_fact.values[position[experiment]]
        return None if value is None or not value.present else value.value

    groups = tuple(Replicates(
        experiments=group, seeds=tuple(seed(experiment) for experiment in group),
        launches=tuple(dict.fromkeys(of[experiment].launch for experiment in group)),
        commits=tuple(dict.fromkeys(of[experiment].commit for experiment in group if of[experiment].commit)))
        for group in same_configuration(sliced))
    return Configurations(tuple(config.experiment for config in placed), groups, facts, found)


def run_configurations(sources: Sequence, sessions: Sequence, *, defaults="catalog") -> dict[str, str]:
    """Each of `sessions` (`reporting.SessionRecord`s) that is the run of a
    training experiment of the launches read (`sources`:
    `reporting.sources.MissionSource`s): its session id with its
    configuration's key (`Replicates.key`), equal for runs of the same
    configuration across the launches. A session of no launch read, of a launch
    whose receipt records no sessions or cannot be read, or of an analysis has
    none: whoever groups keeps its own rule for it."""
    from naavik.launcher.actions.file_and_launch_graph import experiment_node

    placed: list[tuple[str, str | None, str, set[str]]] = []      # folder, receipts directory, launch, experiments
    for source in sources:
        receipts = None if getattr(source, "receipt", None) is None else str(Path(source.receipt).parent)
        try:
            names = set(launch_experiments(source.mission, receipts_dir=receipts))
        except HpcError:
            continue
        placed.append((os.path.realpath(source.path).rstrip(os.sep) + os.sep, receipts, source.mission, names))
    if not placed:
        return {}
    of_session: dict[str, str] = {}
    by_receipts: dict[str | None, dict[str, None]] = {}
    for session in sessions:
        if session.task is None:
            continue
        real = os.path.realpath(session.session_dir)
        for folder, receipts, launch, names in placed:
            if real.startswith(folder) and session.task in names:
                of_session[session.session_id] = experiment_node(launch, session.task)
                by_receipts.setdefault(receipts, {})[of_session[session.session_id]] = None
                break
    configs: list[EffectiveConfig] = []
    for receipts, experiments in by_receipts.items():
        try:
            configs += effective_configs(experiments, receipts_dir=receipts)
        except HpcError:
            continue
    found = configurations([config for config in configs if config.session is not None and not is_analysis(config)],
                           defaults=defaults)
    keys = {experiment: group.key for group in found.groups for experiment in group.experiments}
    return {session: keys[experiment] for session, experiment in of_session.items() if experiment in keys}


__all__ = ["Configurations", "Replicates", "configurations", "run_configurations"]
