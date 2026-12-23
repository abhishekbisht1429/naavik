"""`naavik compare`: experiments' configs compared by what they mean
(`naavik.comparison`).

    naavik compare TARGET... [--repository PATH] [--json]

A TARGET is an experiment (`experiment:<launch id>/<group>/<recipe>/<number>`),
a launch (`launch:<id>` or the id: its experiments) or a tag (`tag:<name>`:
the experiments it selects in the checkout at `--repository`, default the
current folder). What differs is printed first, each value with where it
comes from (a component not every one has: its entry, once); then what comes
with such a component (its settings, equal where it is); then the experiments
of the same configuration but the seed; then what they all share.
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


def _text(value) -> str:
    if not value.present:
        return "(absent)"
    shown = json.dumps(value.value) if not isinstance(value.value, str) else value.value
    return f"{shown} (default)" if value.default else shown


def _print(found, groups) -> None:
    from naavik.comparison import parts_of

    numbers = {experiment: index + 1 for index, experiment in enumerate(found.experiments)}
    print(f"{len(found.experiments)} experiment(s), configs compared by what they mean"
          + (" (defaults of the code as it is now filled in)" if found.defaults_filled else "") + ":")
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


def main(argv: list[str] | None = None, prog: str = "naavik compare") -> int:
    from naavik.launcher.errors import HpcError
    from naavik.launcher.ports.repository import GitRepository

    args = _parser(prog).parse_args(argv)
    try:
        root = None
        if any(target.startswith("tag:") for target in args.targets):
            root = Path(GitRepository(args.repository).root)
        found, groups = compared(args.targets, root=root)
    except HpcError as error:
        print(f"error: {error}", file=sys.stderr)
        return EXIT_ERROR
    if args.json:
        print(json.dumps(as_json(found, groups), indent=2, default=repr))
    else:
        _print(found, groups)
    return 0


if __name__ == "__main__":
    sys.exit(main())
