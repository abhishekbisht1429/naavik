"""`naavik tags`: a checkout's tags (`naavik.tags`), put on its config
files, the launches made from it here and their experiments.

    naavik tags list [--json]
    naavik tags show NAME [--json]
    naavik tags create NAME [--colour COLOUR] [--description TEXT]
    naavik tags add NAME TARGET...
    naavik tags remove NAME TARGET...
    naavik tags members NAME [--of file|launch|experiment] [--direct] [--json]
    naavik tags rename NAME NEW_NAME
    naavik tags recolour NAME COLOUR
    naavik tags describe NAME TEXT
    naavik tags delete NAME
    naavik tags undo
    naavik tags redo
    naavik tags import-annotations

A TARGET is one of the checkout's graph's ids (`file:<path>`,
`launch:<id>`, `experiment:<launch id>/<name>`) or a path to one of its
config files (from the current folder). `add` makes the tag when there is
none. `--repository` (default: the current folder) is the checkout.
"""

from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path

EXIT_ERROR = 2
#: Who the command line's changes are recorded as.
ORIGIN = "command line"
#: The tag colours, as the help says them (kept in step with `naavik.tags.TAG_COLOUR_NAMES` by a test).
_COLOURS_HELP = "lime, violet, orange or sky (or #rrggbb of one of them)"


def _parser(prog: str) -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(prog=prog, description="A checkout's tags, on its config files, launches and "
                                                            "experiments.", allow_abbrev=False)
    commands = parser.add_subparsers(dest="command", required=True, metavar="COMMAND")

    def command(name: str, help_text: str, *, listing: bool = False) -> argparse.ArgumentParser:
        made = commands.add_parser(name, help=help_text, description=help_text, allow_abbrev=False)
        made.add_argument("--repository", type=Path, default=Path("."),
                          help="the checkout whose tags these are (default: the current folder)")
        if listing:
            made.add_argument("--json", action="store_true", help="print JSON")
        return made

    command("list", "each tag: its colour, how many it is on, its description", listing=True)
    command("show", "a tag and what it is on", listing=True).add_argument("name")
    create = command("create", "make a tag")
    create.add_argument("name")
    create.add_argument("--colour", help=f"{_COLOURS_HELP} (default: the next of them)")
    create.add_argument("--description", default="", help="what the tag is for")
    for name, what in (("add", "put a tag on files, launches or experiments (making the tag when there is none)"),
                       ("remove", "take a tag off files, launches or experiments")):
        changing = command(name, what)
        changing.add_argument("name")
        changing.add_argument("targets", nargs="+", metavar="TARGET",
                              help="file:<path>, launch:<id>, experiment:<launch id>/<name>, or a config file's path")
    members = command("members", "what a tag selects: what it is on, and what hangs under those", listing=True)
    members.add_argument("name")
    members.add_argument("--of", choices=("file", "launch", "experiment"), help="only files, launches or experiments")
    members.add_argument("--direct", action="store_true", help="only what the tag is on itself")
    rename = command("rename", "rename a tag")
    rename.add_argument("name")
    rename.add_argument("new_name")
    recolour = command("recolour", "give a tag another colour")
    recolour.add_argument("name")
    recolour.add_argument("colour", help=_COLOURS_HELP)
    describe = command("describe", "say what a tag is for")
    describe.add_argument("name")
    describe.add_argument("text")
    command("delete", "delete a tag (undo brings it back)").add_argument("name")
    command("undo", "take back the latest change to the tags")
    command("redo", "make again the change undo took back")
    command("import-annotations", "copy the tags of `naavik annotate` on this checkout's launches and experiments in")
    return parser


def _repository(args) -> Path:
    from naavik.launcher.ports.repository import GitRepository

    return Path(GitRepository(args.repository).root)


def _target(root: Path, given: str) -> str:
    """A TARGET as a graph id: one given as such, or a path to a file of the checkout."""
    from naavik.tags import NAMESPACES

    if given.partition(":")[0] in NAMESPACES and ":" in given:
        return given
    resolved = Path(given).resolve()
    try:
        if resolved.is_file():
            return "file:" + resolved.relative_to(root.resolve()).as_posix()
    except ValueError:
        pass
    raise _Refused(f"{given} is neither a graph id (file:<path>, launch:<id>, experiment:<launch id>/<name>) "
                   f"nor a file of the checkout {root}")


def _as_json(tag) -> dict:
    return {"name": tag.name, "colour": tag.colour, "description": tag.description, "members": list(tag.members),
            "gone": list(tag.gone)}


def _list(args) -> int:
    from naavik.tags import here

    found = here(_repository(args))
    if args.json:
        print(json.dumps([_as_json(tag) for tag in found], indent=2))
        return 0
    if not found:
        print("no tags (make one with `naavik tags add NAME TARGET...`)")
        return 0
    width = max(len(tag.name) for tag in found)
    print(f"{'TAG':<{width}}  COLOUR   ON  DESCRIPTION")
    for tag in found:
        on = f"{len(tag.members)}" + (f" (+{len(tag.gone)} not here)" if tag.gone else "")
        print(f"{tag.name:<{width}}  {tag.colour}  {on:>3}  {tag.description}")
    return 0


def _named(args):
    from naavik.tags import NoSuchTag, here

    for tag in here(_repository(args)):
        if tag.name == args.name:
            return tag
    raise NoSuchTag(f"no tag is named {args.name!r}")


def _show(args) -> int:
    tag = _named(args)
    if args.json:
        print(json.dumps(_as_json(tag), indent=2))
        return 0
    print(f"{tag.name}  {tag.colour}")
    if tag.description:
        print(tag.description)
    for node in tag.members:
        print(f"  {node}")
    for node in tag.gone:
        print(f"  {node}  (not here now)")
    if not tag.members and not tag.gone:
        print("  (on nothing)")
    return 0


def _create(args) -> int:
    from naavik.tags import create

    tag = create(_repository(args), args.name, colour=args.colour, description=args.description, origin=ORIGIN)
    print(f"made the tag {tag.name} ({tag.colour})")
    return 0


def _add(args) -> int:
    from naavik.tags import add

    root = _repository(args)
    tag = add(root, args.name, [_target(root, target) for target in args.targets], origin=ORIGIN)
    print(f"{tag.name} is on {len(tag.members)}")
    return 0


def _remove(args) -> int:
    from naavik.tags import remove

    root = _repository(args)
    tag = remove(root, args.name, [_target(root, target) for target in args.targets], origin=ORIGIN)
    print(f"{tag.name} is on {len(tag.members)}")
    return 0


def _members(args) -> int:
    from naavik.tags import members

    found = members(_repository(args), args.name, of=args.of, within=not args.direct)
    if args.json:
        print(json.dumps([{"node": item.node, "direct": item.direct} for item in found], indent=2))
        return 0
    for item in found:
        print(item.node if item.direct else f"{item.node}  (under one tagged)")
    return 0


def _edit(args, **change) -> int:
    from naavik.tags import edit

    tag = edit(_repository(args), args.name, origin=ORIGIN, **change)
    print(f"{tag.name}  {tag.colour}  {tag.description}".rstrip())
    return 0


def _delete(args) -> int:
    from naavik.tags import delete

    delete(_repository(args), args.name, origin=ORIGIN)
    print(f"deleted the tag {args.name} (`naavik tags undo` brings it back)")
    return 0


def _stepped(args, back: bool) -> int:
    from naavik.tags import redo, undo

    state = (undo if back else redo)(_repository(args))
    print(f"{'undone' if back else 'redone'}; next undo: {state.undo or 'nothing'}; next redo: {state.redo or 'nothing'}")
    return 0


def _import(args) -> int:
    from naavik.tags import import_annotation_tags

    done = import_annotation_tags(_repository(args), origin=ORIGIN)
    print(f"added {done.added} from the annotations' tags"
          + (f"; left out {done.runs} on runs (not in the graph)" if done.runs else "")
          + (f"; left out {done.not_here} on launches not of this checkout" if done.not_here else ""))
    return 0


class _Refused(Exception):
    pass


def main(argv: list[str] | None = None, prog: str = "naavik tags") -> int:
    from naavik.launcher.errors import HpcError

    args = _parser(prog).parse_args(argv)
    commands = {
        "list": _list, "show": _show, "create": _create, "add": _add, "remove": _remove, "members": _members,
        "rename": lambda given: _edit(given, rename_to=given.new_name),
        "recolour": lambda given: _edit(given, colour=given.colour),
        "describe": lambda given: _edit(given, description=given.text),
        "delete": _delete, "undo": lambda given: _stepped(given, True), "redo": lambda given: _stepped(given, False),
        "import-annotations": _import,
    }
    try:
        return commands[args.command](args)
    except _Refused as refused:
        message = str(refused)
    except HpcError as error:
        message = str(error)
    print(f"error: {message}", file=sys.stderr)
    return EXIT_ERROR


if __name__ == "__main__":
    sys.exit(main())
