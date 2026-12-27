"""`naavik campaigns`: a repository's campaigns, and the files made and
moved into them (`naavik.config_files.campaigns`, `.new_files`, `.moves`).

    naavik campaigns list
    naavik campaigns show NAME
    naavik campaigns new NAME [--description TEXT]
    naavik campaigns move PATH... --to NAME [--dry-run]
    naavik campaigns new-session NAME [--campaign C] --components-package P
        [--iterations N | --epochs N] --seed S --sessions-dir D [--type T] [--device D]
    naavik campaigns new-mission NAME [--campaign C] --session PATH...

`--repository` (default: the current folder) is the repository whose
campaigns these are; `--campaign` defaults to the default campaign
(`scratch`, made when first used). Nothing is ever committed.
"""

from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path

from naavik.cli.arguments import count

EXIT_ERROR = 2


def _parser(prog: str) -> argparse.ArgumentParser:
    from naavik.config_files.campaigns import DEFAULT_CAMPAIGN

    parser = argparse.ArgumentParser(prog=prog, allow_abbrev=False,
                                     description="A repository's campaigns: the missions of one purpose, with "
                                                 "the session files and shared components they are made from.")
    commands = parser.add_subparsers(dest="command", required=True)

    def repository(command):
        command.add_argument("--repository", type=Path, default=Path("."),
                             help="the repository (default: the current folder)")

    def campaign(command):
        command.add_argument("--campaign", default=DEFAULT_CAMPAIGN,
                             help=f"its campaign (default: {DEFAULT_CAMPAIGN}, made when first used)")

    listing = commands.add_parser("list", allow_abbrev=False,
                                  help="every campaign, with its sessions, missions and launches")
    listing.add_argument("--json", action="store_true", help="print JSON instead of a table")
    repository(listing)

    show = commands.add_parser("show", allow_abbrev=False, help="one campaign's files and launches")
    show.add_argument("name")
    show.add_argument("--json", action="store_true", help="print JSON")
    repository(show)

    new = commands.add_parser("new", allow_abbrev=False, help="make a campaign")
    new.add_argument("name", help="one folder name: letters, digits, '_', '.', '-'")
    new.add_argument("--description", default="", help="what the campaign is for")
    repository(new)

    move = commands.add_parser("move", allow_abbrev=False,
                               help="move files that are in no campaign into one, their references rewritten")
    move.add_argument("paths", nargs="+", metavar="PATH", help="a session, mission or fragment file")
    move.add_argument("--to", required=True, metavar="NAME", help="the campaign")
    move.add_argument("--dry-run", action="store_true", help="print what would be moved; write nothing")
    repository(move)

    rename = commands.add_parser("rename", allow_abbrev=False,
                                 help="rename a session, mission or shared component file in its folder, every file "
                                      "naming it rewritten; its launches follow it")
    rename.add_argument("path", metavar="PATH", help="the file")
    rename.add_argument("name", metavar="NAME", help="its new name (in the same folder; `.yaml` kept unless given)")
    rename.add_argument("--dry-run", action="store_true", help="print what would be renamed; write nothing")
    repository(rename)

    session = commands.add_parser("new-session", allow_abbrev=False, help="write a new session file")
    session.add_argument("name", help="its file name in the campaign's sessions/ ('/' between folders)")
    campaign(session)
    session.add_argument("--type", dest="session_type", help="its session type (default: training)")
    session.add_argument("--components-package", required=True, help="the package registering its components")
    length = session.add_mutually_exclusive_group()
    length.add_argument("--iterations", type=count(1), help="how long it runs: max_iterations")
    length.add_argument("--epochs", type=count(1), help="how long it runs: epochs (one of the two, but for an "
                                                        "analysis session, which takes neither: it runs one pass)")
    session.add_argument("--seed", type=count(0), required=True, help="session_config.rng_seed")
    session.add_argument("--sessions-dir", required=True, help="session_config.sessions_dir")
    session.add_argument("--device", help="session_config.device (default: the session's own)")
    repository(session)

    mission = commands.add_parser("new-mission", allow_abbrev=False,
                                  help="write a new mission file running the campaign's sessions")
    mission.add_argument("name", help="its file name in the campaign's missions/ ('/' between folders)")
    campaign(mission)
    mission.add_argument("--session", dest="sessions", action="append", required=True, metavar="PATH",
                         help="a session file of the campaign it runs (repeatable)")
    repository(mission)
    return parser


def _repository(args) -> Path:
    from naavik.launcher.ports.repository import GitRepository

    return Path(GitRepository(args.repository).root)


def _summaries(root: Path) -> list[dict]:
    """Each campaign: its name, description, problem, files, and its
    launches from this machine (`campaigns.campaign_contents`,
    `BatchView.campaign`)."""
    from naavik.config_files.campaigns import campaign_contents
    from naavik.launcher.services.batches import load_receipts
    from naavik.launcher.services.receipt import default_receipts_dir

    launches = [view for view in load_receipts(str(default_receipts_dir()))
                if Path(view.receipt.get("repository") or "/nowhere").resolve() == root.resolve()]
    return [{"name": item.campaign.name, "description": item.campaign.description, "folder": item.campaign.folder,
             "problem": item.campaign.problem, "sessions": list(item.sessions), "missions": list(item.missions),
             "shared_components": list(item.shared_components),
             "launches": [{"mission": view.batch_id, "status": view.status, "created": view.receipt.get("created")}
                          for view in launches if view.campaign == item.campaign.name]}
            for item in campaign_contents(root)]


def _list(args) -> int:
    summaries = _summaries(_repository(args))
    if args.json:
        print(json.dumps(summaries, indent=2))
        return 0
    if not summaries:
        print("no campaigns (make one with `naavik campaigns new NAME`)")
        return 0
    width = max(len(item["name"]) for item in summaries)
    print(f"{'CAMPAIGN':<{width}}  SESSIONS  MISSIONS  LAUNCHES  DESCRIPTION")
    for item in summaries:
        about = f"problem: {item['problem']}" if item["problem"] else item["description"]
        print(f"{item['name']:<{width}}  {len(item['sessions']):>8}  {len(item['missions']):>8}  "
              f"{len(item['launches']):>8}  {about}")
    return 0


def _show(args) -> int:
    summaries = {item["name"]: item for item in _summaries(_repository(args))}
    if args.name not in summaries:
        raise _Refused(f"there is no campaign {args.name} (campaigns: {', '.join(sorted(summaries)) or 'none'})")
    item = summaries[args.name]
    if args.json:
        print(json.dumps(item, indent=2))
        return 0
    print(f"{item['name']}  ({item['folder']})")
    if item["problem"]:
        print(f"problem: {item['problem']}")
    if item["description"]:
        print(item["description"])
    for title, entries in (("sessions", item["sessions"]), ("missions", item["missions"]),
                           ("shared components", item["shared_components"])):
        print(f"\n{title}:" + ("" if entries else " none"))
        for entry in entries:
            print(f"  {entry}")
    print("\nlaunches:" + ("" if item["launches"] else " none"))
    for launch in item["launches"]:
        print(f"  {launch['mission']}  {launch['status']}")
    return 0


def _new(args) -> int:
    from naavik.config_files.new_files import new_campaign

    history = _history()
    print(f"wrote {new_campaign(_repository(args), args.name, args.description, history=history).path}")
    return _told(history)


def _move(args) -> int:
    from naavik.config_files.moves import move_into_campaign, plan_move

    root = _repository(args)
    paths = [_from_root(root, path) for path in args.paths]
    plan = plan_move(root, paths, args.to)
    for move in plan.moves:
        print(f"{move.source} -> {move.destination}")
    for file, pairs in plan.rewritten.items():
        for old, new in pairs:
            print(f"  in {file}: {old} -> {new}")
    if not plan.movable:
        raise _Refused(*(problem.message for problem in plan.problems))
    if args.dry_run:
        print("dry run: nothing was written")
        return 0
    history = _history()
    move_into_campaign(root, paths, args.to, history=history)
    print(f"moved {len(plan.moves)} file(s) into {args.to} (nothing is committed)")
    return _told(history)


def _rename(args) -> int:
    from naavik.config_files.moves import plan_rename, rename_file

    root = _repository(args)
    path = _from_root(root, args.path)
    plan = plan_rename(root, path, args.name)
    for move in plan.moves:
        print(f"{move.source} -> {move.destination}")
    for file, pairs in plan.rewritten.items():
        for old, new in pairs:
            print(f"  in {file}: {old} -> {new}")
    for file, (old, new) in plan.mission_names.items():
        print(f"  in {file}: name: {old} -> {new}")
    if not plan.movable:
        raise _Refused(*(problem.message for problem in plan.problems))
    if args.dry_run:
        print("dry run: nothing was written")
        return 0
    history = _history()
    rename_file(root, path, args.name, history=history)
    print(f"renamed {path} (nothing is committed; its launches follow it)")
    return _told(history)


def _new_session(args) -> int:
    from naavik.config_files.new_files import new_session_file

    settings = {"rng_seed": args.seed, "sessions_dir": args.sessions_dir,
                "components_package": args.components_package}
    if args.iterations:
        settings["max_iterations"] = args.iterations
    elif args.epochs:
        settings["epochs"] = args.epochs
    from naavik.session.config import TRAINING_SESSION_TYPE, unused_run_length
    from naavik.session.registry import registered_session_types, run_length_fields_for

    kind = (args.session_type or TRAINING_SESSION_TYPE).strip()
    if kind in registered_session_types():
        taken = run_length_fields_for(kind)
        if taken and not (args.iterations or args.epochs):
            raise _Refused("one of --iterations and --epochs is required: how long it runs")
        for field in unused_run_length(settings, taken):
            print(f"session_config.{field} is not written: a session of type {kind!r} takes no run length, "
                  "it runs one pass")
    if args.device:
        settings["device"] = args.device
    history = _history()
    written = new_session_file(_repository(args), args.name, settings, session_type=args.session_type,
                               campaign=args.campaign, history=history)
    print(f"wrote {written.path}")
    return _told(history)


def _new_mission(args) -> int:
    from naavik.config_files.new_files import new_mission_file
    from naavik.launcher.actions.missions import FIRST_JOB, mission_draft
    from naavik.launcher.services.quick_run import experiment_name

    root = _repository(args)
    sessions = [_from_root(root, path) for path in args.sessions]
    mission = mission_draft(root / sessions[0], job_name=FIRST_JOB)    # as `naavik launch --session` makes it
    (job,) = mission["jobs"].values()
    job["recipes"].extend({"name": experiment_name(path), "config_file": path} for path in sessions[1:])
    history = _history()
    written = new_mission_file(root, args.name, mission, campaign=args.campaign, history=history)
    print(f"wrote {written.path}")
    return _told(history)


def _history():
    """How a command's save is recorded in the version history."""
    from naavik.config_files.versions import History

    return History(origin="command line")


def _told(history) -> int:
    """0, after saying on stderr when the save was written but not recorded."""
    if history.problem:
        print(history.problem, file=sys.stderr)
    return 0


def _from_root(root: Path, path: str) -> str:
    """`path` (from the current folder) from the repository's root."""
    resolved = Path(path).resolve()
    try:
        return resolved.relative_to(root.resolve()).as_posix()
    except ValueError:
        raise _Refused(f"{path} is not in the repository {root}") from None


class _Refused(Exception):
    def __init__(self, *messages: str):
        super().__init__("\n".join(messages))
        self.messages = messages


def main(argv: list[str] | None = None, prog: str = "naavik campaigns") -> int:
    from naavik.launcher.errors import HpcError, PlanError

    args = _parser(prog).parse_args(argv)
    commands = {"list": _list, "show": _show, "new": _new, "move": _move, "rename": _rename,
                "new-session": _new_session, "new-mission": _new_mission}
    try:
        return commands[args.command](args)
    except _Refused as refused:
        messages = refused.messages
    except PlanError as error:
        messages = tuple(error.problems)
    except HpcError as error:
        messages = (str(error),)
    for message in messages:
        print(f"error: {message}", file=sys.stderr)
    return EXIT_ERROR


if __name__ == "__main__":
    sys.exit(main())
