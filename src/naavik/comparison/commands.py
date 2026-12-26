"""`naavik compare`: experiments' configs compared by what they mean
(`naavik.comparison`).

    naavik compare TARGET... [--metric TAG[:min|:max]] [--fetched DIR] [--repository PATH] [--json]
    naavik compare --side NAME=TARGET[,TARGET...] --side ... [--baseline NAME] [--step N] [...]

A TARGET is an experiment (`experiment:<launch id>/<group>/<recipe>/<number>`),
a launch (`launch:<id>` or the id: its experiments), a tag (`tag:<name>`:
the experiments it selects in the checkout at `--repository`, default the
current folder) or a config file of that checkout (`file:<path>`: a mission
file, a session file or a file sessions include, for the experiments under
it). What differs is printed first, each value with where it
comes from (a component not every one has: its entry, once); then what comes
with such a component (its settings, equal where it is); then the experiments
of the same configuration but the seed; then what they all share.

Then how they did, when their runs are here (where they ran, or fetched
copies in `--fetched`, default where `naavik fetch` run here puts them):
each configuration's score by `--metric` (default: a held-out metric they
write), the best and those it is not clearly better than, the verdict
between each configuration and those it differs from least, and what each
setting does (`naavik.comparison.outcome`: a difference counts past the
noise their seeds show).

With `--side`s, what is named is compared as sides (`naavik.comparison.sides`):
how each side and the baseline (`--baseline`, default the first) are related
in the checkout's graph, what differs between them with the file that sets
each value, and how the side did against the baseline: the verdict between
two configurations, where a run sits among the rest of what it is part of,
sets pair by pair, or by the best of each. A session file named is compared
as it is written now, whether anything ran it.
"""

from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path

EXIT_ERROR = 2


def _parser(prog: str) -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(prog=prog, allow_abbrev=False,
                                     description="Experiments' configs compared by what they mean: component by "
                                                 "component, defaults filled in, each value with where it comes from.")
    parser.add_argument("targets", nargs="*", metavar="TARGET",
                        help="experiment:<launch id>/<name>, launch:<id> (its experiments), tag:<name>, or "
                             "file:<path> (the experiments under that config file)")
    parser.add_argument("--side", action="append", default=[], metavar="NAME=TARGET[,TARGET...]",
                        help="compare as sides instead: a side by its name and what it is (repeatable)")
    parser.add_argument("--baseline", metavar="NAME", help="the side the others are read against (default: the first)")
    parser.add_argument("--step", type=int, metavar="N", help="with sides: read no verdict further than this step")
    parser.add_argument("--metric", metavar="TAG[:min|:max]",
                        help="what to score them by, and which way is better (default: a held-out metric their runs "
                             "write, the way its name suggests)")
    parser.add_argument("--fetched", type=Path, metavar="DIR",
                        help="where fetched copies of their launches are (default: where `naavik fetch` run here "
                             "puts them)")
    parser.add_argument("--repository", type=Path, default=Path("."),
                        help="the checkout whose tags `tag:` names, and whose files `file:` does (default: the "
                             "current folder)")
    parser.add_argument("--json", action="store_true", help="print JSON")
    return parser


def compared(targets, *, root=None, receipts_dir=None, defaults="catalog"):
    """(the comparison, its groups of the same configuration) of the experiments `targets` name."""
    from naavik.comparison import config_comparison, effective_configs
    from naavik.comparison.config import same_configuration
    from naavik.comparison.targets import experiments_of

    experiments = experiments_of(targets, root=root, receipts_dir=receipts_dir)
    found = config_comparison(effective_configs(experiments, receipts_dir=receipts_dir), defaults=defaults)
    return found, same_configuration(found)


def scored_by(experiments, *, receipts_dir=None, fetched=None, metric=None, defaults="catalog"):
    """`experiments` compared by their runs read here (`experiments.compare_experiments`: their launches as last
    observed, their runs where they ran or in `fetched`), scored by `metric` (`TAG[:min|:max]`; None: a held-out
    metric they write). ComparisonError when `metric` is asked and no run read here writes it."""
    from naavik.comparison.effective import ComparisonError
    from naavik.comparison.experiments import compare_experiments, launches_of
    from naavik.launcher.actions.experiments import fetch_destination

    outcome = outcome_asked(metric)
    made = compare_experiments(experiments, launches_of(experiments, receipts_dir=receipts_dir),
                               fetched=str(fetched or fetch_destination(Path("."))), outcome=outcome,
                               defaults=defaults)
    if outcome is not None and outcome.tag not in made.tags:
        written = f"they write {', '.join(made.tags)}" if made.tags else "none of their runs is here"
        raise ComparisonError(f"no run read here writes {outcome.tag!r} ({written})")
    return made


def outcome_asked(metric: str | None):
    """The outcome `metric` asks to score by (`TAG[:min|:max]`; None: none asked)."""
    from naavik.comparison.outcome import Outcome, higher_is_better
    from naavik.reporting.summary import Metric

    if metric is None:
        return None
    asked = Metric.parse(metric)
    return Outcome(asked.tag, higher_is_better=higher_is_better(asked.tag) if asked.direction is None
                   else asked.direction == "max")


def outcome_json(made) -> dict | None:
    """How the experiments compared (`experiments.Compared`) did; None: nothing is scored."""
    if made.scored is None or not made.tags:
        return None
    graph, scored = made.graph, made.scored

    def spread(found):
        return None if found is None else {"mean": found.mean, "std": found.std, "n": found.n}

    def address(fact):
        return "the session file" if fact is None else graph.facts[fact].address

    def value(effect, item):
        if effect.fact is not None:
            return item.value
        start = graph.starts[item.value]
        return f"{start.session_file} v{start.version}"

    return {
        "tag": scored.outcome.tag, "reading": scored.outcome.reading, "last_n": scored.outcome.last_n,
        "higher_is_better": scored.outcome.higher_is_better,
        "configurations": [{"experiments": list(node.experiments), "score": spread(score.score),
                            "so_far": spread(score.so_far), "failed": score.failed, "unread": score.unread}
                           for node, score in zip(graph.nodes, scored.nodes)],
        "best": scored.best, "rivals": list(scored.rivals),
        "seed_spread": None if scored.spread is None else {"std": scored.spread.std, "freedom": scored.spread.freedom},
        "pairs": [{"a": link.a, "b": link.b, "differ": [address(fact) for fact in link.settings]
                   + (["the session file"] if link.file else []),
                   "verdict": verdict.verdict, "difference": verdict.difference, "noise": verdict.noise,
                   "margin": verdict.margin, "step": verdict.step, "better": verdict.better,
                   "cautions": list(verdict.cautions)} for link, verdict in zip(graph.links, scored.links)],
        "effects": [{"setting": address(effect.fact), "pairs": len(effect.pairs), "winner": effect.winner,
                     "values": [{"value": value(effect, item), "of": item.of, "wins": item.wins, "clear": item.clear,
                                 "gain": item.gain} for item in effect.values]}
                    for effect in scored.effects],
        "not_here": sorted(launch for launch, here in made.here.items() if not here)}


def as_json(found, groups) -> dict:
    def origin(item):
        return None if item is None else {"kind": item.kind, "file": item.file, "at": item.at,
                                          "as_written": item.as_written}

    def fact(item):
        return {"component": item.component, "path": list(item.path), "address": item.address,
                "values": [{"value": value.value, "present": value.present, "default": value.default,
                            "origin": origin(value.origin)} for value in item.values]}

    return {"experiments": list(found.experiments), "groups": [list(group) for group in groups],
            "components": [{"name": item.name, "implementation": item.implementation, "present": list(item.present)}
                           for item in found.components],
            "varying": [fact(item) for item in found.varying], "shared": [fact(item) for item in found.shared],
            "defaults_filled": found.defaults_filled, "problems": list(found.problems),
            "within": [fact(item) for item in found.within]}


#: How a reading is said (`outcome.READINGS`).
_READ_BY = {"last": "its last point", "best": "its best point", "mean_last_n": "the mean of its last {n} points"}
#: What else may explain a difference (`outcome.CAUTIONS`), each in a few words.
_CAUTIONS = {"code": "different code", "data_per_step": "a step is not the same amount of data",
             "runs_left_out": "failed or stopped runs left out", "spread_borrowed": "a side ran once",
             "picked_best": "each the best of those tried: the more tried, the luckier the best looks",
             "carries_earlier": "one was trained from the other's checkpoints: its score carries that training"}


def _number(value: float) -> str:
    return f"{value:.4g}"


def _short(value, width: int = 64) -> str:
    """A setting's value on one line: a long one by its end (a path's last folders tell it from the others)."""
    said = value if isinstance(value, str) else json.dumps(value, default=repr)
    return said if len(said) <= width else "…" + said[-(width - 1):]


def _verdict_says(verdict, names) -> str:
    """A verdict in a sentence (as the control room says a link's)."""
    from naavik.comparison.outcome import ABOUT, ONE_RUN, UNKNOWN

    if verdict.verdict == UNKNOWN or verdict.difference is None:
        return "no verdict: a side has no finished run"
    at = "" if verdict.step is None else f" at step {verdict.step}, the step both reached"
    apart = _number(abs(verdict.difference)) + ("" if verdict.noise is None else f" ±{_number(verdict.noise)}")
    if verdict.verdict == ABOUT:
        allowed = ", within its noise" if verdict.margin is None else f", within the {_number(verdict.margin)} its noise allows"
        return f"about equal{at}: {apart} apart{allowed}"
    if verdict.verdict == ONE_RUN:
        return f"{names[verdict.better]} better by {apart}{at} (no configuration ran twice: no noise to judge by)"
    allowed = "" if verdict.margin is None else f", past the {_number(verdict.margin)} its noise allows"
    return f"{names[verdict.better]} better by {apart}{at}{allowed}"


def _print_outcome(made, numbers) -> None:
    """How the experiments did (`experiments.Compared`), each configuration named by its experiments' numbers."""
    not_here = sorted(launch for launch, here in made.here.items() if not here)
    if made.scored is None or not made.tags:
        if not_here:
            print(f"note: nothing is scored: the runs of {', '.join(not_here)} are not here (naavik fetch)",
                  file=sys.stderr)
        return
    graph, scored = made.graph, made.scored
    names = [" ".join(str(numbers[experiment]) for experiment in node.experiments) for node in graph.nodes]
    width = max((len(name) for name in names), default=0)
    outcome = scored.outcome
    print(f"\nBy {outcome.tag} ({_READ_BY[outcome.reading].format(n=outcome.last_n)}; "
          f"{'higher' if outcome.higher_is_better else 'lower'} is better):")
    order = [*scored.ranking, *(index for index in range(len(graph.nodes)) if index not in scored.ranking)]
    for index in order:
        if not graph.nodes[index].experiments:
            continue
        score = scored.nodes[index]
        if score.score is not None:
            runs = f"{score.score.n} run{'s' if score.score.n != 1 else ''}"
            said = _number(score.score.mean) + (f" ±{_number(score.score.std)} over {runs}" if score.score.std is not None
                                                else f" ({runs})")
        else:
            said = "no finished run"
        more = [f"{score.failed} failed" for _ in (1,) if score.failed]
        more += [f"{score.so_far.n} not finished, at {_number(score.so_far.mean)}" for _ in (1,) if score.so_far]
        more += [f"{score.unread} not here" for _ in (1,) if score.unread]
        print(f"  {names[index]:<{width}}  {said}" + (f"  [{'; '.join(more)}]" if more else "")
              + ("   best" if index == scored.best and len(scored.ranking) > 1 else ""))
    if scored.best is not None and len(scored.ranking) > 1:
        if scored.rivals:
            print(f"  {names[scored.best]} is the best by its mean, not clearly better than "
                  f"{', '.join(names[rival] for rival in scored.rivals)}.")
        else:
            print(f"  {names[scored.best]} is clearly better than every other.")
    if scored.spread is not None:
        print(f"  Runs of one configuration lie {_number(scored.spread.std)} apart (their seeds; known from "
              f"{scored.spread.freedom} repeat{'s' if scored.spread.freedom != 1 else ''}).")

    def changed(link) -> str:
        return ", ".join([graph.facts[fact].address for fact in link.settings] + (["the session file"] if link.file else []))

    pairs = [(link, verdict) for link, verdict in zip(graph.links, scored.links)
             if graph.nodes[link.a].experiments and graph.nodes[link.b].experiments]
    if pairs:
        print("\nEach with those it differs from least:")
        for link, verdict in pairs:
            cautions = [_CAUTIONS.get(caution, caution) for caution in verdict.cautions]
            print(f"  {names[link.a]} | {names[link.b]}  ({changed(link)}): {_verdict_says(verdict, names)}"
                  + (f"  [{'; '.join(cautions)}]" if cautions else ""))
    effects = [effect for effect in scored.effects if any(item.of for item in effect.values)]
    if effects:
        print("\nWhat each setting does (over the pairs that differ in it alone):")
        for effect in effects:
            print(f"  {'the session file' if effect.fact is None else graph.facts[effect.fact].address}")
            for item in effect.values:
                if not item.of:
                    continue
                if effect.fact is None:
                    start = graph.starts[item.value]
                    value = f"{start.session_file} v{start.version}"
                else:
                    value = _short(item.value)
                gain = "" if item.gain is None else f"; {_number(abs(item.gain))} {'better' if item.gain >= 0 else 'worse'} (median)"
                print(f"    {value}: better in {item.wins} of {item.of} pair{'s' if item.of != 1 else ''}"
                      + (f", {item.clear} past the noise" if item.wins else "") + gain)
    if not_here:
        print(f"note: the runs of {', '.join(not_here)} are not here (naavik fetch): not scored", file=sys.stderr)
    for launch, problems in made.unread.items():
        for problem in problems:
            print(f"note: {launch}: {problem}", file=sys.stderr)


def _text(value) -> str:
    if not value.present:
        return "(absent)"
    shown = json.dumps(value.value) if not isinstance(value.value, str) else value.value
    return f"{shown} (default)" if value.default else shown


def _print(found, groups, made=None) -> None:
    from naavik.comparison import parts_of

    numbers = {experiment: index + 1 for index, experiment in enumerate(found.experiments)}
    print(f"{len(found.experiments)} experiment(s), configs compared by what they mean"
          + (" (defaults filled in, as each launch kept them)" if found.defaults_filled and found.defaults_kept
             else " (defaults of the code as it is now filled in)" if found.defaults_filled else "") + ":")
    for experiment, number in numbers.items():
        launch, name = parts_of(experiment)
        print(f"  {number}  {launch}/{name}")
    absent = [item for item in found.components if not all(item.present)]
    if absent:
        print("\nComponents not in every one:")
        for item in absent:
            having = [str(index + 1) for index, present in enumerate(item.present) if present]
            print(f"  {item.name}: in {' '.join(having)}")
    print("\nDiffer:" if found.varying else "\nNothing differs.")
    for fact in found.varying:
        print(f"  {fact.address}")
        for index, value in enumerate(fact.values):
            where = f"  [{value.origin.describe()}]" if value.present and value.origin is not None else ""
            print(f"    {index + 1}  {_text(value)}{where}")
    if found.within:
        print(f"\nComes with a component not in every one ({len(found.within)}):")
        for fact in found.within:
            print(f"  {fact.address} = {_text(next((value for value in fact.values if value.present), fact.values[0]))}")
    paired = [group for group in groups if len(group) > 1]
    if paired:
        print("\nSame configuration but the seed:")
        for group in paired:
            print("  " + " ".join(str(numbers[experiment]) for experiment in group))
    if found.shared:
        print(f"\nShared ({len(found.shared)}):")
        for fact in found.shared:
            print(f"  {fact.address} = {_text(fact.values[0])}")
    for problem in found.problems:
        print(f"note: {problem}", file=sys.stderr)
    if made is not None:
        _print_outcome(made, numbers)


# -- sides -----------------------------------------------------------------------------------


def sides_asked(asked, baseline: str | None = None):
    """(the sides, the baseline's index) as `--side NAME=TARGET[,TARGET...]` and `--baseline NAME` name them."""
    from naavik.comparison.effective import ComparisonError
    from naavik.comparison.sides import Side

    sides = []
    for entry in asked:
        name, given, targets = entry.partition("=")
        targets = tuple(target.strip() for target in targets.split(",") if target.strip())
        if not given or not name.strip() or not targets:
            raise ComparisonError(f"a side is NAME=TARGET[,TARGET...]; got {entry!r}")
        if name.strip() in {side.name for side in sides}:
            raise ComparisonError(f"two sides are named {name.strip()!r}: name each once")
        sides.append(Side(name.strip(), targets))
    names = [side.name for side in sides]
    if baseline is not None and baseline not in names:
        raise ComparisonError(f"the baseline is one of the sides ({', '.join(names)}), not {baseline!r}")
    return tuple(sides), 0 if baseline is None else names.index(baseline)


def sides_json(found) -> dict:
    """Sides compared (`sides.Sides`) as plain data: what `--json` prints and the bridge answers. Settings are
    named by their place in `facts`, cells by theirs in `cells`, starting points by theirs in `starts`; each
    value carries the graph node that sets it (`sides.node_behind`)."""
    from dataclasses import asdict

    from naavik.comparison.sides import node_behind
    from naavik.comparison.structure import configuration_keys

    graph = found.compared.graph
    keys = configuration_keys(graph)
    outcome = None if found.compared.scored is None else found.compared.scored.outcome

    def value(item) -> dict:
        origin = item.origin if item.present else None
        return {"value": item.value, "present": item.present, "default": item.default,
                "origin": None if origin is None else asdict(origin), "node": node_behind(item)}

    def side(item) -> dict:
        return {"name": item.name,
                "picks": [{"target": pick.target, "kind": pick.kind, "nodes": list(pick.nodes),
                           "experiments": list(pick.experiments)} for pick in item.picks],
                "experiments": list(item.experiments), "elsewhere": list(item.elsewhere),
                "unplaced": list(item.unplaced), "runs": item.runs, "shape": item.shape, "cells": list(item.cells),
                "files": list(item.files), "best": item.best, "low": item.low, "high": item.high,
                "not_here": list(item.not_here)}

    def against(item) -> dict | None:
        if item is None:
            return None
        return {"related": asdict(item.related), "reading": item.reading,
                "verdict": None if item.verdict is None else asdict(item.verdict),
                "matched": None if item.matched is None else asdict(item.matched),
                "within": None if item.within is None else asdict(item.within),
                "reason": item.reason, "apart": list(item.apart), "mixed": list(item.mixed)}

    return {
        "outcome": None if outcome is None else {"tag": outcome.tag, "reading": outcome.reading,
                                                 "higher_is_better": outcome.higher_is_better, "last_n": outcome.last_n},
        "tags": list(found.compared.tags), "baseline": found.baseline, "upto": found.upto,
        "sides": [side(item) for item in found.sides],
        "cells": [{"configuration": keys[cell.node], "experiments": list(cell.experiments),
                   "score": None if score is None else asdict(score)} for cell, score in zip(found.cells, found.scores)],
        "facts": [{"component": fact.component, "path": list(fact.path), "address": fact.address} for fact in found.facts],
        "starts": [{"session_file": start.session_file, "commit": start.commit, "version": start.version,
                    "configuration": keys[start.node]} for start in graph.starts],
        "differences": [{"fact": item.fact, "kind": item.kind,
                         "values": [[value(each) for each in mine] for mine in item.values],
                         "groups": [list(group) for group in item.groups], "lacking": list(item.lacking)}
                        for item in found.differences],
        "components": [{"component": item.component, "facts": list(item.facts),
                        "groups": [list(group) for group in item.groups], "lacking": list(item.lacking)}
                       for item in found.components],
        "against": [against(item) for item in found.against],
        "shared": list(found.shared), "problems": list(found.problems),
    }


def _plural(count: int, word: str) -> str:
    return f"{count} {word}{'' if count == 1 else 's'}"


def _cell_names(found) -> list[str]:
    """Each cell by its side, and by its values of the settings that vary inside that side (a setting by the
    last part of its path, when that tells it from the others)."""
    from naavik.comparison.config import value_key

    graph = found.compared.graph
    names = [""] * len(found.cells)
    for side in found.sides:
        varying = [item.fact for item in found.differences
                   if len({value_key(graph.facts[item.fact].values[found.cells[cell].node]) for cell in side.cells}) > 1]
        last = [graph.facts[fact].path[-1] if graph.facts[fact].path else graph.facts[fact].address for fact in varying]
        label = {fact: short if last.count(short) == 1 else graph.facts[fact].address for fact, short in zip(varying, last)}
        for cell in side.cells:
            node = found.cells[cell].node
            said = ", ".join(f"{label[fact]}={_text(graph.facts[fact].values[node])}" for fact in varying)
            names[cell] = f"{side.name} [{said}]" if said else side.name
    return names


def _related_says(how, side: str, base: str) -> str:
    """How two sides are related (`picks.Related`), in a sentence."""
    from naavik.comparison import picks
    from naavik.graphs import joined_id_parts

    if how.kind == picks.SAME:
        return f"{side} and {base} stand for the same {'runs' if how.common else 'thing'}"
    if how.kind in (picks.UNDER, picks.HOLDS):
        part, whole = (side, base) if how.kind == picks.UNDER else (base, side)
        return f"{part} is part of {whole}: read against the rest of it"
    if how.kind == picks.OVERLAP:
        return f"{side} and {base} share {_plural(len(how.common), 'run')}, counted on neither"
    if how.kind == picks.STAGE:
        stage = how.stages[0]
        later, earlier = (side, base) if stage.forward else (base, side)
        return f"{later} analyses {earlier}" if stage.relation == "analyses" else f"{later} was trained from {earlier}"
    if how.kind == picks.SIDE_BY_SIDE:
        namespace, name = joined_id_parts(how.shared[0])
        return f"{side} and {base} are side by side under {'the launch ' if namespace == 'launch' else ''}{name}"
    return f"nothing in this checkout joins {side} and {base}"


def _print_sides(found) -> None:
    """Sides compared (`sides.Sides`), in words."""
    from naavik.comparison import sides as model
    from naavik.graphs import joined_id_parts

    graph, facts = found.compared.graph, found.facts
    names = _cell_names(found)
    outcome = None if found.compared.scored is None else found.compared.scored.outcome
    base = found.sides[found.baseline]
    width = max(len(side.name) for side in found.sides)
    for index, side in enumerate(found.sides):
        what = ", ".join(pick.target for pick in side.picks)
        ran = (f"{_plural(len(side.experiments), 'experiment')} of {_plural(len(side.cells), 'configuration')}"
               if side.experiments else "nothing run")
        score = ""
        if side.low is not None:
            score = (f"; {outcome.tag} {_number(side.low)}" if side.low == side.high
                     else f"; {outcome.tag} {_number(side.low)} to {_number(side.high)}")
        more = [f"{_plural(len(side.elsewhere), 'run')} it names counted elsewhere" for _ in (1,) if side.elsewhere]
        more += [f"runs of {', '.join(side.not_here)} not here (naavik fetch)" for _ in (1,) if side.not_here]
        more += [f"{_plural(len(side.unplaced), 'experiment')} not placed" for _ in (1,) if side.unplaced]
        print(f"{side.name:<{width}}  {what}: {ran}{score}" + (f"  [{'; '.join(more)}]" if more else "")
              + ("   baseline" if index == found.baseline and len(found.sides) > 1 else ""))
    if outcome is not None:
        print(f"Scored by {outcome.tag} ({_READ_BY[outcome.reading].format(n=outcome.last_n)}; "
              f"{'higher' if outcome.higher_is_better else 'lower'} is better)"
              + ("" if found.upto is None else f", read no further than step {found.upto}") + ".")

    differing = [item for item in found.differences if item.kind != model.THE_SAME]
    placed = any(side.cells or any(start is not None for start in side.files) for side in found.sides)
    print("\nDiffer:" if differing else "\nNo setting differs among them." if placed
          else "\nNo settings to compare: nothing was run from them, and none is a session file.")
    for item in differing:
        print(f"  {facts[item.fact].address}" + ("  (varies inside a side)" if item.kind == model.INSIDE else ""))
        for side, values in zip(found.sides, item.values):
            said = []
            for value in values:
                node = model.node_behind(value)
                said.append(_text(value) + (f" [{value.origin.kind}: {joined_id_parts(node)[1]}]" if node else ""))
            print(f"    {side.name:<{width}}  {'; '.join(said) if said else '(no configuration)'}")
        if len(found.sides) > 2 and len(item.groups) > 1:
            # Among more than two, who has the same is not read off at a glance.
            print("    agree: " + " | ".join(", ".join(found.sides[side].name for side in group)
                                             for group in item.groups))

    def settings(indices) -> str:
        return ", ".join(facts[index].address for index in indices) or "nothing"

    for index, against in enumerate(found.against):
        if against is None:
            continue
        side = found.sides[index]
        print(f"\n{side.name} against {base.name}: {_related_says(against.related, side.name, base.name)}.")
        if against.within is not None:
            pass                               # a part of the other: what is between them is said where it sits
        elif against.apart and not against.mixed:
            print(f"  They differ in {settings(against.apart)}" + (" alone." if len(against.apart) == 1 else "."))
        elif against.mixed:
            print(f"  No one setting sets them apart: {settings(against.mixed)} var{'ies' if len(against.mixed) == 1 else 'y'} "
                  "inside a side" + (f"; {settings(against.apart)} differ{'s' if len(against.apart) == 1 else ''} between them."
                                     if against.apart else "."))
        if against.reason is not None:
            print(f"  {against.reason[0].upper()}{against.reason[1:]}.")
        if against.verdict is not None and against.reason is None:
            cautions = [_CAUTIONS.get(caution, caution) for caution in against.verdict.cautions]
            lead = "The best of each: " if against.reading == model.BEST_OF_EACH else ""
            pair = f"{names[base.best]} | {names[side.best]}: " if against.reading == model.BEST_OF_EACH else ""
            print(f"  {lead}{pair}{_verdict_says(against.verdict, names)}" + (f"  [{'; '.join(cautions)}]" if cautions else ""))
        if against.matched is not None:
            pairs = against.matched
            print(f"  {_plural(len(pairs.pairs), 'pair')} of configurations, each differing in {settings(pairs.facts)}"
                  + (" alone" if len(pairs.facts) == 1 else " (the same configuration on both sides)" if not pairs.facts else "")
                  + f": {side.name} ahead in {pairs.ahead} of {pairs.of}, past the noise in {pairs.clear}; {base.name} "
                  f"ahead past the noise in {pairs.behind}"
                  + ("" if pairs.gain is None else f"; {_number(abs(pairs.gain))} {'better' if pairs.gain >= 0 else 'worse'} (median)")
                  + ".")
            for (a, b), verdict in zip(pairs.pairs, pairs.verdicts):
                print(f"    {names[a]} | {names[b]}: {_verdict_says(verdict, names)}")
            left = [names[cell] for cells in pairs.unmatched for cell in cells]
            if left:
                print(f"    with no pair: {', '.join(left)}")
        if against.within is not None:
            sits = against.within
            place = "" if sits.place is None else f" is {sits.place} of {sits.of + 1} by its mean:"
            print(f"  {names[sits.part]}{place} ahead of {sits.ahead} of {_plural(sits.of, 'other')} "
                  f"({sits.clear} of them past the noise); {sits.behind} of them ahead of it past the noise.")
            if sits.changed is not None:
                print(f"    from the session file as written it changed {settings(sits.changed)}.")
            for near in sits.nearest:
                print(f"    {names[near.cell]} ({settings(near.facts)}): {_verdict_says(near.verdict, names)}")
    if found.shared:
        print(f"\n{_plural(len(found.shared), 'run')} named by sides that overlap count on neither.")
    for problem in found.problems:
        print(f"note: {problem}", file=sys.stderr)


def _print_plans(found, root) -> None:
    """Where the sides' mission files differ as plans (`plans.plans_of`), in words: nothing when fewer than two
    sides have one, or they say the same."""
    from naavik.comparison.plans import ABSENT, plans_of

    plans = plans_of(found, root=root)
    having = [index for index, source in enumerate(plans.read_from) if source is not None]
    differing = [line for line in plans.lines if line.differs]
    if len(having) < 2 or not differing:
        return
    width = max(len(found.sides[index].name) for index in having)
    print(f"\nTheir plans (mission files) differ in {_plural(len(differing), 'line')} of {len(plans.lines)}:")
    for line in differing:
        print(f"  {'.'.join(line.path)}")
        for index in having:
            value = line.values[index]
            print(f"    {found.sides[index].name:<{width}}  {'(not said)' if value is ABSENT else _short(value)}")
        if len(having) > 2:
            print("    agree: " + " | ".join(", ".join(found.sides[side].name for side in group)
                                             for group in line.groups))


def _sides(args) -> int:
    """`naavik compare --side ...`."""
    from naavik.comparison.effective import ComparisonError
    from naavik.comparison.sides import compare_sides
    from naavik.launcher.actions.experiments import fetch_destination
    from naavik.launcher.ports.repository import GitRepository

    if args.targets:
        raise ComparisonError("name sides (--side NAME=TARGET,...) or targets, not both")
    sides, baseline = sides_asked(args.side, args.baseline)
    root = Path(GitRepository(args.repository).root)
    found = compare_sides(sides, root=root, fetched=str(args.fetched or fetch_destination(root)),
                          outcome=outcome_asked(args.metric), baseline=baseline, upto=args.step)
    if args.metric is not None and found.compared.scored is not None and (
            found.compared.scored.outcome.tag not in found.compared.tags):
        written = f"they write {', '.join(found.compared.tags)}" if found.compared.tags else "none of their runs is here"
        raise ComparisonError(f"no run read here writes {found.compared.scored.outcome.tag!r} ({written})")
    if args.json:
        print(json.dumps(sides_json(found), indent=2, default=repr))
    else:
        _print_sides(found)
        _print_plans(found, root)
    return 0


def main(argv: list[str] | None = None, prog: str = "naavik compare") -> int:
    from naavik.launcher.errors import HpcError
    from naavik.launcher.ports.repository import GitRepository
    from naavik.reporting.sessions import ReportError

    parser = _parser(prog)
    args = parser.parse_args(argv)
    if not args.targets and not args.side:
        parser.error("name what to compare: TARGET..., or --side NAME=TARGET[,TARGET...]")
    try:
        if args.side:
            return _sides(args)
        root = None
        if any(target.startswith(("tag:", "file:")) for target in args.targets):
            root = Path(GitRepository(args.repository).root)
        found, groups = compared(args.targets, root=root)
        made = scored_by(found.experiments, fetched=args.fetched, metric=args.metric)
    except (HpcError, ReportError) as error:
        print(f"error: {error}", file=sys.stderr)
        return EXIT_ERROR
    if args.json:
        answer = as_json(found, groups)
        outcome = outcome_json(made)
        if outcome is not None:                # only when their runs are here: a config comparison is the same without
            answer["outcome"] = outcome
        print(json.dumps(answer, indent=2, default=repr))
    else:
        _print(found, groups, made)
    return 0


if __name__ == "__main__":
    sys.exit(main())
