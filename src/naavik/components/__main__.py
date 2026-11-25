"""`naavik components list|schema`: the component catalog on the command line.

`list` prints every component registered for a session type (name, kind,
summary); `schema NAME` prints one component's catalog entry, its config's
JSON Schema included, as JSON. `--components-package PKG` imports a
project's package first, as a session naming it would.
"""

from __future__ import annotations

import argparse
import json
import sys

from naavik.components.catalog import SESSION_TYPES, component_catalog, component_entry
from naavik.session.config import TRAINING_SESSION_TYPE


def _parser(prog: str) -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(prog=prog, description="The registered components "
                                     "of a session type and the configuration each accepts.")
    commands = parser.add_subparsers(dest="command", required=True)
    for name, help_text in (("list", "list the registered components"),
                            ("schema", "print one component's catalog entry as JSON")):
        command = commands.add_parser(name, help=help_text)
        if name == "schema":
            command.add_argument("name", help="the component's registered name")
        command.add_argument("--session-type", choices=SESSION_TYPES,
                             default=TRAINING_SESSION_TYPE)
        command.add_argument("--components-package", metavar="PKG",
                             help="import this package's components first")
        if name == "list":
            command.add_argument("--json", action="store_true",
                                 help="every entry as JSON instead of a table")
    return parser


def main(argv: list[str] | None = None, prog: str = "naavik components") -> int:
    args = _parser(prog).parse_args(argv)
    if args.components_package:
        from naavik.util import import_all_modules

        try:
            import_all_modules(args.components_package)
        except ImportError as error:
            print(f"error: cannot import --components-package {args.components_package}: "
                  f"{error}", file=sys.stderr)
            return 2
    if args.command == "schema":
        try:
            entry = component_entry(args.name, args.session_type)
        except KeyError as error:
            print(f"error: {error.args[0]}", file=sys.stderr)
            return 2
        print(json.dumps(entry.as_json(), indent=2))
        return 0
    entries = component_catalog(args.session_type)
    if args.json:
        print(json.dumps([entry.as_json() for entry in entries], indent=2))
        return 0
    width = max(len(entry.name) for entry in entries)
    kinds = max(len(entry.kind) for entry in entries)
    for entry in entries:
        note = " (deprecated)" if entry.deprecated else ""
        print(f"{entry.name:<{width}}  {entry.kind:<{kinds}}  {entry.summary or ''}{note}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
