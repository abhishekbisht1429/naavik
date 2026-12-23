"""`naavik compare`: experiments' configs compared by what they mean
(`naavik.comparison`).

    naavik compare TARGET... [--metric TAG[:min|:max]] [--fetched DIR] [--repository PATH] [--json]

A TARGET is an experiment (`experiment:<launch id>/<group>/<recipe>/<number>`),
a launch (`launch:<id>` or the id: its experiments) or a tag (`tag:<name>`:
the experiments it selects in the checkout at `--repository`, default the
current folder). What differs is printed first, each value with where it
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
    parser.add_argument("targets", nargs="+", metavar="TARGET",
                        help="experiment:<launch id>/<name>, launch:<id> (its experiments), or tag:<name>")
    parser.add_argument("--metric", metavar="TAG[:min|:max]",
                        help="what to score them by, and which way is better (default: a held-out metric their runs "
                             "write, the way its name suggests)")
    parser.add_argument("--fetched", type=Path, metavar="DIR",
                        help="where fetched copies of their launches are (default: where `naavik fetch` run here "
                             "puts them)")
    parser.add_argument("--repository", type=Path, default=Path("."),
                        help="the checkout whose tags `tag:` names (default: the current folder)")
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
    from naavik.comparison.outcome import Outcome, higher_is_better
    from naavik.launcher.actions.experiments import fetch_destination
    from naavik.reporting.summary import Metric

    outcome = None
    if metric is not None:
        asked = Metric.parse(metric)
        outcome = Outcome(asked.tag, higher_is_better=higher_is_better(asked.tag) if asked.direction is None
                          else asked.direction == "max")
    made = compare_experiments(experiments, launches_of(experiments, receipts_dir=receipts_dir),
                               fetched=str(fetched or fetch_destination(Path("."))), outcome=outcome,
                               defaults=defaults)
    if outcome is not None and outcome.tag not in made.tags:
        written = f"they write {', '.join(made.tags)}" if made.tags else "none of their runs is here"
        raise ComparisonError(f"no run read here writes {outcome.tag!r} ({written})")
    return made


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
             "runs_left_out": "failed or stopped runs left out", "spread_borrowed": "a side ran once"}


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


def main(argv: list[str] | None = None, prog: str = "naavik compare") -> int:
    from naavik.launcher.errors import HpcError
    from naavik.launcher.ports.repository import GitRepository
    from naavik.reporting.sessions import ReportError

    args = _parser(prog).parse_args(argv)
    try:
        root = None
        if any(target.startswith("tag:") for target in args.targets):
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
