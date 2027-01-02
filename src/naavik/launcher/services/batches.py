"""`batches`: every batch you submitted, past and present.

The local receipts (one per `submit`, see `receipt.py`) are the list; they
need no connection. `--live` adds what each batch is doing now, with one SSH
connection per cluster, every cluster at once: one scheduler query for all
your jobs and one remote command for every batch's records and task tables
(`status.fetch_batches`). What it finds is kept (`launch_states`), so a batch
whose state is final is not asked about again.
`--remote` also lists batches whose receipts are only on the cluster
(submitted from another machine), from `<roots.batches>/*/receipt.json`.
Nothing else is written.
"""

from __future__ import annotations

import functools
import json
import os
import re
from concurrent.futures import ThreadPoolExecutor
from dataclasses import dataclass, field
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import TYPE_CHECKING, Iterable

from naavik.launcher.ports.targets import Target, target_of_receipt
from naavik.launcher.scheduler import LEGACY_SCHEDULER
from naavik.launcher.services import launch_states
from naavik.launcher.services.mission_lock import last_launch_line, launch_state
from naavik.launcher.services.receipt import SUBMITTING
if TYPE_CHECKING:
    from naavik.config_files.versions import FilesNow
from naavik.launcher.services.status import (
    Row,
    experiment_states,
    fetch_batches,
    missing_files,
    receipt_problem,
    format_rows,
    has_active_jobs,
    is_task,
    launch_notice,
    launch_text,
    mission_state,
    summarize,
    task_rows,
    unsubmitted_state,
)

_AGE = re.compile(r"\A(\d+)([mhdw])\Z")
_AGE_UNITS = {"m": "minutes", "h": "hours", "d": "days", "w": "weeks"}



def receipt_source_missions(receipt: dict) -> list[str]:
    """The missions whose checkpoints a mission's experiments analyse, as its
    receipt records them; none for a training mission, and for a receipt
    written before receipts recorded them (such an analysis mission is not
    known as one)."""
    found = receipt.get("source_missions")
    return [item for item in found if isinstance(item, str)] if isinstance(found, list) else []


def receipt_trained_from(receipt: dict) -> list[str]:
    """The missions whose checkpoints a mission's training experiments start
    from (fine-tuning), as its receipt records them; none when it records none."""
    found = receipt.get("trained_from")
    return [item for item in found if isinstance(item, str)] if isinstance(found, list) else []


@dataclass
class BatchView:
    receipt: dict
    origin: str                      # "local" (a receipt here) or "cluster" (only there)
    now: str | None = None           # live summary (`summarize`)
    rows: list[Row] | None = None    # live per-task rows (`task_rows`)
    problem: str | None = None       # why live state is missing
    unreachable: str | None = None   # the host SSH could not reach, if that is why
    #: How its launch stands when the receipt does not record its end
    #: (`mission_lock.LaunchState`); None otherwise. Not known of one whose
    #: receipt is not here.
    launch: str | None = None
    #: Its receipt here; None when there is none.
    receipt_path: str | None = None
    #: The different values its experiments have at the place a listing was
    #: asked to group by (`session_values`); None when none was asked, or its
    #: receipt records no sessions.
    session_values: list | None = None
    #: When its `rows` were observed (UTC, ISO): now, or its last observation's
    #: time when they come from it (`launch_states`); None without rows.
    observed_at: str | None = None
    #: Its state is final (`launch_states.is_final`): its host is not asked again.
    state_is_final: bool = False
    #: Where launched files are now, shared by the views of one listing
    #: (`config_files.versions.FilesNow`); None: this view reads its own.
    files_now: "FilesNow | None" = field(default=None, repr=False, compare=False)
    #: The launches it is numbered among (`FileLaunches`), shared by the views of one listing; None: not numbered.
    of_file: "FileLaunches | None" = field(default=None, repr=False, compare=False)

    def __post_init__(self) -> None:
        if self.receipt.get("status") != SUBMITTING:
            self.launch = None
        elif self.launch is None:
            self.launch = "unknown"

    @property
    def batch_id(self) -> str:
        return self.receipt.get("batch_id", "?")

    @property
    def created(self) -> datetime | None:
        try:
            return datetime.fromisoformat(self.receipt["created"])
        except (KeyError, TypeError, ValueError):
            return None

    # What a live listing found, typed (None: it was not asked, or cannot be known).

    @property
    def state(self) -> str | None:
        """How it stands (`status.mission_state`); while its launch has not
        recorded its end, known without a live listing."""
        if self.rows is None:
            return None if self.launch is None else unsubmitted_state(self.receipt, self.launch)
        return mission_state(self.receipt, self.rows, self.launch)

    @property
    def active(self) -> bool | None:
        """Whether it is launching, or a job of it is queued or running."""
        if self.launch == "running":
            return True
        jobs = None if self.rows is None else has_active_jobs(self.rows)
        return None if self.launch == "unknown" and not jobs else jobs

    def show(self, observation: "launch_states.Observation") -> None:
        """Show it as `observation` said: its rows (and `now`), when they
        were observed, and the problem asking after them found, unless it
        has one of its own already."""
        if observation.rows is not None:
            self.rows, self.observed_at = observation.rows, observation.observed_at
            self.now = summarize(self.receipt, self.rows, self.launch)
            self.state_is_final = launch_states.is_final(observation, self.receipt)
        if self.problem is None and observation.problem is not None:
            self.problem, self.unreachable = observation.problem, observation.unreachable

    @property
    def launch_notice(self) -> str | None:
        """Where an interrupted launch was and what to do (`status.launch_notice`)."""
        if self.launch not in ("interrupted", "unknown"):
            return None
        last = last_launch_line(self.receipt_path) if self.receipt_path else None
        return launch_notice(self.receipt, self.launch, last)

    @property
    def experiment_states(self) -> dict[str, int] | None:
        """How many of its experiments are in each state."""
        return None if self.rows is None else experiment_states(self.receipt, self.rows)

    # What a receipt records, typed (`status.receipt_problem` checked it).

    @property
    def host(self) -> Target | None:
        """Where it went; None when the receipt does not record it (written
        before receipts did). A receipt whose target cannot be read never
        becomes a view: `status.receipt_problem` lists it as unreadable."""
        return target_of_receipt(self.receipt)

    @property
    def launched_with_host(self) -> str | None:
        """The hosts file's host it was launched with (the receipt's
        `profile`), as `--host` names it; None when the receipt does not
        record one. `host` is the machine that host named then."""
        name = self.receipt.get("profile")
        return name if isinstance(name, str) and name else None

    @property
    def launched_file(self) -> str | None:
        """The file it was launched from, from its repository's root (a
        mission file, or a session file launched as one;
        `config_files.campaigns.launched_file`); None when the receipt does
        not record one."""
        from naavik.config_files.campaigns import launched_file

        return launched_file(self.receipt)

    @property
    def file_now(self) -> str | None:
        """Where the file it was launched from is now, from its
        repository's root: followed through the renames and moves its
        repository's version history recorded since it was launched
        (`config_files.versions.file_now`); None when that file is gone, or
        the receipt records no file or repository."""
        from naavik.config_files.versions import FilesNow

        path, repository = self.launched_file, self.repository
        if path is None or repository is None:
            return None
        if self.files_now is None:
            self.files_now = FilesNow()
        return self.files_now.file_now(repository, path, since=self.created)

    @property
    def listed_file(self) -> str | None:
        """The file it is listed under: where the file it was launched from
        is now (`file_now`), else, that file gone, the path it was launched
        from (`launched_file`)."""
        return self.file_now or self.launched_file

    @property
    def repository(self) -> str | None:
        """The repository it was launched from, resolved; None when the
        receipt does not record one."""
        recorded = self.receipt.get("repository")
        return str(Path(recorded).resolve()) if isinstance(recorded, str) and recorded else None

    @property
    def mission_file_version(self) -> str | None:
        """The version of the file it was launched from, as it ran it
        (`services.mission_file_versions`); None when that is not known."""
        from naavik.launcher.services.mission_file_versions import version_of

        return version_of(self.receipt)

    @property
    def number(self) -> int | None:
        """Its number among the launches of the file it is listed under, 1 the first launched (`FileLaunches`); None
        for one found only on its host, or whose file is not known."""
        return None if self.of_file is None else self.of_file.number(self)

    @property
    def version_number(self) -> int | None:
        """The number of the version of that file it ran (`mission_file_version`), 1 the first launched; None when
        either is not known."""
        return None if self.of_file is None else self.of_file.version_number(self)

    @property
    def one_session_file(self) -> str | None:
        """The session file every experiment of it ran
        (`services.mission_file_versions.one_session_file`); None when they
        ran several, or that is not known."""
        from naavik.launcher.services.mission_file_versions import one_session_file

        return one_session_file(self.receipt)

    @property
    def kind(self) -> str | None:
        """What its experiments run: `analysis` when each runs an analysis
        session, `training` when none does, `mixed` otherwise
        (`services.receipt.launch_kind`); None when that is not known."""
        from naavik.launcher.services.receipt import launch_kind

        return launch_kind(self.receipt)

    @property
    def campaign(self) -> str | None:
        """The campaign of the file it is listed under (`listed_file`;
        `config_files.campaigns.launch_campaign`; None outside campaigns,
        or when that is not known)."""
        from naavik.config_files.campaigns import launch_campaign

        return launch_campaign(self.receipt, file=self.listed_file)

    @property
    def source_missions(self) -> list[str]:
        """The missions whose checkpoints its experiments analyse
        (`receipt_source_missions`)."""
        return receipt_source_missions(self.receipt)

    @property
    def trained_from(self) -> list[str]:
        """The missions whose checkpoints its training experiments start from
        (`receipt_trained_from`)."""
        return receipt_trained_from(self.receipt)

    @property
    def batch_dir(self) -> str | None:
        return self.receipt.get("batch_dir")

    @property
    def description(self) -> str | None:
        return self.receipt.get("description") or None

    @property
    def experiment_count(self) -> int | None:
        return self.receipt.get("task_count")

    @property
    def status(self) -> str:
        return self.receipt.get("status", "?")

    @property
    def error(self) -> str | None:
        return self.receipt.get("error")

    @property
    def submitted_from(self) -> str | None:
        return self.receipt.get("submitted_from")

    @property
    def attempts(self) -> list[dict]:
        """Every `resume` of it: attempt, status, and its experiments."""
        return self.receipt.get("attempts") or []


def parse_age(text: str) -> timedelta:
    """`30m`, `12h`, `7d`, `2w`."""
    match = _AGE.match(text or "")
    if match is None:
        raise ValueError(f"{text!r} is not an age such as 30m, 12h, 7d or 2w")
    return timedelta(**{_AGE_UNITS[match.group(2)]: int(match.group(1))})


def session_values(view: BatchView, address) -> list | None:
    """The different values at `address` (`config_files.address.Address`)
    among the sessions `view`'s receipt recorded of its experiments
    (`receipt.recorded_sessions`), in the order of its experiments; an
    experiment without that place adds none. None when the receipt records
    no sessions."""
    from naavik.config_files.address import is_missing, read
    from naavik.launcher.names import canonical_json
    from naavik.launcher.services.receipt import recorded_sessions

    sessions = recorded_sessions(view.receipt)
    if sessions is None:
        return None
    values: dict[str, object] = {}
    for session in sessions.values():
        value = read(session, address)
        if not is_missing(value):
            values.setdefault(canonical_json(value), value)
    return list(values.values())


def differing_session_paths(views: list[BatchView]) -> list[str]:
    """The places whose value is not the same in every experiment that
    `views`' receipts recorded the session of (`receipt.recorded_sessions`),
    each as the path a listing groups by, sorted. A list whose items no key
    names is one place, as is a key with '.', '[' or ']' and what is under it."""
    from naavik.launcher.names import canonical_json
    from naavik.launcher.services.receipt import recorded_sessions

    values: dict[str, set[str]] = {}
    having: dict[str, int] = {}
    sessions = 0
    for view in views:
        for session in (recorded_sessions(view.receipt) or {}).values():
            sessions += 1
            for path, value in _places(session, ()):
                values.setdefault(path, set()).add(canonical_json(value))
                having[path] = having.get(path, 0) + 1
    # A place whose values differ, or that some sessions do not have.
    return sorted(path for path in values if len(values[path]) > 1 or having[path] < sessions)


def _places(node, path: tuple):
    """Each place under `node` (`differing_session_paths`): its path, and its value."""
    from naavik.config_files.address import Address, selector_of

    if isinstance(node, dict) and node:
        for key, value in node.items():
            if isinstance(key, str) and key and not any(mark in key for mark in ".[]"):
                yield from _places(value, (*path, key))
        return
    if isinstance(node, list) and node and path:
        selectors = [selector_of(node, index) for index in range(len(node))]
        if all(selectors):
            for selector, item in zip(selectors, node):
                yield from _places(item, (*path, selector))
            return
    if path:
        yield Address(None, path).describe(), node


def load_receipts(directory: str) -> list[BatchView]:
    """Every receipt in the local receipts directory, newest first. A file
    that cannot be read is listed as such rather than skipped."""
    from naavik.config_files.versions import FilesNow

    views = []
    if not os.path.isdir(directory):
        return views
    files_now = FilesNow()
    for name in sorted(os.listdir(directory)):
        if not name.endswith(".json") or name.startswith("."):
            continue
        path = os.path.join(directory, name)
        launch = None
        try:
            with open(path) as handle:
                receipt = json.load(handle)
            if isinstance(receipt, dict) and receipt.get("status") == SUBMITTING:
                # Asked, then read again: one that ended meanwhile is seen ended.
                launch = launch_state(path)
                with open(path) as handle:
                    receipt = json.load(handle)
            problem = receipt_problem(receipt)
            if problem:
                raise ValueError(f"not a valid receipt ({problem})")
        except (OSError, ValueError) as error:
            receipt = {"batch_id": name[:-len(".json")], "status": "unreadable receipt",
                       "error": f"{path}: {error}", "nodes": {}}
        views.append(BatchView(receipt, "local", launch=launch, receipt_path=path, files_now=files_now))
    of_file = FileLaunches(views)
    for view in views:
        view.of_file = of_file
    return sort_views(views)


def oldest_first(views: Iterable[BatchView]) -> list[BatchView]:
    """`views` in the order launched (then by id); one whose time is not known counts as launched last."""
    return sorted(views, key=lambda view: (view.created is None, view.created or datetime.min, view.batch_id))


class FileLaunches:
    """Every launch from here, numbered among those of the file it is listed under (`BatchView.listed_file`, in its
    repository), and that file's versions they ran, each in the order first launched: what a launch is called
    (`#3`, of `v2`) wherever it is shown, whichever launches are listed with it."""

    def __init__(self, views: Iterable[BatchView]) -> None:
        self._views = tuple(views)
        self._versions: dict[tuple[str | None, str], dict[str, int]] = {}

    @functools.cached_property
    def _numbers(self) -> dict[str, int]:
        numbers: dict[str, int] = {}
        for members in self._by_file.values():
            numbers.update({view.batch_id: number for number, view in enumerate(members, 1)})
        return numbers

    @functools.cached_property
    def _by_file(self) -> dict[tuple[str | None, str], list[BatchView]]:
        found: dict[tuple[str | None, str], list[BatchView]] = {}
        for view in oldest_first(self._views):
            if view.listed_file is not None:
                found.setdefault((view.repository, view.listed_file), []).append(view)
        return found

    def number(self, view: BatchView) -> int | None:
        return self._numbers.get(view.batch_id)

    def version_number(self, view: BatchView) -> int | None:
        if view.batch_id not in self._numbers:
            return None
        file = (view.repository, view.listed_file)
        if file not in self._versions:          # a version may be looked up in Git: only those of the files asked of
            ran = dict.fromkeys(each.mission_file_version for each in self._by_file[file])
            ran.pop(None, None)
            self._versions[file] = {version: number for number, version in enumerate(ran, 1)}
        return self._versions[file].get(view.mission_file_version)


def sort_views(views: list[BatchView]) -> list[BatchView]:
    oldest = datetime.min.replace(tzinfo=timezone.utc)
    return sorted(views, key=lambda view: view.created or oldest, reverse=True)


@dataclass(frozen=True)
class LaunchedFileSummary:
    """A file launches were made from (a mission file, or a session file
    launched by itself), and its launches in short."""

    #: From the repository's root (`BatchView.listed_file`: where the file
    #: is now, or the path launched from when it is gone).
    path: str
    launch_count: int
    #: The newest launch made from it.
    newest: BatchView


def launched_files(views: list[BatchView]) -> list[LaunchedFileSummary]:
    """Every file `views` were launched from, under where it is now
    (`BatchView.listed_file`), the one launched from last first; launches
    whose receipt records no file are left out."""
    by_file: dict[str, list[BatchView]] = {}
    for view in sort_views(views):
        if view.listed_file is not None:
            by_file.setdefault(view.listed_file, []).append(view)
    return [LaunchedFileSummary(path, len(launches), launches[0]) for path, launches in by_file.items()]


def remote_receipts(executor, batches_root: str) -> list[dict]:
    """The receipts mirrored in each batch directory under `batches_root`."""
    script = ('for f in "$1"/*/receipt.json; do [ -f "$f" ] && { tr -d "\\n" < "$f"; echo; }; '
              'done; true')
    result = executor.run(["sh", "-c", script, "sh", batches_root])
    receipts = []
    for line in result.stdout.splitlines():
        try:
            receipt = json.loads(line)
        except ValueError:
            continue
        if receipt_problem(receipt) is None:
            receipts.append(receipt)
    return receipts


def select(views: list[BatchView], *, since: timedelta | None = None, name: str | None = None,
           active: bool = False, limit: int | None = None,
           now: datetime | None = None, campaign: str | None = None,
           analysing: str | None = None, launched_file: str | None = None,
           repository: str | os.PathLike | None = None, trained_from: str | None = None) -> list[BatchView]:
    """Filter: submitted within `since`; batch name containing `name`;
    launched from the campaign `campaign` (`BatchView.campaign`); launched
    from the repository `repository` (`BatchView.repository`); launched
    from the file now at `launched_file` (`BatchView.listed_file`: followed
    through renames and moves; a path from the repository's root: give
    `repository` too, as the same path names another file in another
    repository); analysing
    the checkpoints of the mission `analysing` (`BatchView.source_missions`);
    trained from the checkpoints of the mission `trained_from` (`BatchView.trained_from`); only
    batches launching or with queued or running tasks (`active`, needs live state);
    the newest `limit`."""
    now = now or datetime.now(timezone.utc)
    within = str(Path(repository).resolve()) if repository is not None else None
    chosen = []
    for view in views:
        if within is not None and view.repository != within:
            continue
        if since is not None and (view.created is None or now - view.created > since):
            continue
        if name and name not in view.batch_id:
            continue
        if campaign is not None and view.campaign != campaign:
            continue
        if analysing is not None and analysing not in view.source_missions:
            continue
        if trained_from is not None and trained_from not in view.trained_from:
            continue
        if launched_file is not None and view.listed_file != launched_file:
            continue
        if active and not view.active:
            continue
        chosen.append(view)
    return chosen[:limit] if limit else chosen


def add_live_state(views: list[BatchView], connect, fallback=None) -> None:
    """Fill `now` and `rows` of every view, or `problem` when its state cannot
    be known, asking each host (`observe_host`, every host at once) about its
    launches whose state is not final (`hosts_to_ask`); each observation made
    is kept. `connect(target, scheduler)` returns (executor, function
    returning all of the user's job states), for a `Target`."""
    by_host = hosts_to_ask(views, fallback)
    if len(by_host) <= 1:
        for (host, scheduler), members in by_host.items():
            observe_host(host, scheduler, members, connect)
        return
    # One host's slowness (a login, a timeout) does not delay another's launches.
    with ThreadPoolExecutor(max_workers=len(by_host), thread_name_prefix="observe-host") as pool:
        for done in [pool.submit(observe_host, host, scheduler, members, connect)
                     for (host, scheduler), members in by_host.items()]:
            done.result()


def hosts_to_ask(views: list[BatchView], fallback=None) -> dict[tuple, list[BatchView]]:
    """The launches of `views` to ask their hosts about, by (host, scheduler):
    those whose state is not final. A final one is shown as last observed
    (`launch_states`); an unreadable receipt, or one that does not record its
    host (written before receipts did) when there is no `fallback()` host,
    gets its `problem`. `fallback()`, called at most once and only if such a
    receipt is listed, returns (target, scheduler) or raises with the reason
    it cannot."""
    resolved: dict = {}

    def fallback_cluster():
        if "value" not in resolved:
            try:
                resolved["value"] = fallback() if fallback else None
                resolved["error"] = None if resolved["value"] else "no host was given"
            except Exception as error:   # reported on the receipts that needed it
                resolved["value"], resolved["error"] = None, str(error)
        return resolved["value"], resolved["error"]

    by_host: dict[tuple, list[BatchView]] = {}
    for view in views:
        if view.receipt.get("status") == "unreadable receipt":
            view.problem = view.receipt.get("error")
            continue
        if view.receipt_path is not None:
            observation = launch_states.last_observation(view.receipt_path)
            if launch_states.is_final(observation, view.receipt):
                view.show(observation)
                continue
        target = target_of_receipt(view.receipt)
        if target is not None:
            host = (target, view.receipt.get("scheduler") or LEGACY_SCHEDULER)
        else:
            host, error = fallback_cluster()
            if host is None:
                view.problem = ("this receipt predates receipts recording their cluster, so the "
                                f"host is needed ({error}); pass --host")
                continue
        by_host.setdefault(host, []).append(view)
    return by_host


def observe_host(host: Target, scheduler: str, views: list[BatchView], connect) -> bool:
    """Ask `host` how its launches `views` stand: one scheduler query for all
    of the user's jobs, one command reading every launch's records; fill each
    view's `rows` and `now`, or its `problem`, and keep what was found
    (`launch_states.record_observation`) for those with a receipt here.
    Whether the host could be read."""
    try:
        executor, job_states = connect(host, scheduler)
        live = job_states() if job_states else {}
        files = fetch_batches(executor, [view.receipt["batch_dir"] for view in views])
    except Exception as error:  # reported on each affected batch
        from naavik.launcher.ports.ssh import TransportError

        reason = (error.reason if isinstance(error, TransportError)
                  else f"{type(error).__name__}: {error}")
        for view in views:
            view.problem = f"cannot read {host}: {reason}"
            view.unreachable = str(host) if isinstance(error, TransportError) else None
            _keep(view)
            # What it was when last observed, said as such (`observed_at`).
            if view.receipt_path is not None:
                observation = launch_states.last_observation(view.receipt_path)
                if observation is not None:
                    view.show(observation)
        return False
    for view in views:
        receipt = view.receipt
        try:
            found = files.get(receipt["batch_dir"])
            problem = missing_files(receipt, found)
            if problem:
                refs = [node["job_ref"] for node in receipt["nodes"].values() if node.get("job_ref")]
                queued = any(element == ref or element.startswith(f"{ref}_")
                             for ref in refs for element in live)
                view.problem = f"{problem} on {host}" + (
                    "; its jobs are still in the queue" if queued else "")
            else:
                view.rows = task_rows(receipt, found, live)
                view.now = summarize(receipt, view.rows, view.launch)
        except Exception as error:  # one bad batch does not hide the others
            view.rows, view.now = None, None
            view.problem = f"cannot summarize: {type(error).__name__}: {error}"
        view.observed_at = datetime.now(timezone.utc).isoformat()
        _keep(view)
        view.state_is_final = launch_states.now_final(view.receipt_path, receipt, view.rows)
    return True


def _keep(view: BatchView) -> None:
    """Keep what asking its host found of `view`."""
    launch_states.keep_observation(view.receipt_path, view.receipt, rows=view.rows,
                                   problem=view.problem, unreachable=view.unreachable)


def fill_last_observations(views: list[BatchView]) -> None:
    """Show each view with a receipt here as its last observation said
    (asking no host): `rows`, `now` and when it was observed, and the problem
    the asking after found, if it found one."""
    for view in views:
        if view.receipt_path is not None and view.rows is None and view.problem is None:
            observation = launch_states.last_observation(view.receipt_path)
            if observation is not None:
                view.show(observation)


# Output ---------------------------------------------------------------------------


def _now_text(view: BatchView) -> str:
    """The `now` column: what it is doing, or what it was when last observed
    and why it is not known now."""
    if view.now and view.problem:
        observed = (datetime.fromisoformat(view.observed_at).astimezone().strftime("%Y-%m-%d %H:%M")
                    if view.observed_at else "?")
        return f"{view.now} (as observed at {observed}; now {view.problem})"
    return view.now if view.now else f"? ({view.problem})" if view.problem else "?"


def _local_time(view: BatchView) -> str:
    created = view.created
    return created.astimezone().strftime("%Y-%m-%d %H:%M") if created else "?"


def _submit_text(receipt: dict, launch: str | None) -> str:
    status = launch_text(receipt, launch)
    error = (receipt.get("error") or "").strip().splitlines()
    attempts = receipt.get("attempts") or []
    if attempts:
        last = attempts[-1]
        outcome = "" if last.get("status") == "submitted" else f" {last.get('status')}"
        return f"{status} (attempt {last.get('attempt')}{outcome})"
    if status == "submitted" or not error:
        return status
    reason = error[0].removeprefix("not submitted: ")
    return f"{status} ({reason[:40]}{'...' if len(reason) > 40 else ''})"


@dataclass(frozen=True)
class UnreachableTarget:
    """A target `batches --all-targets` could not list (one `?` row): out of
    reach, or its settings are wrong."""

    name: str
    reason: str


def format_views(views: list[BatchView], *, live: bool, tasks: bool, origins: bool,
                 unreachable: list[UnreachableTarget] = ()) -> str:
    if not views and not unreachable:
        return "no missions"
    headers = ["launch", "launched", "host", "experiments", "submit"]
    if origins:
        headers.insert(3, "from")
    # Why each batch ran, only when some batch says.
    notes = any(view.receipt.get("description") for view in views)
    if notes:
        headers.insert(headers.index("submit"), "note")
    if live:
        headers.append("now")
    table = [headers]
    for view in views:
        receipt = view.receipt
        tasks_total = receipt.get("task_count")
        if tasks_total is None and view.rows is not None:     # receipts before task_count
            tasks_total = sum(1 for row in view.rows if is_task(row, receipt))
        row = [view.batch_id, _local_time(view), receipt.get("profile") or "?",
               "?" if tasks_total is None else str(tasks_total), _submit_text(receipt, view.launch)]
        if origins:
            row.insert(3, "this machine" if view.origin == "local"
                       else receipt.get("submitted_from") or "elsewhere")
        if notes:
            row.insert(len(row) - 1, receipt.get("description") or "-")
        if live:
            row.append(_now_text(view))
        table.append(row)
    for target in unreachable:
        reason = f"(cannot list: {target.reason})"
        # The reason goes in the last column: `now` when live, else `submit`.
        row = ["?", "", target.name, ""] + ([""] if origins else []) + \
            ([""] if notes else []) + (["", reason] if live else [reason])
        table.append(row)
    widths = [max(len(line[i]) for line in table) for i in range(len(headers) - 1)]
    lines = []
    for index, line in enumerate(table):
        lines.append("  ".join(cell.ljust(width) for cell, width in zip(line, widths))
                     + "  " + line[-1])
        if tasks and 0 < index <= len(views):
            view = views[index - 1]
            if view.rows:
                lines.append(format_rows(view.rows, indent="    "))
                lines.append("")
    return "\n".join(line.rstrip() for line in lines).rstrip()


#: Row fields left out of `naavik missions --json`, which keeps its text form.
_STRUCTURED_ROW_FIELDS = frozenset({"variant", "attempt", "record", "log"})


def as_json(views: list[BatchView], *, tasks: bool) -> list[dict]:
    from naavik.config_files.campaigns import launched_file
    from naavik.launcher.services.mission_file_versions import version_of

    output = []
    for view in views:
        receipt = view.receipt
        sources = receipt_source_missions(receipt)
        trained = receipt_trained_from(receipt)
        entry = {
            "batch_id": view.batch_id,
            "created": receipt.get("created"),
            "profile": receipt.get("profile"),
            "ssh_host": receipt.get("ssh_host"),
            "target": receipt.get("target"),
            "batch_dir": receipt.get("batch_dir"),
            **({"description": receipt["description"]} if receipt.get("description") else {}),
            **({"source_missions": sources} if sources else {}),
            **({"trained_from": trained} if trained else {}),
            **({"launched_file": file} if (file := launched_file(receipt)) else {}),
            **({"mission_file_version": version} if (version := version_of(receipt)) else {}),
            "task_count": receipt.get("task_count"),
            "status": receipt.get("status"),
            "error": receipt.get("error"),
            "origin": view.origin,
            "submitted_from": receipt.get("submitted_from"),
            "now": view.now,
            **({"observed_at": view.observed_at} if view.observed_at else {}),
            "problem": view.problem,
            "attempts": receipt.get("attempts") or [],
        }
        if tasks:
            # `config_file` only for experiments that have one.
            # The structured fields (`variant`, `attempt`, `record`) are the API's.
            entry["tasks"] = [{key: value for key, value in row.__dict__.items()
                               if (key != "config_file" or value is not None)
                               and key not in _STRUCTURED_ROW_FIELDS}
                              for row in view.rows or []]
        output.append(entry)
    return output
