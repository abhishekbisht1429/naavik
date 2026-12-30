"""The launcher's command line: `naavik <command>` (`naavik.cli`),
also `python -m naavik.hpc <command>` and
`python -m naavik.launcher <command>`."""

from __future__ import annotations

import argparse
import fnmatch
import json
import os
import shutil
import sys
import time
import warnings
from pathlib import Path

import yaml

from naavik.cli.arguments import count
from naavik.launcher.actions.experiments import (
    cancel_jobs,
    experiment_events,
    experiment_log,
    fetch_sessions,
    follow_experiment,
    prepare_cancel,
    prepare_fetch,
    prepare_resume,
    resume_experiments,
)
from naavik.launcher.actions.hosts import (
    EARLIER_HOSTS_FILES,
    HOSTS_FILE,
    HostSelection,
    host_ports,
    hosts_file_path,
    load_host,
    require_tools,
)
from naavik.launcher.actions.listing import file_in_repository, list_missions, mission_status
from naavik.launcher.actions.missions import (
    CompiledMission,
    check_upload_sources,
    compile_mission,
    compile_session_mission,
    launch_mission,
    session_host,
)
from naavik.launcher.actions.reporting import (
    AmountActivity,
    AmountLine,
    AmountProgress,
    ConsoleReporter,
    RecordingReporter,
    format_size,
)
from naavik.launcher.compile.content import HashCache, content_summary, default_cache_path
from naavik.launcher.errors import HpcError
from naavik.launcher.ports.repository import GitRepository
from naavik.launcher.ports.ssh import SSH_HINT, TransportError


#: Every command prints what its actions report, as it comes.
_REPORT = ConsoleReporter()
#: Kept for code that imports the earlier names.
TARGETS_FILE, LEGACY_TARGETS_FILE = EARLIER_HOSTS_FILES


def _selection(args) -> HostSelection:
    return HostSelection(args.profiles, args.profile, getattr(args, "code_from", None))


def default_profiles_path() -> Path:
    """The hosts file (see `actions.hosts.hosts_file_path`)."""
    return hosts_file_path(_REPORT)


class HashProgress(AmountProgress):
    """Reports hashing of an upload source on stderr once it takes longer
    than `delay` seconds: a line rewritten in place on a terminal, a line
    every `log_interval` seconds otherwise, and a closing summary (the
    command line's `AmountLine` drawing what `AmountProgress` tells)."""

    def __init__(self, stream=None, delay: float = 1.0, log_interval: float = 15.0,
                 clock=time.monotonic):
        super().__init__(AmountLine(stream, log_interval=log_interval, clock=clock),
                         AmountActivity.CHECK_UPLOAD_SOURCE, delay=delay, interval=0.2, clock=clock)


def check_upload_source(path: str, report, *, cache_path: Path | None = None):
    """The `ContentSummary` of the upload source `path` on this machine: a
    walk of its files, the hash cache answering for those unchanged since
    an earlier walk. How far it is goes to `report` as
    `operation.amount_done` (`check_upload_source`) once it takes a while."""
    cache = HashCache(cache_path or default_cache_path())
    tell = AmountProgress(report.amount_done, AmountActivity.CHECK_UPLOAD_SOURCE)
    return content_summary(path, cache, lambda root, done, total, size: tell(root, done, total, size, cache.hashed))


class WorkstationFacts:
    """`LocalFacts` backed by this machine's filesystem and hash cache."""

    def __init__(self, repository_root: Path, cache_path: Path | None = None,
                 progress=None):
        self.repository_root = str(repository_root)
        self.home = os.path.expanduser("~")
        self._cache_path = cache_path or default_cache_path()
        self._cache = None
        self._progress = progress if progress is not None else HashProgress()
        self._summaries = {}

    def exists(self, path: str) -> bool:
        return os.path.exists(path)

    def content(self, path: str):
        if path in self._summaries:       # several sources can name one dataset
            return self._summaries[path]
        if self._cache is None:
            self._cache = HashCache(self._cache_path)
        start = self._cache.hashed

        def report(root, done, total, size):
            self._progress(root, done, total, size, self._cache.hashed - start)

        summary = content_summary(path, self._cache, report)
        self._summaries[path] = summary.key, summary.files, summary.size
        return self._summaries[path]


#: Command names kept as aliases, and the command they run.
#: Earlier command names -> current ones (both work).
COMMAND_ALIASES = {"submit": "launch", "batches": "launches", "missions": "launches",
                   "probe-python": "show-site-interpreter"}

#: Said when `naavik missions` is typed: it lists launches until a later
#: release, in which it lists missions (each mission file with its launches).
MISSIONS_COMMAND_NOTICE = ("`naavik missions` lists launches, as `naavik launches` does; in a later "
                           "release it lists missions (each mission file with its launches)")


def _parser(prog: str = "python -m naavik.hpc") -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(prog=prog, allow_abbrev=False)
    commands = parser.add_subparsers(dest="command", required=True)

    def add(name, **options):
        # Flags are spelled out: an abbreviation (`--target` for `--targets`)
        # could silently mean another flag.
        aliases = [old for old, new in COMMAND_ALIASES.items() if new == name]
        return commands.add_parser(name, aliases=aliases, allow_abbrev=False, **options)

    def host_options(command):
        command.add_argument("--host", "--target", "--profile", dest="profile",
                             help="the host (default: the hosts file's default_host); "
                                  "--target and --profile are earlier names")
        command.add_argument("--hosts-file", "--targets", "--profiles", dest="profiles", type=Path,
                             help="the hosts file (default: $XDG_CONFIG_HOME/naavik/"
                                  "hosts.yaml); --targets and --profiles are earlier names")

    def receipts(command):
        command.add_argument("--receipts", type=Path, help="receipt directory (default: $XDG_STATE_HOME/naavik/submissions)")

    for name, help_text in (
            ("validate", "compile the mission file and report every offline problem"),
            ("render", "write a preview of the launch directory"),
            ("launch", "start a mission: stage it on its host and start its jobs"),
    ):
        command = add(name, help=help_text)
        if name == "launch":
            command.add_argument("batch", metavar="MISSION_FILE", nargs="?",
                                 help="path to the committed mission file (or give --session)")
            command.add_argument(
                "--session", metavar="CONFIG",
                help="launch this session file as a mission of one experiment, and follow "
                     "it (instead of a MISSION_FILE)")
            command.add_argument("--override", action="append", default=[],
                                 metavar="PATH=VALUE",
                                 help="with --session: set PATH (in the session) or "
                                      "component:PATH to VALUE, read as YAML; repeatable")
            command.add_argument("--note", help="with --session: why this mission runs")
            command.add_argument("--after", action="append", default=[], metavar="LAUNCH",
                                 help="with --session: start only after this launch's jobs "
                                      "succeeded, on the same host (repeatable; a mission file "
                                      "says it as `after:`)")
            command.add_argument("--gpus", type=int,
                                 help="with --session: GPUs for the experiment "
                                      "(default: the builtin host's whole GPU pool)")
            command.add_argument("--walltime",
                                 help="with --session: walltime of the experiment, "
                                      "[D-]HH:MM:SS (default: no limit)")
            command.add_argument("--detach", action="store_true",
                                 help="with --session: return once launched; do not follow")
        else:
            command.add_argument("batch", metavar="MISSION_FILE",
                                 help="path to the committed mission file")
        host_options(command)
        command.add_argument("--code-from", choices=("commit", "working_tree"), default=None,
                             help="run the commit you made (a clean tree), or the working tree as "
                                  "it is, taken as a snapshot commit on HEAD (default: code_to_run "
                                  "of the mission or project file, else the commit)")
        command.add_argument("--job", action="append", default=[], metavar="JOB",
                             help="only this job's experiments (repeatable)")
        command.add_argument("--recipe", action="append", default=[], metavar="JOB/RECIPE",
                             help="only this recipe's experiments (repeatable)")
        if name == "validate":
            command.add_argument("--suggest-data", action="store_true",
                                 help="print data_sources entries for uncovered local paths")
            command.add_argument("--preview-data-migration", action="store_true",
                                 help="show how existing data rules map to named datasets")
            command.add_argument("--check-uploads", action="store_true",
                                 help="read the data copied from this machine for its content keys "
                                      "and sizes, as a launch does (a launch always does)")
        elif name == "render":
            command.add_argument("--output", type=Path, required=True)
        else:
            command.add_argument("--fresh-env", action="store_true",
                                 help="build a managed environment for this mission only")
            command.add_argument("--yes", action="store_true",
                                 help="do not ask (also accepts uploads above confirm_uploads_over)")
    run = add(
        "run", help="run a session file's session with the engine, here: one run",
        description="Run the session of CONFIG with the engine, here, in this process and "
                    "environment: one run, recorded in the run registry (no mission). "
                    "--resume-session continues a session from its latest checkpoint. "
                    "To launch it as a mission (a host, status, resume by launch), use "
                    "naavik launch --session CONFIG.")
    run.add_argument("config", nargs="?", metavar="CONFIG",
                     help="the session file (not with --resume-session...)")
    resuming = run.add_mutually_exclusive_group()
    resuming.add_argument("--resume-session", metavar="SESSION_DIR",
                          help="continue the session in SESSION_DIR from its latest checkpoint")
    resuming.add_argument("--resume-session-from-checkpoint", metavar="CHECKPOINT",
                          help="continue a session from this checkpoint")
    run.add_argument("--override", action="append", default=[], metavar="PATH=VALUE",
                     help="set PATH (in the session) or component:PATH (inside that "
                          "component's entry) to VALUE, read as YAML; repeatable (with "
                          "--resume-session...: only ddp.world_size, ddp.master_addr, "
                          "ddp.master_port)")
    run.add_argument("--note", help="why this run: kept in its run record")
    run.add_argument("--debug", action="store_true",
                     help="wait for the worker processes with plain joins (for a debugger)")
    for flag, takes_value in (("--gpus", True), ("--walltime", True), ("--detach", False),
                              ("--host", True), ("--hosts-file", True), ("--yes", False),
                              ("--fresh-env", False)):
        # Mission options: refused with the command that takes them.
        run.add_argument(flag, dest=f"mission_{flag[2:].replace('-', '_')}", default=None,
                         **({"action": "store"} if takes_value
                            else {"action": "store_const", "const": True}),
                         help=argparse.SUPPRESS)
    migrate = add(
        "migrate-settings", help="write the hosts file, project file and mission files in their current form",
        description="Show (--write: write) the hosts file, and this repository's project file and mission "
                    "files, in their current form. Only what keeps its meaning is changed; what needs a "
                    "choice is listed with what each choice changes, and the exit status is then 1.")
    migrate.add_argument("--write", action="store_true", help="write the files (default: show the differences)")
    migrate.add_argument("--choose", action="append", default=[], metavar="ID=VALUE",
                         help="settle what was listed as left to choose (repeatable; VALUE is YAML)")
    migrate.add_argument("--hosts-file", dest="profiles", type=Path, metavar="PATH",
                         help="the hosts file (default: the one launches use)")
    update = add(
        "update-requirements", help="make the pinned requirements file from pyproject.toml",
        description="Make or refresh the pinned requirements file environments are built from, from "
                    "pyproject.toml: shows the change, asks, writes. Resolves with uv, else with pip; "
                    "installs nothing. A file written by hand is never changed.")
    update.add_argument("--upgrade", action="store_true",
                        help="take the newest allowed versions (default: keep those pinned or installed)")
    update.add_argument("--extra", action="append", default=None, metavar="NAME",
                        help="include this extra of pyproject.toml (repeatable; remembered)")
    update.add_argument("--extra-index-url", action="append", default=None, metavar="URL",
                        help="another package index (repeatable; remembered)")
    update.add_argument("--torch-build", action="append", default=[], metavar="BUILD",
                        help="also make the file of the hosts whose torch_build is BUILD, such as cu126 "
                             "(repeatable; named in the project file, and refreshed with the others from then on)")
    update.add_argument("--dry-run", action="store_true", help="show the change; write nothing")
    update.add_argument("--yes", action="store_true", help="write without asking")
    init = add(
        "init", help="write the project file and a host for this machine, for naavik run",
        description="Write naavik-project.yaml at the repository root and a host for this "
                    "machine in the hosts file: what `naavik run` needs. Never overwrites; "
                    "with an existing hosts file, asks before adding the host to it.")
    init.add_argument("--host", default=None, metavar="NAME",
                      help="the name of the host to create (default: here)")
    init.add_argument("--hosts-file", dest="profiles", type=Path, metavar="PATH",
                      help="the hosts file (default: $XDG_CONFIG_HOME/naavik/hosts.yaml)")
    init.add_argument("--gpus", default="all",
                      help="the GPU pool: all (default), none, a count, or indices such as 0,1")
    init.add_argument("--python-paths", metavar="PATHS",
                      help="code.python_paths, comma-separated (default: detected)")
    init.add_argument("--dry-run", action="store_true", help="print the files; write nothing")
    init.add_argument("--yes", action="store_true",
                      help="add the host to an existing hosts file without asking")
    status = add("status", help="show the state of every experiment of a launch")
    status.add_argument("batch_id", metavar="LAUNCH", help="a launch's ID, or the path to its receipt")
    receipts(status)
    host_options(status)
    listing = add(
        "launches", help="list every launch you made, past and present",
        description="List every launch made from this machine (from its receipts). "
                    "--live adds what each launch is doing now; --experiments shows every "
                    "experiment. `naavik missions` is its earlier name; in a later release it "
                    "lists missions (each mission file with its launches).")
    listing.add_argument("--live", action="store_true",
                         help="connect to the host(s) and show what each launch is doing now")
    listing.add_argument("--experiments", "--tasks", dest="tasks", action="store_true",
                         help="show every experiment of each launch (implies --live); "
                              "--tasks is its earlier name")
    listing.add_argument("--remote", action="store_true",
                         help="also list launches made from other machines (needs a host)")
    listing.add_argument("--all-hosts", action="store_true",
                         help="list the launches on every host of the hosts file (one "
                              "connection each; a host that cannot be reached is one ? row)")
    listing.add_argument("--active", action="store_true",
                         help="only launches with queued or running experiments (implies --live)")
    listing.add_argument("--since", metavar="AGE", help="only launches made within AGE: 30m, 12h, 7d, 2w")
    listing.add_argument("--name", help="only launches whose ID contains NAME")
    listing.add_argument("--analysing", metavar="LAUNCH",
                         help="only the launches analysing LAUNCH's checkpoints (from_mission); "
                              "those launched before naavik recorded this are not found")
    listing.add_argument("--trained-from", metavar="LAUNCH",
                         help="only the launches whose training experiments start from LAUNCH's checkpoints "
                              "(fine-tuning: a checkpoint reference, or from_mission in a training session)")
    listing.add_argument("--file", dest="launched_file", metavar="PATH",
                         help="only the launches of the mission file PATH (or of a session file launched by itself)")
    listing.add_argument("--limit", type=count(1), help="only the newest LIMIT launches (at least 1)")
    listing.add_argument("--json", action="store_true", help="print JSON instead of a table")
    receipts(listing)
    host_options(listing)
    resume = add(
        "resume", help="continue a launch's unfinished experiments from their checkpoints",
        description="Resubmit a launch's interrupted experiments (and those that ended "
                    "without a record) from their latest checkpoints, as a new attempt in the "
                    "same launch directory, with the same environment.")
    resume.add_argument("batch_id", metavar="LAUNCH", help="a launch's ID, or the path to its receipt")
    resume.add_argument("--experiment", "--task", dest="task", action="append", metavar="NAME",
                        help="resume this experiment (repeatable; --task is its earlier name); "
                             "default: every interrupted experiment and every one that ended "
                             "without a record")
    resume.add_argument("--include-failed", action="store_true",
                        help="also resume failed experiments (fix the cause first)")
    resume.add_argument("--restart", action="store_true",
                        help="run experiments that have no checkpoint again from their config "
                             "(default: skip them)")
    resume.add_argument("--checkpoint", action="append", default=[], metavar="NAME=PATH",
                        help="resume experiment NAME from this checkpoint instead of its latest")
    resume.add_argument("--walltime", help="walltime of the resumed experiments ([D-]HH:MM:SS)")
    resume.add_argument("--cpus", type=int, help="CPUs per resumed experiment")
    resume.add_argument("--memory", help="memory per resumed experiment (e.g. 64G)")
    resume.add_argument("--max-parallel", type=int, help="most resumed experiments running at once")
    resume.add_argument("--yes", action="store_true", help="do not ask")
    resume.add_argument("--dry-run", action="store_true",
                        help="show what would be resumed and the job scripts; submit nothing")
    receipts(resume)
    host_options(resume)
    extend = add(
        "extend", help="continue a launch's finished experiments with changed settings",
        description="Extend a launch's finished experiments: each continues from its latest "
                    "checkpoint with these overrides (such as more iterations), as a new attempt "
                    "in the same launch directory, with the same environment. The engine's "
                    "extension rules decide what may change; an override they refuse fails the "
                    "experiment when it starts, its error recorded (`naavik failures`).")
    extend.add_argument("batch_id", metavar="LAUNCH", help="a launch's ID, or the path to its receipt")
    extend.add_argument("--override", action="append", default=[], required=True, metavar="PATH=VALUE",
                        help="a setting to change (repeatable), such as "
                             "session_config.max_iterations=5000")
    extend.add_argument("--experiment", "--task", dest="task", action="append", metavar="NAME",
                        help="extend this experiment (repeatable); default: every finished one")
    extend.add_argument("--checkpoint", action="append", default=[], metavar="NAME=PATH",
                        help="extend experiment NAME from this checkpoint instead of its latest")
    extend.add_argument("--walltime", help="walltime of the extended experiments ([D-]HH:MM:SS)")
    extend.add_argument("--cpus", type=int, help="CPUs per extended experiment")
    extend.add_argument("--memory", help="memory per extended experiment (e.g. 64G)")
    extend.add_argument("--max-parallel", type=int, help="most extended experiments running at once")
    extend.add_argument("--yes", action="store_true", help="do not ask")
    extend.add_argument("--dry-run", action="store_true",
                        help="show what would be extended and the job scripts; submit nothing")
    receipts(extend)
    host_options(extend)
    fetch = add(
        "fetch", help="download a launch's results (records, logs, run files, checkpoints)",
        description="Download the results of a launch's experiments to this machine: "
                    "records, configs, run directories (TensorBoard events, outputs), job "
                    "logs, and the latest complete checkpoint of each experiment. Running it "
                    "again copies only what is new.")
    fetch.add_argument("batch_id", metavar="LAUNCH", help="a launch's ID, or the path to its receipt")
    fetch.add_argument("--dest", type=Path, default=None,
                       help="where to put it: <dest>/<launch-id>/ (default: the project's fetched "
                            "directory: fetched_directory of naavik-project.yaml, else a folder of the "
                            "project's own in naavik's data directory, or ./hpc-results while that "
                            "earlier folder is there; a launch that ran on this machine is copied only "
                            "with --dest)")
    fetch.add_argument("--experiment", "--task", dest="task", action="append", metavar="NAME",
                       help="fetch this experiment (repeatable; --task is its earlier name)")
    fetch.add_argument("--state", choices=("done", "finished", "all"), default="done",
                       help="done: finished successfully (default); finished: any final state; "
                            "all: also experiments still queued or running")
    fetch.add_argument("--checkpoints", choices=("latest", "all", "none"), default="latest",
                       help="which checkpoints of each experiment (default: latest complete one)")
    fetch.add_argument("--no-logs", action="store_true", help="skip the job logs")
    fetch.add_argument("--include", action="append", default=[], metavar="GLOB",
                       help="also fetch files matching GLOB, relative to the launch directory")
    fetch.add_argument("--yes", action="store_true", help="do not ask, even for large downloads")
    fetch.add_argument("--dry-run", action="store_true", help="show what would be fetched")
    receipts(fetch)
    host_options(fetch)
    cancel = add(
        "cancel", help="stop a launch's queued and running jobs, or some of its experiments",
        description="Cancel every job of a launch that is still queued or running, or (with "
                    "--experiment) only those experiments. Running experiments get the "
                    "scheduler's stop signal first; the receipt records what was cancelled.")
    cancel.add_argument("batch_id", metavar="LAUNCH", help="a launch's ID, or the path to its receipt")
    cancel.add_argument("--experiment", "--task", dest="task", action="append", default=[],
                        metavar="NAME", help="cancel only this experiment (repeatable)")
    cancel.add_argument("--yes", action="store_true", help="do not ask")
    receipts(cancel)
    host_options(cancel)
    logs = add(
        "logs", help="show (or follow) the log of an experiment or step of a launch",
        description="Print the job log of an experiment (<job>/<recipe>/<NNN>) or step "
                    "(setup, prepare-...) of a launch, from its host; its latest attempt "
                    "unless --attempt is given.")
    logs.add_argument("batch_id", metavar="LAUNCH", help="a launch's ID, or the path to its receipt")
    logs.add_argument("task", metavar="EXPERIMENT",
                      help="an experiment name, or a step (setup, prepare-...)")
    logs.add_argument("--attempt", type=int, help="this attempt's log (default: the latest)")
    logs.add_argument("--follow", "-f", action="store_true",
                      help="keep printing what is appended (Ctrl-C stops following, not the "
                           "experiment)")
    receipts(logs)
    host_options(logs)
    events_parser = add(
        "events", help="print (or follow) the events of a session",
        description="Print the events of an experiment's session (LAUNCH EXPERIMENT), read "
                    "on its host, or of a session on this machine (SESSION_DIR): one JSON "
                    "line per event, as recorded.")
    events_parser.add_argument("target", metavar="LAUNCH|SESSION_DIR",
                               help="a launch's ID or the path to its receipt; or a session "
                                    "directory on this machine")
    events_parser.add_argument("task", metavar="EXPERIMENT", nargs="?",
                               help="the experiment (with LAUNCH)")
    events_parser.add_argument("--type", dest="types", action="append", metavar="PATTERN",
                               help="only events whose type matches (shell pattern, e.g. "
                                    "'checkpoint.*'; repeatable)")
    events_parser.add_argument("--follow", "-f", action="store_true",
                               help="keep printing what is appended, until the session's writer "
                                    "closes (Ctrl-C stops following, not the session)")
    receipts(events_parser)
    host_options(events_parser)
    hosts = add("hosts", help="list the hosts file's hosts, or show what one is doing",
                description="With no HOST, list the hosts of the hosts file. With HOST, show "
                            "what it is doing now for you: its GPUs (memory, which of your "
                            "experiments holds each, or busy outside naavik) and your queued "
                            "and running jobs, with why those waiting wait.")
    hosts.add_argument("host", metavar="HOST", nargs="?", help="the host to show")
    hosts.add_argument("--hosts-file", dest="profiles", type=Path,
                       help="the hosts file (default: $XDG_CONFIG_HOME/naavik/hosts.yaml)")
    hosts.add_argument("--json", action="store_true", help="print JSON instead of a table")
    receipts(hosts)
    listed = add("checkpoints", help="list a launch's complete checkpoints",
                 description="List every complete checkpoint of a launch's experiments: each one's "
                             "iteration, the run's iterations and when it was written, from its "
                             "manifest (no tensor is read), with what each experiment varied. "
                             "Read on the launch's host, read-only.")
    listed.add_argument("batch_id", metavar="LAUNCH", help="a launch's ID, or the path to its receipt")
    listed.add_argument("--experiment", dest="experiments", action="append", default=[], metavar="GLOB",
                        help="only experiments whose name matches GLOB (repeatable)")
    listed.add_argument("--fetched-copy", dest="fetched", nargs="?", const="", default=None,
                        metavar="DIR", help="read its copy brought back by `naavik fetch` (in DIR; none "
                                            "given: the project's fetched directory, where `naavik "
                                            "fetch` run here puts it) instead of asking its host")
    listed.add_argument("--json", action="store_true", help="print JSON instead of a table")
    receipts(listed)
    host_options(listed)
    failures = add("failures", help="a launch's failed experiments, grouped by how they failed",
                   description="Group a launch's failed experiments by their error: the last line of "
                               "the exception each one's record holds, with numbers, paths and hex ids "
                               "masked; those without one (killed, or ended without a record) by their "
                               "state. Read from the launch's status (no log is read).")
    failures.add_argument("batch_id", metavar="LAUNCH", help="a launch's ID, or the path to its receipt")
    failures.add_argument("--json", action="store_true", help="print JSON instead of groups")
    receipts(failures)
    host_options(failures)
    hours = add("gpu-hours", help="the GPU time of a launch's runs",
                description="The GPU time of every run (every attempt) of a launch, read on its "
                            "host and in this machine's run registry: the distinct GPUs its workers used "
                            "x its hours. How many experiments have a run is said, so one that could "
                            "not be read is not counted as none.")
    hours.add_argument("batch_id", metavar="LAUNCH", help="a launch's ID")
    hours.add_argument("--json", action="store_true", help="print JSON instead of lines")
    receipts(hours)
    disk = add("disk-use", help="how much disk a launch takes on its host",
               description="How much disk a launch takes on its host: its directory and each "
                           "experiment's, read there with one read-only `du -sk`, the largest first.")
    disk.add_argument("batch_id", metavar="LAUNCH", help="a launch's ID, or the path to its receipt")
    disk.add_argument("--json", action="store_true", help="print JSON instead of lines")
    receipts(disk)
    host_options(disk)
    annotate = add("annotate", help="star, tag or note a launch, an experiment or a run",
                   description="Change one annotation on a launch, one of its experiments, or a run: "
                               "a star, a tag, or its note (one per target; a new one replaces it). "
                               "Kept on this machine, apart from the records, which stay as written.")
    annotate.add_argument("target", metavar="TARGET", help="a launch's ID, or a run's ID")
    annotate.add_argument("experiment", metavar="EXPERIMENT", nargs="?", default=None,
                          help="one of the launch's experiments (such as run/seeds/000)")
    change = annotate.add_mutually_exclusive_group(required=True)
    change.add_argument("--star", dest="change", action="store_const", const=("star", None, True))
    change.add_argument("--unstar", dest="change", action="store_const", const=("star", None, False))
    change.add_argument("--tag", dest="change", type=lambda text: ("tag", text, True), metavar="TAG")
    change.add_argument("--untag", dest="change", type=lambda text: ("tag", text, False), metavar="TAG")
    change.add_argument("--note", dest="change", type=lambda text: ("note", text, True), metavar="TEXT",
                        help="set its note (replacing any it has)")
    change.add_argument("--clear-note", dest="change", action="store_const", const=("note", None, False))
    annotate.add_argument("--json", action="store_true", help="print what it has now as JSON")
    listing = add("annotations", help="list what is starred, tagged or noted",
                  description="List every launch, experiment and run annotated on this machine, "
                              "with its star, tags and note.")
    listing.add_argument("--starred", action="store_true", help="only those starred")
    listing.add_argument("--tag", default=None, metavar="TAG", help="only those tagged TAG")
    listing.add_argument("--json", action="store_true", help="print JSON instead of lines")
    probe = add("show-site-interpreter",
                help="print the site interpreter's identity on the host, for "
                     "python_environment.venv.base_python")
    host_options(probe)
    return parser


def _profile(args):
    return load_host(_selection(args), _REPORT)


def _compile(args, profile, fresh_env=False, fetch_here=False, report=_REPORT) -> CompiledMission:
    return compile_mission(Path(args.batch), profile, facts_for=WorkstationFacts, report=report,
                           jobs=args.job, recipes=args.recipe, fresh_env=fresh_env,
                           fetch_here=fetch_here, preview_data_migration=getattr(args, "preview_data_migration", False))


def _cluster(profile):
    return host_ports(profile, _REPORT)


def _size(value) -> str:
    return format_size(value or 0)


def _review(assume_yes: bool, only_over_limit: bool = False):
    """Ask before submitting, once the summary is reported (`only_over_limit`:
    only when the uploads exceed the profile's upload_limit)."""
    def review(plan, summary) -> bool:
        if assume_yes or (only_over_limit and not summary.over_limit):
            return True
        if not sys.stdin.isatty():
            print("error: not interactive; pass --yes to submit", file=sys.stderr)
            return False
        prompt = ("Upload exceeds upload_limit. Submit anyway? [y/N] " if summary.over_limit
                  else "Submit? [y/N] ")
        return input(prompt).strip().lower() in ("y", "yes")
    return review


def _progress(message: str) -> None:
    _REPORT.progress(message)


def _require_tools(*names: str) -> None:
    require_tools(*names)


def _submit(args, profile) -> int:
    from naavik.launcher.ports.targets import target_of_profile

    _require_tools(*target_of_profile(profile).tools(transfer=True))
    if not args.yes and sys.stdin.isatty():
        mission_file = Path(args.batch).resolve()
        repository = GitRepository(mission_file.parent)
        if not _offer_requirements(profile, repository, os.path.relpath(mission_file, repository.root.resolve())):
            return 1
    mission = _launch_with_workstation_data(
        lambda fetch_here, report: _compile(args, profile, fresh_env=args.fresh_env, fetch_here=fetch_here, report=report),
        args.yes)
    status, _ = _launch(profile, mission, review=_review(args.yes))
    return status


def _launch(profile, mission: CompiledMission, *, review):
    """Stage and submit a compiled mission, printing the outcome; (exit
    status, receipt or None)."""
    plan = mission.plan
    try:
        result = launch_mission(profile, mission, review=review, report=_REPORT,
                                content_of=check_upload_source)
    except HpcError as error:
        receipt = getattr(error, "receipt", None)
        if receipt is not None:
            print(f"{receipt.status}: {plan.batch_dir}")
            print(f"receipt: {receipt.path}")
        raise
    except KeyboardInterrupt as interrupt:
        receipt = getattr(interrupt, "receipt", None)
        print("\ninterrupted", file=sys.stderr)
        if receipt is not None:
            print(f"{receipt.status}: {plan.batch_dir}")
            if receipt.data.get("error"):
                print(f"  {receipt.data['error']}")
            print(f"receipt: {receipt.path}")
        return 130, receipt
    receipt = result.receipt
    print(f"{receipt.status}: {plan.batch_dir}")
    for node_id, job_ref in receipt.submitted_jobs():
        print(f"  {node_id}: job {job_ref}")
    for note in result.notes:
        _REPORT.note(note)
    print(f"receipt: {receipt.path}")
    return (0 if result.submitted else 1), receipt


def _launch_with_workstation_data(compile_launch, yes: bool):
    from naavik.launcher.actions.workstation_data import WorkstationFetchPlan, fetch_workstation_data
    from naavik.launcher.compile.workstation_data import WorkstationDownloadsRequired

    try:
        return compile_launch(True, _REPORT)
    except WorkstationDownloadsRequired as required:
        for item in required.would_do:
            print(item)
        if not _confirmed("Fetch the missing workstation data? [y/N] ", yes):
            raise HpcError("Workstation downloads were declined") from None
        plan = WorkstationFetchPlan(required, lambda report: compile_launch(False, report))
        fetch_workstation_data(plan, report=_REPORT)
    return compile_launch(True, _REPORT)


def _status(args) -> int:
    from naavik.launcher.services.status import format_rows, launch_text, reconciliation_lines

    status = mission_status(args.batch_id, receipts_dir=args.receipts,
                            selection=_selection(args), report=_REPORT)
    receipt = status.receipt
    print(f"launch {receipt['batch_id']}: {launch_text(receipt, status.launch)} | {status.host}:{receipt['batch_dir']}")
    if receipt.get("description"):
        print(f"note: {receipt['description']}")
    for line in reconciliation_lines(receipt):
        print(line)
    if notice := status.mission.launch_notice:
        print(notice)
    if status.problem:
        raise HpcError(status.problem)
    print(format_rows(status.rows))
    return 0


def _batches(args) -> int:
    from naavik.launcher.services import batches as listing

    live = args.live or args.tasks or args.active
    # A file's launches are those of its repository: the same path names another file elsewhere.
    repository, launched_file = file_in_repository(args.launched_file) if args.launched_file else (None, None)
    found = list_missions(receipts_dir=args.receipts, selection=_selection(args), report=_REPORT,
                          since=args.since, name=args.name, limit=args.limit,
                          live=live, active=args.active, remote=args.remote,
                          all_hosts=args.all_hosts, analysing=args.analysing,
                          launched_file=launched_file, repository=repository, trained_from=args.trained_from)
    views, unreachable_targets = found.views, found.unreachable_hosts
    if args.json:
        print(json.dumps(listing.as_json(views, tasks=args.tasks)
                         + [{"target": target.name, "unreachable": target.reason}
                            for target in unreachable_targets], indent=2))
    else:
        print(listing.format_views(views, live=live, tasks=args.tasks,
                                   origins=args.remote or args.all_hosts,
                                   unreachable=unreachable_targets))
        if not views and not args.all_hosts:
            print(f"note: no launches were made from this machine (receipts in "
                  f"{found.receipts_dir}){'' if args.remote else '; `launches --remote` also lists the launches on the host'}",
                  file=sys.stderr)
    unreachable = sorted({view.unreachable for view in views if view.unreachable})
    for host in unreachable:
        problem = next(view.problem for view in views if view.unreachable == host)
        reason = problem.removeprefix(f"cannot read {host}: ")
        print(f"error: cannot reach {host} over SSH: {reason}", file=sys.stderr)
        print(f"hint: {SSH_HINT.format(host=host)}", file=sys.stderr)
    for target in unreachable_targets:
        print(f"error: cannot list host '{target.name}': {target.reason}", file=sys.stderr)
    return 1 if unreachable or unreachable_targets else 0


def _resume(args) -> int:
    """`naavik resume`, and `naavik extend` (a resume with overrides)."""
    from naavik.launcher.services import resume as resuming

    extension = getattr(args, "override", ())
    verb, done = ("extend", "extended") if extension else ("resume", "resumed")
    plan = prepare_resume(
        args.batch_id, receipts_dir=args.receipts, selection=_selection(args), report=_REPORT,
        changes=resuming.ResourceChanges(args.walltime, args.cpus, args.memory, args.max_parallel),
        experiments=args.task, include_failed=getattr(args, "include_failed", False),
        checkpoints=args.checkpoint, restart=getattr(args, "restart", False), extension=extension)
    data, attempt, batch_dir = plan.receipt, plan.attempt, plan.batch_dir
    print(f"{verb} {data['batch_id']} as attempt {attempt.attempt}: {len(plan.chosen)} experiment(s)")
    if attempt.overrides:
        print(f"  with {' '.join(attempt.overrides)}")
    for candidate in plan.chosen:
        if candidate.restarts:
            print(f"  {candidate.task:<30} {candidate.state:<24} restart from its config "
                  "(no checkpoint)")
            continue
        total = "?" if candidate.max_iterations is None else candidate.max_iterations
        relative = candidate.checkpoint.removeprefix(batch_dir + "/")
        print(f"  {candidate.task:<30} {candidate.state:<24} from iteration "
              f"{candidate.iteration}/{total}  {relative}")
    for group in attempt.groups:
        r = group.node.resources
        print(f"  job {group.group}: {r.describe()}"
              + (f", at most {group.node.max_parallel} at once"
                 if group.node.max_parallel else ""))
    for note in plan.notes:
        print(f"  note: {note}")
    if args.dry_run:
        for group in attempt.groups:
            print(f"\n# {group.script_path}\n{group.script}# {group.table_path}\n{group.table}")
            if group.extension_path:
                print(f"# {group.extension_path}\n{group.extension}")
        return 0
    if not args.yes:
        if not sys.stdin.isatty():
            print(f"error: not interactive; pass --yes to {verb}", file=sys.stderr)
            return 1
        if input(f"{verb.capitalize()}? [y/N] ").strip().lower() not in ("y", "yes"):
            print(f"not {done}")
            return 1
    try:
        entry = resume_experiments(plan, report=_REPORT)
    except KeyboardInterrupt:
        print(f"\ninterrupted; receipt: {plan.receipt_path}", file=sys.stderr)
        return 130
    except HpcError:
        print(f"receipt: {plan.receipt_path}")
        raise
    print(f"{done}: attempt {entry['attempt']} of {data['batch_id']}")
    print(f"receipt: {plan.receipt_path}")
    return 0


def _init(args) -> int:
    """`naavik init`: see `services/init.py`."""
    from naavik.launcher.config.schema import PROJECT_FILE
    from naavik.launcher.services import init as initializing
    from naavik.paths import app_dir

    name = args.host or initializing.DEFAULT_HOST
    repository = GitRepository(Path.cwd())
    root = repository.root
    try:
        repository.resolve("HEAD")
        first_commit = None
    except HpcError:
        # The working tree runs as a snapshot on HEAD, so there must be one.
        first_commit = ("note: the repository has no commit yet; naavik run needs one: "
                        "commit your code first (git add -A && git commit -m 'first commit')")
    gpus = initializing.parse_gpus(args.gpus)
    paths = (tuple(path.strip() for path in args.python_paths.split(",") if path.strip())
             if args.python_paths else None)
    detected = initializing.detect(root, paths)
    print(f"framework_from: {detected.framework_from} ({detected.framework_reason})")
    print(f"python_paths: {list(detected.python_paths)} ({detected.python_paths_reason})")
    directories = initializing.directories_under(app_dir("data").resolve())
    project_path = root / PROJECT_FILE
    hosts_path = (args.profiles or default_profiles_path()).expanduser().absolute()

    # The project file: written when absent, never changed.
    if project_path.exists():
        print(f"{project_path} exists; left as is")
        project = None
    else:
        project = initializing.project_text(detected)

    # The host: a new hosts file, or added to the existing one when asked.
    default_host = None
    if hosts_path.exists():
        default_host = initializing.default_host(hosts_path.read_text())
        insertion = initializing.insert_host(hosts_path.read_text(), name, gpus, directories,
                                             str(hosts_path))
        block = "\n".join(initializing.host_lines(name, gpus, directories, 2))
    else:
        insertion, block = None, None
        hosts_text = initializing.new_hosts_text(name, gpus, directories)

    if args.dry_run:
        if project is not None:
            print(f"\n# {project_path}\n{project}")
        print(f"# {hosts_path}")
        print(hosts_text if insertion is None else (insertion.text or block))
        print("(a requirements file would be made from pyproject.toml too; see naavik update-requirements --dry-run)")
        return 0

    if project is not None:
        _write_new(project_path, project)
        print(f"wrote {project_path} (commit it)")
    _init_requirements(root, project is not None)
    if insertion is None:
        _write_new(hosts_path, hosts_text)
        print(f"wrote {hosts_path} (host '{name}')")
    elif insertion.text is None:
        print(f"{hosts_path} exists and naavik init does not edit it here "
              f"({insertion.reason}); add this under its `hosts:`:\n{block}")
    else:
        print(f"{hosts_path} exists; the host to add under its `hosts:`:\n{block}")
        if _confirmed(f"Add host '{name}' to {hosts_path}? [y/N] ", args.yes):
            backup = _backup(hosts_path)
            _write_new(hosts_path, insertion.text, replace=True)
            print(f"added host '{name}' to {hosts_path} (the original is {backup})")
        else:
            print(f"{hosts_path} left as is; add the host above yourself")
    if first_commit:
        print(first_commit)
    hosts_flag = "" if args.profiles is None else f" --hosts-file {hosts_path}"
    print(f"next: naavik run <config.yaml>{hosts_flag}")
    host_flag = f" --host {name}" if default_host not in (None, name) else ""
    print(f"local edits without a commit: naavik launch --session <config.yaml> --code-from working_tree"
          f"{host_flag}{hosts_flag}")
    if host_flag:
        print(f"(the default host of {hosts_path} is '{default_host}'; --host {name} chooses this one)")
    return 0


def _init_requirements(root: Path, project_is_new: bool) -> None:
    """The requirements file, where there is none. Only said when it cannot
    be made: the hosts `naavik init` sets up do not need it."""
    from naavik.launcher.actions.requirements_file import needs_update, plan_requirements

    try:
        if needs_update(root) is None:
            return
        update = plan_requirements(root, _REPORT)
        for note in update.notes:
            print(f"note: {note}")
        new = [plan for plan in update.files if plan.sha256 is None]
        if not new:
            print(f"{update.files[0].file} is out of date; later: naavik update-requirements")
            return
        for plan in new:
            plan.save()
            print(f"wrote {plan.file} (commit it)")
        if update.project is not None and project_is_new:
            update.project.save()
        elif update.project is not None:
            print(f"{update.project.file} does not name it yet; naavik update-requirements adds it, or by hand:\n"
                  f"{update.project.diff}")
    except (HpcError, OSError) as error:
        print(f"no requirements file was made (only hosts that build environments need it): {error}\n"
              "later: naavik update-requirements")


def _update_requirements(args) -> int:
    """`naavik update-requirements`: see `actions/requirements_file.py`."""
    from naavik.launcher.actions.requirements_file import plan_requirements

    update = plan_requirements(
        GitRepository(Path.cwd()).root, _REPORT, upgrade=args.upgrade,
        extras=None if args.extra is None else tuple(args.extra),
        extra_index_urls=None if args.extra_index_url is None else tuple(args.extra_index_url),
        torch_builds=tuple(args.torch_build))
    return 0 if _written(update, yes=args.yes, dry_run=args.dry_run) else 1


def _written(update, *, yes: bool = False, dry_run: bool = False) -> bool:
    """Show a requirements update and write it once confirmed. False when it
    was left unwritten (a dry run is not)."""
    for note in update.notes:
        print(f"note: {note}")
    if not update.plans:
        for plan in update.files:
            print(f"{plan.file} is up to date")
        return True
    for plan in update.plans:
        print(f"# {plan.file}\n{plan.diff}")
    if dry_run:
        print("nothing was written")
        return True
    if not yes and not _asked("Write this? [y/N] "):
        print("nothing was written" + ("" if sys.stdin.isatty() else " (no terminal to ask on; --yes writes it)"))
        return False
    for plan in update.plans:
        plan.save()
        print(f"wrote {plan.file}")
    return True


def _asked(question: str) -> bool:
    if not sys.stdin.isatty():
        return False
    try:
        return input(question).strip().lower() in ("y", "yes")
    except EOFError:
        return False


def _offer_requirements(profile, repository: GitRepository, manifest_path: str,
                        manifest_data: bytes | None = None) -> bool:
    """Before a launch at a terminal and without `--yes`, on a host that builds: offer to make the
    project's requirements file (of the host's torch build) when it is missing or out of date. False when
    the launch has to wait for it to be committed. Declined, the launch goes
    on to the compiler, which refuses it with the reason."""
    from naavik.launcher.actions.requirements_file import needs_update, plan_requirements
    from naavik.launcher.compile.compiler import declared_on_disk
    from naavik.launcher.config.schema import PROJECT_FILE, code_source

    if profile.env.existing is not None or profile.roots["envs"] is None:
        return True
    try:
        mission = yaml.safe_load(manifest_data if manifest_data is not None else
                                 (repository.read_working_tree(manifest_path) or b""))
    except (yaml.YAMLError, UnicodeDecodeError):
        return True
    if not isinstance(mission, dict) or mission.get("project_file") != PROJECT_FILE or "python_packages" in mission:
        return True                                  # the mission's own, or no project's: not made here
    try:
        build = profile.env.torch_build
        reason = needs_update(repository.root, build)
    except HpcError:
        return True                                  # compiling says what is wrong with the project file
    declared = declared_on_disk(repository, manifest_path, manifest_data)
    commits = code_source(profile, declared).mode != "snapshot"
    if reason is None or (commits and declared is not None and declared.ref != "HEAD"):
        return True
    print(f"host '{profile.name}' builds its environment, and {reason}")
    if not _asked("Make it from pyproject.toml now? [y/N] "):
        return True
    builds = () if build is None else (build,)
    if _written(plan_requirements(repository.root, _REPORT, torch_builds=builds)) and commits:
        print("this launch runs the commit: commit what was written, then launch again")
        return False
    return True


def _migrate_settings(args) -> int:
    """`naavik migrate-settings`: see `actions/migration.py`. Its exit status
    is 1 while something is left to choose."""
    from naavik.launcher.actions.migration import plan_migration

    choices = {}
    for item in args.choose:
        identity, separator, value = item.partition("=")
        if not separator or identity in choices:
            raise HpcError(f"--choose takes ID=VALUE, once for each ID; got {item!r}")
        try:
            choices[identity] = yaml.safe_load(value)
        except yaml.YAMLError as error:
            raise HpcError(f"--choose {identity}: {value!r} is not YAML: {error}") from None
    hosts_path = Path(os.path.realpath((args.profiles or hosts_file_path(_REPORT)).expanduser()))
    try:
        root = GitRepository(Path.cwd()).root
    except HpcError:
        root = None
        print("not in a git repository: only the hosts file is migrated")
    migration = plan_migration(hosts_path if hosts_path.exists() else None, root, choices)
    for plan in migration.plans:
        print(f"# {plan.file}\n{plan.diff}")
    for note in migration.notes:
        print(f"note: {note}")
    if args.write:
        for plan in migration.plans:
            plan.save()
            print(f"wrote {plan.file}")
    elif migration.plans:
        print("nothing was written; --write writes it")
    for item in migration.pending:
        print(f"left to choose: {item.id}: {item.why}")
        for value, effect in item.choices:
            print(f"  --choose '{item.id}={value}': {effect}")
    if not migration.plans and not migration.pending:
        print("the settings are in their current form")
    return 1 if migration.pending else 0


def _confirmed(question: str, yes: bool) -> bool:
    """`--yes`, or the user's answer; never asks without a terminal."""
    if yes:
        return True
    if not sys.stdin.isatty():
        print("not asked (no terminal); pass --yes to add it")
        return False
    try:
        return input(question).strip().lower() in ("y", "yes")
    except EOFError:
        return False


def _backup(path: Path) -> Path:
    """A copy of `path` next to it, under the first free `.bak` name."""
    backup = path.with_name(path.name + ".bak")
    number = 1
    while backup.exists():
        backup = path.with_name(f"{path.name}.bak.{number}")
        number += 1
    shutil.copy2(path, backup)
    return backup


def _write_new(path: Path, text: str, *, replace: bool = False) -> None:
    """Write `path` whole (a temporary file renamed into place); never over
    an existing file unless `replace`."""
    if path.exists() and not replace:
        raise HpcError(f"{path} exists; naavik init never overwrites it")
    path.parent.mkdir(parents=True, exist_ok=True)
    temporary = path.with_name(f".{path.name}.naavik-init")
    temporary.write_text(text)
    os.replace(temporary, path)


def _launch_session(args) -> int:
    """`naavik launch --session CONFIG`: CONFIG as a mission of one
    experiment, followed (see the `launch` parser)."""
    if not args.yes and sys.stdin.isatty():
        from naavik.launcher.config.schema import PROJECT_FILE

        repository = GitRepository(Path(args.session).resolve().parent)
        if not _offer_requirements(session_host(Path(args.session), _selection(args), RecordingReporter()),
                                   repository, args.session, f"project_file: {PROJECT_FILE}\n".encode()):
            return 1
    mission, profile = _launch_with_workstation_data(
        lambda fetch_here, report: compile_session_mission(
            Path(args.session), _selection(args), facts_for=WorkstationFacts, report=report,
            overrides=args.override, note=args.note, gpus=args.gpus, walltime=args.walltime,
            fresh_env=args.fresh_env, after=args.after, fetch_here=fetch_here), args.yes)
    status, receipt = _launch(profile, mission, review=_review(args.yes, only_over_limit=True))
    task = mission.plan.tasks[0].name
    if status != 0 or receipt is None or args.detach:
        if status == 0 and receipt is not None:
            print(f"follow: naavik logs {receipt.data['batch_id']} {task} --follow")
        return status
    return _follow(receipt.path, receipt.data, task)


#: `naavik run`'s mission-only options: the attribute each lands in.
_MISSION_ONLY = ("gpus", "walltime", "detach", "host", "hosts_file", "yes", "fresh_env")


def _run(args) -> int:
    """`naavik run`: the session of a session file, run by the engine here,
    in this process: one run, recorded in the run registry; no mission."""
    import json

    from naavik.config_files import (
        ConfigFileError,
        SessionsListWarning,
        check_no_interpolation,
        load_session,
        unescape,
    )
    from naavik.engine import Configurator, TrainingEngine
    from naavik.config_files import address as addresses
    from naavik.launcher.services import quick_run

    given = [f"--{name.replace('_', '-')}" for name in _MISSION_ONLY
             if getattr(args, f"mission_{name}") is not None]
    if given:
        raise HpcError(f"naavik run runs the session here, as one run; {', '.join(given)} "
                       "belong to a mission: use naavik launch --session CONFIG")
    resuming = args.resume_session or args.resume_session_from_checkpoint
    if resuming and args.config:
        raise HpcError("naavik run takes CONFIG or --resume-session / "
                       "--resume-session-from-checkpoint, not both: a session's "
                       "checkpoint holds its config")
    if not resuming and not args.config:
        raise HpcError("naavik run needs CONFIG, --resume-session SESSION_DIR, or "
                       "--resume-session-from-checkpoint CHECKPOINT")
    # As `python -m` does: your packages import from the current directory
    # (spawned workers inherit the path).
    here = os.getcwd()
    if here not in sys.path:
        sys.path.insert(0, here)
    print(f"python path: {here} first (the current directory, as python -m)", flush=True)
    options = ["--debug"] if args.debug else []
    if args.note:
        os.environ["NAAVIK_RUN_CONTEXT"] = json.dumps({"note": args.note})
    if resuming:
        flag = ("--resume-session" if args.resume_session
                else "--resume-session-from-checkpoint")
        argv = [flag, resuming, *options]
        if args.override:
            argv += ["--override", *args.override]
        configurator = Configurator(argv)
    else:
        path = args.config
        try:
            loaded = load_session(path)
        except ConfigFileError as error:
            raise HpcError(_run_config_problem(error, path)) from None
        if loaded.wrapped:
            warnings.warn(SessionsListWarning(loaded.unwrap_advice(path)), stacklevel=1)
        session = loaded.session
        for text in args.override:
            item = quick_run.parse_override(text)
            address, problems = addresses.parse_address(item, f"--override {text!r}")
            problem = (problems[0] if problems else
                       addresses.check_target(address, session, owned=()))
            if problem:
                raise HpcError(f"--override {text!r}: {problem}")
            try:
                session = addresses.write(session, address, item["value"])
            except ValueError as error:
                raise HpcError(f"--override {text!r}: {error}") from None
        try:
            check_no_interpolation(session, f"{path} with --override")
        except ConfigFileError as error:
            raise HpcError(_run_config_problem(error, path)) from None
        configurator = Configurator(options, session=(unescape(session), loaded.sources))
    with TrainingEngine(configurator) as engine:
        sessions = ", ".join(engine.session_dirs)
        print(f"session: {sessions}", flush=True)
        try:
            engine.start_session()
        finally:
            # Again at the end, where it is easy to find: what to resume.
            print(f"session: {sessions} (to continue it: naavik run --resume-session "
                  f"{sessions})", flush=True)
    return 0


def _run_config_problem(error: Exception, path: str) -> str:
    """Why `naavik run` cannot use the config at `path`, and for path
    placeholders, what can."""
    from naavik.config_files import UnfilledPathError

    if not isinstance(error, UnfilledPathError):
        return str(error)
    return (f"{error}. naavik run uses no host's paths; launch it on a host that defines "
            f"{', '.join(error.names)}: naavik launch --session {path} --host HOST")


def _follow(receipt_path, receipt: dict, task: str) -> int:
    """Follow `task` of a launched mission to its end (see services.follow)."""
    def cancel():
        _cancel(argparse.Namespace(batch_id=str(receipt_path), receipts=None, profile=None,
                                    profiles=None, task=[task], yes=True))

    def write(chunk: bytes):
        sys.stdout.write(chunk.decode(errors="replace"))
        sys.stdout.flush()

    print(f"following {task} (Ctrl-C cancels it)", flush=True)
    outcome = follow_experiment(
        Path(receipt_path), receipt, task, write=write, cancel=cancel, report=_REPORT,
        say=lambda message: print(message, file=sys.stderr, flush=True))
    if outcome.state is None:
        print(f"follow again: naavik logs {receipt['batch_id']} {task} --follow")
    else:
        print(f"{task}: {outcome.state}")
    return outcome.status


def _cancel(args) -> int:
    plan = prepare_cancel(args.batch_id, receipts_dir=args.receipts, selection=_selection(args),
                          report=_REPORT, experiments=args.task)
    for note in plan.skipped:
        print(f"skip {note}")
    if not plan.chosen:
        print(f"nothing to cancel in {plan.receipt['batch_id']}")
        return 0
    print(f"cancel in {plan.receipt['batch_id']} on {plan.host}:")
    for item in plan.chosen:
        print(f"  {item.label:<30} job {item.job_ref}")
    if not args.yes:
        if not sys.stdin.isatty():
            print("error: not interactive; pass --yes to cancel", file=sys.stderr)
            return 1
        if input("Cancel? [y/N] ").strip().lower() not in ("y", "yes"):
            print("not cancelled")
            return 1
    outcomes = cancel_jobs(plan, report=_REPORT)
    for outcome in outcomes:
        print(f"{'cancelled' if outcome.ok else 'could not cancel'} {outcome.item.label}: "
              f"{outcome.detail}")
    return 1 if any(not outcome.ok for outcome in outcomes) else 0


def _logs(args) -> int:
    log = experiment_log(args.batch_id, args.task, receipts_dir=args.receipts,
                         selection=_selection(args), report=_REPORT, attempt=args.attempt)
    if args.follow:
        try:
            return log.executor.stream(["tail", "-n", "+1", "-F", log.path])
        except KeyboardInterrupt:
            return 0                     # stops following; the task goes on
    result = log.executor.run(["cat", log.path])
    if result.status != 0:
        raise HpcError(f"no log at {log.host}:{log.path} yet ({result.stderr.strip()})")
    sys.stdout.write(result.stdout)
    return 0


def _hosts(args) -> int:
    import dataclasses

    from naavik.launcher.actions.hosts import host_usage, list_hosts

    if args.host is None:
        entries = list_hosts(HostSelection(args.profiles, None), _REPORT)
        if args.json:
            print(json.dumps([dataclasses.asdict(entry) for entry in entries], indent=2))
            return 0
        for entry in entries:
            print(f"{entry.name}\t{entry.problem}" if entry.problem else
                  f"{entry.name}\t{entry.transport}\t{entry.scheduler}")
        return 0
    usage = host_usage(HostSelection(args.profiles, args.host), _REPORT, receipts_dir=args.receipts)
    if args.json:
        print(json.dumps(dataclasses.asdict(usage), indent=2))
        return 0
    print(_usage_text(usage))
    return 0


def checkpoints_json(listed) -> dict:
    """`actions.experiments.MissionCheckpoints` as `naavik checkpoints --json` prints it."""
    return {"mission": listed.mission, "where": listed.where, "experiments": [
        {"experiment": item.experiment, "variant": list(item.variant), "checkpoints": [
            checkpoint._asdict() for checkpoint in item.checkpoints],
         "settings": item.settings}
        for item in listed.experiments]}


def _checkpoints(args) -> int:
    from naavik.launcher.actions.experiments import fetch_destination, mission_checkpoints

    # `--fetched-copy` without a folder: where the project keeps its fetched launches.
    fetched = fetch_destination(Path(".")) if args.fetched == "" else args.fetched
    listed = mission_checkpoints(args.batch_id, receipts_dir=args.receipts, selection=_selection(args),
                                 report=_REPORT, experiments=args.experiments, fetched=fetched)
    if args.json:
        print(json.dumps(checkpoints_json(listed), indent=2))
        return 0
    print(f"{listed.mission} {listed.where}")
    for item in listed.experiments:
        varied = ", ".join(f"{_address_text(entry.get('address'))}={entry.get('value')}" for entry in item.variant)
        print(f"{item.experiment}{f'  ({varied})' if varied else ''}: "
              f"{len(item.checkpoints)} checkpoint{'' if len(item.checkpoints) == 1 else 's'}")
        for checkpoint in item.checkpoints:
            of = f"/{checkpoint.total_iterations}" if checkpoint.total_iterations is not None else ""
            iteration = "?" if checkpoint.iteration is None else checkpoint.iteration
            print(f"  {iteration}{of}  {checkpoint.created_at or '-'}  {checkpoint.path}")
    return 0


def gpu_hours_json(found) -> dict:
    """A `MissionGpuHours` as `naavik gpu-hours --json` prints it."""
    return {"mission": found.mission, "gpu_hours": found.gpu_hours, "registry": found.registry,
            "experiments_with_runs": found.experiments_with_runs, "experiment_count": found.experiment_count,
            "runs": [{"run_id": item.run_id, "experiment": item.experiment, "attempt": item.attempt,
                      "gpus": item.gpus, "state": item.state, "gpu_hours": item.gpu_hours,
                      "open_ended": item.open_ended} for item in found.runs]}


def _gpu_hours(args) -> int:
    from naavik.launcher.actions.experiments import mission_gpu_hours

    found = mission_gpu_hours(args.batch_id, receipts_dir=args.receipts, report=_REPORT)
    if args.json:
        print(json.dumps(gpu_hours_json(found), indent=2))
        return 0
    of = f" of {found.experiment_count}" if found.experiment_count is not None else ""
    print(f"{found.mission}: {found.gpu_hours:.2f} GPU-hours, from the runs of "
          f"{found.experiments_with_runs}{of} experiments in {found.registry}")
    for item in found.runs:
        hours = "?" if item.gpu_hours is None else f"{item.gpu_hours:.2f}"
        mark = f" (so far: {item.state})" if item.open_ended else ""
        print(f"  {item.experiment}  attempt {item.attempt}  {item.gpus} GPU{'' if item.gpus == 1 else 's'}  "
              f"{hours} GPU-hours{mark}  {item.run_id}")
    if found.experiment_count is not None and found.experiments_with_runs < found.experiment_count:
        print(f"{found.experiment_count - found.experiments_with_runs} experiments have no run here; "
              "`naavik runs sync` brings those an earlier naavik recorded on a host")
    return 0


def disk_use_json(found) -> dict:
    """A `MissionDiskUse` as `naavik disk-use --json` prints it."""
    return {"mission": found.mission, "host": found.host, "batch_dir": found.batch_dir, "kib": found.kib,
            "problem": found.problem,
            "experiments": [{"experiment": item.experiment, "kib": item.kib} for item in found.experiments]}


def _disk_use(args) -> int:
    from naavik.launcher.actions.experiments import mission_disk_use

    found = mission_disk_use(args.batch_id, receipts_dir=args.receipts, selection=_selection(args),
                             report=_REPORT)
    if args.json:
        print(json.dumps(disk_use_json(found), indent=2))
        return 0 if found.problem is None else 1
    if found.problem is not None:
        print(f"error: {found.problem}", file=sys.stderr)
        return 1
    print(f"{found.mission}: {_size((found.kib or 0) * 1024)} in {found.batch_dir} on {found.host}")
    for item in found.experiments:
        print(f"  {_size(item.kib * 1024):>10}  {item.experiment}")
    return 0


def failures_json(found) -> dict:
    """A `MissionFailures` as `naavik failures --json` prints it."""
    return {"mission": found.mission, "problem": found.problem, "groups": [
        {"signature": group.signature, "experiments": [
            {"experiment": item.experiment, "attempt": item.attempt, "state": item.state,
             "detail": item.detail, "error": item.error} for item in group.experiments]}
        for group in found.groups]}


def _failures(args) -> int:
    from naavik.launcher.actions.experiments import mission_failures

    found = mission_failures(args.batch_id, receipts_dir=args.receipts, selection=_selection(args),
                             report=_REPORT)
    if args.json:
        print(json.dumps(failures_json(found), indent=2))
        return 0
    if found.problem:
        raise HpcError(found.problem)
    if not found.groups:
        print(f"{found.mission}: no experiment failed")
        return 0
    for group in found.groups:
        count = len(group.experiments)
        print(f"{count} experiment{'' if count == 1 else 's'}: {group.signature}")
        for item in group.experiments:
            # The detail of one with an error is that error's line, the signature already.
            detail = f"  {item.detail}" if item.detail and not item.error else ""
            print(f"  {item.experiment}  {item.state}{detail}")
    return 0


def annotations_json(item) -> dict:
    """An `Annotations` as `naavik annotations --json` prints it."""
    return {"target": item.target, "starred": item.starred, "tags": list(item.tags),
            "note": item.note, "changed": item.changed}


def _annotation_line(item) -> str:
    target = item.target.get("run") or " ".join(filter(None, (item.target.get("mission"),
                                                              item.target.get("experiment"))))
    marks = (["*"] if item.starred else []) + [f"#{tag}" for tag in item.tags]
    note = f"  {item.note!r}" if item.note else ""
    return f"{target}  {' '.join(marks) or '-'}{note}"


def _annotate(args) -> int:
    from naavik.launcher.actions.annotations import annotate, target_of
    from naavik.runs.ids import is_run_id

    if is_run_id(args.target) and args.experiment is None:
        target = target_of(run=args.target)
    else:
        target = target_of(mission=args.target, experiment=args.experiment)
    kind, value, present = args.change
    now = annotate(target, kind, value, present=present)
    print(json.dumps(annotations_json(now), indent=2) if args.json else _annotation_line(now))
    return 0


def _annotations(args) -> int:
    from naavik.launcher.actions.annotations import annotated

    listed = annotated(starred=args.starred, tag=args.tag)
    if args.json:
        print(json.dumps([annotations_json(item) for item in listed], indent=2))
    else:
        for item in listed:
            print(_annotation_line(item))
    return 0


def _address_text(address) -> str:
    from naavik.config_files import address as addresses

    if not isinstance(address, dict):
        return str(address)
    parsed, problems = addresses.parse_address(address, "variant")
    return parsed.describe() if parsed is not None and not problems else str(address)


def _usage_text(usage) -> str:
    """A host's usage as the terminal shows it."""
    def memory(gpu):
        if gpu.memory_used_mib is None or gpu.memory_total_mib is None:
            return "memory ?"
        return f"{gpu.memory_used_mib}/{gpu.memory_total_mib} MiB"

    def held(gpu):
        if gpu.held_by:
            what = gpu.experiment or gpu.mission or gpu.held_by
            return f"{what} ({gpu.held_by})" if what != gpu.held_by else what
        return "busy outside naavik" if gpu.busy_outside else "free"

    lines = [f"{usage.host} ({usage.scheduler})"]
    if usage.gpus is not None:
        pool = "all" if usage.gpu_pool is None else ", ".join(str(i) for i in usage.gpu_pool)
        limit = "" if usage.gpu_limit is None else f"; at most {usage.gpu_limit} at once"
        lines.append(f"GPUs (pool: {pool}{limit}):")
        for gpu in usage.gpus:
            outside = "" if gpu.in_pool else " (not in the pool)"
            lines.append(f"  {gpu.index}  {memory(gpu)}  {held(gpu)}{outside}")
    if usage.gpu_problem:
        lines.append(f"GPUs cannot be read: {usage.gpu_problem}")
    lines.append(f"your jobs ({len(usage.jobs)}):" if usage.jobs else "your jobs: none queued or running")
    for job in usage.jobs:
        what = " ".join(part for part in (job.mission, job.experiment or job.node) if part) or (job.name or "")
        why = f"  -- {job.waiting}" if job.waiting else ""
        lines.append(f"  {job.job}  {job.state}  {what}{why}")
    return "\n".join(lines)


def _events(args) -> int:
    from naavik import events
    from naavik.session.session_events import session_event_store

    if args.task is None:
        if not Path(args.target).is_dir():
            raise HpcError(f"{args.target} is not a session directory; to read an "
                           f"experiment's events give MISSION EXPERIMENT")
        store = session_event_store(Path(args.target))
    else:
        store = experiment_events(args.target, args.task, receipts_dir=args.receipts,
                                  selection=_selection(args), report=_REPORT).store
    def show(event) -> None:
        if not args.types or any(fnmatch.fnmatchcase(event.type, type_) for type_ in args.types):
            print(json.dumps(event.as_json(), separators=(",", ":")), flush=True)

    reader = events.EventReader(store)
    if not args.follow:
        cursor, types = None, events.whole_type_names(args.types)
        while (result := reader.read(cursor, types=types)).events:
            for event in result.events:
                show(event)
            cursor = result.cursor
        return 0
    following = reader.subscribe(show)         # to the session's end (writer.closed)
    try:
        while not following.join(0.5):
            pass
    except KeyboardInterrupt:
        following.close()                      # stops following; the session goes on
    return 0


def _fetch(args) -> int:
    from naavik.launcher.services import fetch as fetching

    plan = prepare_fetch(
        args.batch_id, receipts_dir=args.receipts, selection=_selection(args), report=_REPORT,
        experiments=args.task, state=args.state, checkpoints=args.checkpoints,
        include=args.include, logs=not args.no_logs, destination=args.dest)
    receipt = plan.receipt
    if plan.results_here is not None:
        print(f"{receipt['batch_id']} ran on this machine; its results are in "
              f"{plan.results_here} (pass --dest to copy them elsewhere)")
        return 0
    print(f"fetch {receipt['batch_id']}: {len(plan.tasks)} experiment(s) from {plan.host} "
          f"into {plan.local_root}")
    for task in plan.tasks:
        checkpoint = (", ".join(f"iteration {it}" for _, it in task.checkpoints)
                      if task.checkpoints else "no checkpoint")
        print(f"  {task.task:<30} {task.state:<24} {checkpoint}")
    print(f"{len(plan.files)} file(s), {_size(plan.total_bytes)}; already here: {plan.present} "
          f"file(s), {_size(plan.present_bytes)}")
    if args.dry_run:
        return 0
    to_fetch = plan.bytes_to_fetch
    if to_fetch > fetching.CONFIRM_BYTES and not args.yes:
        if not sys.stdin.isatty():
            print(f"error: {_size(to_fetch)} to download; pass --yes to confirm", file=sys.stderr)
            return 1
        if input(f"Download {_size(to_fetch)}? [y/N] ").strip().lower() not in ("y", "yes"):
            print("not fetched")
            return 1
    result = fetch_sessions(plan, report=_REPORT)
    summary, verified, bad = result.summary, result.verified, result.bad_checkpoints
    print(f"fetched {summary.fetched} of {summary.files} file(s) ({_size(summary.bytes)}); "
          f"{summary.files - summary.fetched} were already here")
    if verified:
        print(f"checkpoints: {len(verified) - bad} verified" + (f", {bad} with problems" if bad else ""))
    print(f"results: {plan.local_root}  (index: {result.index})")
    print(f"view: tensorboard --logdir {plan.local_root / 'tasks'}")
    return 1 if bad else 0


def _probe_python(profile) -> int:
    from naavik.launcher.compile.compiler import (
        SET_VARIABLES,
        UNSET_VARIABLES,
        bootstrap_interpreter,
    )
    from naavik.launcher.compile.plan import ExecutionContext
    from naavik.launcher.services.artifacts import identity_block, probe_identity

    if profile.env.python_source != "site":
        raise HpcError("show-site-interpreter reports the host's own Python (base_python: {on_host: ...}); uv and conda "
                       "identities come from python_packages.python_version")
    interpreter, _ = bootstrap_interpreter(profile.env, None, ".")
    context = ExecutionContext(
        phase="setup", interpreter=interpreter, environment=None, working_directory=".",
        pythonpath=(), set_variables=SET_VARIABLES, unset_variables=UNSET_VARIABLES,
        hooks=tuple(profile.hooks["common"]) + tuple(profile.hooks["setup"]),
    )
    print(identity_block(probe_identity(_cluster(profile)["executor"], context)))
    return 0


def main(argv: list[str] | None = None, prog: str | None = None) -> int:
    """`prog`: the name shown in usage lines (`naavik` passes its own)."""
    args = (_parser(prog) if prog else _parser()).parse_args(argv)
    # Dispatch on one name whichever was typed (`submit` is `launch`).
    if args.command == "missions":
        _REPORT.warning(MISSIONS_COMMAND_NOTICE)
    args.command = COMMAND_ALIASES.get(args.command, args.command)
    try:
        if args.command == "launches":
            return _batches(args)
        if args.command == "status":
            return _status(args)
        if args.command in ("resume", "extend"):
            return _resume(args)
        if args.command == "fetch":
            return _fetch(args)
        if args.command == "cancel":
            return _cancel(args)
        if args.command == "logs":
            return _logs(args)
        if args.command == "events":
            return _events(args)
        if args.command == "checkpoints":
            return _checkpoints(args)
        if args.command == "disk-use":
            return _disk_use(args)
        if args.command == "gpu-hours":
            return _gpu_hours(args)
        if args.command == "failures":
            return _failures(args)
        if args.command == "annotate":
            return _annotate(args)
        if args.command == "annotations":
            return _annotations(args)
        if args.command == "hosts":
            return _hosts(args)
        if args.command == "run":
            return _run(args)
        if args.command == "launch" and args.session is not None:
            if args.batch is not None:
                raise HpcError("naavik launch takes MISSION_FILE or --session CONFIG, not both")
            if args.job or args.recipe:
                raise HpcError("--job and --recipe choose from a mission file; --session "
                               "launches one experiment")
            return _launch_session(args)
        if args.command == "launch" and args.batch is None:
            raise HpcError("naavik launch needs MISSION_FILE or --session CONFIG")
        if args.command == "launch" and args.after:
            raise HpcError("--after is for --session; a mission file says what it runs after "
                           "as its top-level `after:` list")
        if args.command == "init":
            return _init(args)
        if args.command == "update-requirements":
            return _update_requirements(args)
        if args.command == "migrate-settings":
            return _migrate_settings(args)
        profile = _profile(args)
        if args.command == "show-site-interpreter":
            from naavik.launcher.ports.targets import target_of_profile

            _require_tools(*target_of_profile(profile).tools(transfer=False))
        if args.command == "show-site-interpreter":
            return _probe_python(profile)
        if args.command == "launch":
            return _submit(args, profile)
        compiled = _compile(args, profile).compiled
    except HpcError as error:  # includes PlanError, with every problem
        print(f"error: {error}", file=sys.stderr)
        if isinstance(error, TransportError):
            print(f"hint: {SSH_HINT.format(host=error.host)}", file=sys.stderr)
        return 2
    plan = compiled.plan
    for note in plan.notes:
        print(f"note: {note}")
    if args.command == "validate":
        print(f"ok: {len(plan.tasks)} experiment(s) in {sum(n.kind == 'task_set' for n in plan.nodes)} "
              f"job(s); commit {plan.sha[:12]}; environment "
              f"{plan.environment['key'] or plan.environment['location']}")
        if args.suggest_data and compiled.suggestions:
            print(yaml.safe_dump({"data_sources": compiled.suggestions}, sort_keys=False))
        if args.preview_data_migration:
            if compiled.data_migration is None:
                print("This mission has no legacy data rules to migrate on the selected host.")
            else:
                print(yaml.safe_dump({"data_migration": compiled.data_migration}, sort_keys=False))
        if args.check_uploads:
            try:
                checked = check_upload_sources(plan, check_upload_source, _REPORT)
            except HpcError as error:
                print(f"error: {error}", file=sys.stderr)
                return 2
            for artifact in checked.artifacts:
                if artifact.kind == "upload":
                    print(f"upload {artifact.source}: {artifact.details['local']} -> {artifact.location} "
                          f"({_size(artifact.details.get('size'))}, content key {artifact.key})")
        return 0
    from naavik.launcher.compile.render import write_plan

    try:
        written = write_plan(plan, compiled.manifest.raw, args.output)
    except HpcError as error:
        print(f"error: {error}", file=sys.stderr)
        return 2
    print(f"wrote {len(written)} file(s) to {args.output} (preview of {plan.batch_id})")
    return 0


if __name__ == "__main__":
    sys.exit(main())
