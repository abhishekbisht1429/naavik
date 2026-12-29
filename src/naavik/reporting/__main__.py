"""`python -m naavik.reporting summarize ROOT [ROOT ...]`."""

from __future__ import annotations

import argparse
import os
import sys

from naavik.reporting.render import TABLES, render_csv, render_json, render_markdown
from naavik.reporting.sessions import ReportError, discover_sessions
from naavik.reporting.sources import mission_sources, session_roots
from naavik.reporting.summary import (
    DEFAULT_IGNORED_KEYS,
    DEFAULT_SEED_KEYS,
    summarize_sessions,
    usual_keys,
)

#: Exit status when the report was written but has problems and --strict
#: was given.
EXIT_PROBLEMS = 1
#: Exit status when no report could be made.
EXIT_ERROR = 2


def _parser(prog: str = "python -m naavik.reporting") -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(prog=prog, allow_abbrev=False)
    commands = parser.add_subparsers(dest="command", required=True)
    summarize = commands.add_parser(
        "summarize", allow_abbrev=False,
        help="compare sessions: their differing hyperparameters and TensorBoard scalars",
        description=(
            "Find every session (session_* directory) under the given directories -- "
            "local sessions_dirs, mission directories, or `naavik fetch` results -- "
            "and write one report comparing them: a row per session with the "
            "hyperparameters that differ and each metric, and sessions that differ "
            "only in their seed grouped into mean ± std."
        ),
    )
    summarize.add_argument("roots", nargs="*", metavar="ROOT",
                           help="a directory to look for sessions in")
    summarize.add_argument("--runs", action="append", default=[], metavar="RUN",
                           help="also the session directories of this recorded run (a run id "
                                "or a unique beginning of one, see `naavik runs`; repeatable)")
    summarize.add_argument("--mission", dest="batch", action="append", default=[],
                           metavar="LAUNCH",
                           help="also this launch (its ID or its receipt): read on this machine "
                                "when it ran here, else from its fetched copy; never "
                                "downloaded (repeatable)")
    summarize.add_argument("--fetched", metavar="DIR", default=None,
                           help="where `naavik fetch` put missions from other hosts (default: the "
                                "project's fetched directory, where `naavik fetch` run here puts them)")
    summarize.add_argument("--metric", action="append", default=[], metavar="TAG[:min|:max]",
                           help="a scalar tag to report; with :min or :max its best value too "
                                "(repeatable; default: every tag, last value only)")
    summarize.add_argument("--tags", action="append", default=[], metavar="GLOB",
                           help="also report every tag matching GLOB, last value only (repeatable)")
    summarize.add_argument("--last-n", type=int, metavar="N",
                           help="also report the mean of each tag's last N points")
    summarize.add_argument("--sort", metavar="TAG",
                           help="order sessions and groups by the best value of this --metric")
    summarize.add_argument("--include", action="append", default=[], metavar="GLOB",
                           help="only sessions whose id matches GLOB (repeatable)")
    summarize.add_argument("--exclude", action="append", default=[], metavar="GLOB",
                           help="leave out sessions whose id matches GLOB (repeatable)")
    summarize.add_argument("--no-seed-groups", action="store_true",
                           help="do not group sessions that differ only in their seed")
    summarize.add_argument("--seed-key", action="append", metavar="KEY",
                           help="a seed: a config path, or component:path inside that "
                                "component's entry (repeatable; default: "
                                + ", ".join(DEFAULT_SEED_KEYS) + ")")
    summarize.add_argument("--ignore-key", action="append", default=[], metavar="PATH",
                           help="a config path (and everything under it) not to compare (repeatable; "
                                "added to the defaults: " + ", ".join(DEFAULT_IGNORED_KEYS) + ")")
    summarize.add_argument("--no-default-ignores", action="store_true",
                           help="compare the default ignored keys too")
    summarize.add_argument("--format", choices=("markdown", "csv", "json"), default="markdown")
    summarize.add_argument("--table", choices=TABLES,
                           help="with --format csv: which table (default: groups, or sessions "
                                "with --no-seed-groups)")
    summarize.add_argument("--output", "-o", metavar="PATH",
                           help="write the report here (default: standard output)")
    summarize.add_argument("--strict", action="store_true",
                           help="exit with status 1 when the report lists problems")
    return parser


def _summarize(args) -> int:
    if args.table is not None and args.format != "csv":
        raise ReportError("--table only applies with --format csv")
    if args.seed_key is not None and args.no_seed_groups:
        raise ReportError("--seed-key has no effect with --no-seed-groups")
    if args.table == "groups" and args.no_seed_groups:
        raise ReportError("there is no groups table with --no-seed-groups")
    sources = mission_sources(args.batch, fetched=args.fetched) if args.batch else []
    roots = list(args.roots) + session_roots(runs=args.runs) + [source.path for source in sources]
    if not roots:
        raise ReportError("give a ROOT directory or --runs RUN (or --mission MISSION)")
    discovery = discover_sessions(*roots, include=args.include, exclude=args.exclude)
    if args.output is not None:
        output = os.path.abspath(args.output)
        for session in discovery.sessions:
            if os.path.commonpath([output, session.session_dir]) == session.session_dir:
                raise ReportError(
                    f"--output {args.output} is inside session {session.session_id}; write the "
                    "report outside the session directories"
                )
    ignored = [] if args.no_default_ignores else list(DEFAULT_IGNORED_KEYS)
    same = {}
    if sources and not args.no_seed_groups and usual_keys(args.seed_key, ignored + args.ignore_key):
        # A mission's runs are grouped as its overview groups them: by what each ran, as its receipt records it.
        from naavik.comparison.configurations import run_configurations

        same = run_configurations(sources, discovery.sessions)
    summary = summarize_sessions(
        discovery,
        args.metric,
        tags=args.tags,
        last_n=args.last_n,
        group_by_seed=not args.no_seed_groups,
        seed_keys=args.seed_key or DEFAULT_SEED_KEYS,
        ignored_keys=ignored + args.ignore_key,
        sort=args.sort,
        configurations=same,
    )
    if args.format == "markdown":
        text = render_markdown(summary)
    elif args.format == "json":
        text = render_json(summary)
    else:
        table = args.table or ("sessions" if args.no_seed_groups else "groups")
        text = render_csv(summary, table=table)
    if args.output is None:
        sys.stdout.write(text)
    else:
        directory = os.path.dirname(os.path.abspath(args.output))
        os.makedirs(directory, exist_ok=True)
        with open(args.output, "w", encoding="utf-8") as handle:
            handle.write(text)
        print(f"wrote {args.output}: {len(summary.sessions)} session(s), "
              f"{len(summary.problems)} problem(s)", file=sys.stderr)
    if summary.problems and args.strict:
        print(f"{len(summary.problems)} problem(s):", file=sys.stderr)
        for problem in summary.problems:
            print(f"- {problem}", file=sys.stderr)
        return EXIT_PROBLEMS
    return 0


def main(argv: list[str] | None = None, prog: str | None = None) -> int:
    """`prog`: the name shown in usage lines (`naavik` passes its own)."""
    args = (_parser(prog) if prog else _parser()).parse_args(argv)
    try:
        return _summarize(args)
    except ReportError as error:
        print(f"error: {error}", file=sys.stderr)
        return EXIT_ERROR


if __name__ == "__main__":
    sys.exit(main())
