"""`naavik delete` and `naavik deletions`: deleting files and launches,
kept in the version history, and bringing them back
(`naavik.launcher.actions.deletion`).

    naavik delete TARGET... [--campaign NAME]... [--yes]
    naavik deletions list [--json]
    naavik deletions show ID
    naavik deletions restore ID [--yes]

A TARGET naming a file of the repository (from the current folder) is
that file (a session, mission or shared component; the launches made from
it go with it); any other is a launch's ID. The plan is printed first: what
goes, what blocks it, the results kept (never touched). Without `--yes` it
is asked before anything is changed. `--repository` (default: the current
folder) is the repository. Nothing is ever committed.
"""

from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path

EXIT_ERROR = 2


class _Refused(Exception):
    def __init__(self, *messages: str):
        super().__init__(*messages)
        self.messages = messages


def _parser(prog: str) -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(prog=prog, allow_abbrev=False,
                                     description="Delete files and launches, kept in the version history, and "
                                                 "bring them back.")
    commands = parser.add_subparsers(dest="command", required=True)

    def repository(command):
        command.add_argument("--repository", type=Path, default=Path("."),
                             help="the repository (default: the current folder)")

    def confirm(command):
        command.add_argument("--yes", action="store_true", help="do it without asking")

    delete = commands.add_parser("delete", allow_abbrev=False,
                                 help="delete files (with the launches made from them), launches or campaigns")
    delete.add_argument("targets", nargs="*", metavar="TARGET", help="a file of the repository, or a launch's ID")
    delete.add_argument("--campaign", action="append", default=[], metavar="NAME",
                        help="a whole campaign (again for more)")
    confirm(delete)
    repository(delete)

    listed = commands.add_parser("deletions", allow_abbrev=False, help="the deletions, and restoring one")
    deletions = listed.add_subparsers(dest="deletions_command", required=True)
    listing = deletions.add_parser("list", allow_abbrev=False, help="every deletion, newest first")
    listing.add_argument("--json", action="store_true", help="as JSON")
    repository(listing)
    show = deletions.add_parser("show", allow_abbrev=False, help="what one deletion removed")
    show.add_argument("deletion", metavar="ID")
    repository(show)
    restore = deletions.add_parser("restore", allow_abbrev=False, help="bring back what one deletion removed")
    restore.add_argument("deletion", metavar="ID")
    confirm(restore)
    repository(restore)
    return parser


def _repository(args) -> Path:
    from naavik.launcher.ports.repository import GitRepository

    return Path(GitRepository(args.repository).root)


def _history():
    from naavik.config_files.versions import History

    return History(origin="command line")


def _asked(question: str, args) -> bool:
    if args.yes:
        return True
    if not sys.stdin.isatty():
        raise _Refused("not asked on a terminal: add --yes to do it")
    return input(f"{question} [y/N] ").strip().lower() in ("y", "yes")


def _delete(args) -> int:
    from naavik.launcher.actions.deletion import DeletionTargets, delete, plan_deletion

    root = _repository(args)
    files, launches = [], []
    for target in args.targets:
        path = Path(target).resolve()
        if path.is_file() and path.is_relative_to(root):
            files.append(path.relative_to(root).as_posix())
        else:
            launches.append(target)
    targets = DeletionTargets(tuple(files), tuple(launches), tuple(args.campaign))
    plan = plan_deletion(root, targets)
    for path in plan.files:
        print(f"file    {path}")
    for launch in plan.launches:
        print(f"launch  {launch}")
    for kept in plan.kept:
        print(f"kept    the results of {kept.launch} on {kept.host or 'its host'}")
    for warning in plan.warnings:
        print(f"note    {warning}")
    if not plan.deletable:
        reasons = [problem.message for problem in plan.problems]
        reasons += [f"{item.name} is still running" if item.reason == "running" else
                    f"{item.name} {item.reason} {item.of}: delete them together, or change it first"
                    for item in plan.blocked_by]
        raise _Refused(*(reasons or ["nothing to delete"]))
    if not _asked("Delete them?", args):
        print("nothing was deleted")
        return 0
    deletion = delete(root, targets)
    print(f"deleted as {deletion.id}: `naavik deletions restore {deletion.id}` brings it back")
    return 0


def _as_json(deletion) -> dict:
    return {"id": deletion.id, "time": deletion.time.isoformat(), "summary": deletion.summary, "gone": deletion.gone,
            "restored": None if deletion.restored is None else deletion.restored.isoformat(),
            "files": [{"path": item.path, "back": item.back} for item in deletion.files],
            "launches": [{"launch": item.launch, "back": item.back} for item in deletion.launches]}


def _list(args) -> int:
    from naavik.launcher.actions.deletion import deletions

    found = deletions(_repository(args))
    if args.json:
        print(json.dumps([_as_json(item) for item in found], indent=2))
        return 0
    if not found:
        print("no deletions")
    for item in found:
        state = "gone" if item.gone else "back"
        print(f"{item.id}  {item.time.astimezone():%Y-%m-%d %H:%M}  {state:4}  {item.summary}")
    return 0


def _show(args) -> int:
    from naavik.launcher.actions.deletion import deletion_named

    item = deletion_named(_repository(args), args.deletion)
    print(f"{item.id}  {item.time.astimezone():%Y-%m-%d %H:%M}  {item.summary}")
    for file in item.files:
        print(f"file    {file.path}{'  (back)' if file.back else ''}")
    for launch in item.launches:
        print(f"launch  {launch.launch}{'  (back)' if launch.back else ''}")
    return 0


def _restore(args) -> int:
    from naavik.launcher.actions.deletion import plan_restore, restore

    root = _repository(args)
    plan = plan_restore(root, args.deletion)
    for path in plan.files:
        print(f"file    {path}")
    for launch in plan.launches:
        print(f"launch  {launch}")
    if not plan.restorable:
        raise _Refused(*([problem.message for problem in plan.problems] or ["nothing to restore"]))
    if not _asked("Restore them?", args):
        print("nothing was restored")
        return 0
    restore(root, args.deletion)
    print(f"restored {args.deletion}")
    return 0


def main(argv: list[str] | None = None, prog: str = "naavik") -> int:
    from naavik.launcher.errors import HpcError, PlanError

    args = _parser(prog).parse_args(argv)
    command = _delete if args.command == "delete" else {"list": _list, "show": _show,
                                                         "restore": _restore}[args.deletions_command]
    try:
        return command(args)
    except _Refused as refused:
        messages = refused.messages
    except PlanError as error:
        messages = tuple(error.problems)
    except HpcError as error:
        messages = (str(error),)
    for message in messages:
        print(f"error: {message}", file=sys.stderr)
    return EXIT_ERROR
