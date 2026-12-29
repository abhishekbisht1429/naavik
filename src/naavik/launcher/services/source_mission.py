"""The `checkpoint_facts` port: another mission's complete checkpoints, for
a recipe's `from_mission`.

Found from the source's receipt on this machine (`launch_place`: for a source
launched with `connection: local`, this machine when its folder is here, even
under another hostname than the one it was launched under). A mission's
checkpoints are listed where it ran, whatever is fetched here:
- the source is on the host this mission runs on: its checkpoints are
  listed there, read-only, in one command (`find_checkpoints`, as `resume`
  and `fetch` do);
- the source is elsewhere (another host than this mission's, or this
  machine): its checkpoints are listed where they are, read-only, and
  each one chosen is copied to this mission's host when it is launched
  (`SourceMission.held_on`: a checkpoint copy, passing through its fetched
  copy here unless it is on this machine; for a mission on this machine,
  the fetched copy is the copy, and a checkpoint it holds already is not
  fetched again). A fetched copy says nothing of what the source has: a
  fetch of its metrics, or an earlier analysis of other checkpoints, leaves
  one without the checkpoints chosen now;
- the source cannot be read where it ran (its host is not reached, its
  folder is gone there, or where it is is not known) and this mission runs
  on this machine: its copy brought back by `naavik fetch`
  (`<fetched>/<mission-id>`) is read when there is one, alone, and the
  answer says why (`SourceMission.not_read_where_it_ran`).

`launch_checkpoints_here` is where the checkpoints a session names
(`naavik.session.checkpoint_references`) are on this machine, no host asked:
what a drawing of the session reads.
"""

from __future__ import annotations

import os
from pathlib import Path

from naavik.launcher.compile.compiler import HeldOn, SourceCheckpoint, SourceMission
from naavik.launcher.errors import HpcError

#: The folder `naavik fetch` put launches in before a project had a fetched
#: directory of its own, in the folder it was run in: used while it is there
#: (`actions.experiments.fetch_destination`, the one rule of where they are).
FETCHED = "hpc-results"


def read_source_mission(mission_id: str, profile, *, receipts_dir=None, fetched=None,
                        require_tools=None) -> SourceMission:
    """The source mission's experiments and their complete checkpoints
    (`fetched`: where fetched copies are; None: where `naavik fetch` run
    here puts them, `fetch_destination`); every problem is returned, never
    raised (the compiler names the recipe)."""
    try:
        if fetched is None:
            from naavik.launcher.actions.experiments import fetch_destination

            fetched = fetch_destination(Path("."))
        return _read(mission_id, profile, receipts_dir, fetched, require_tools)
    except HpcError as error:
        return SourceMission(problems=[str(error)])


def _read(mission_id, profile, receipts_dir, fetched, require_tools):
    from naavik.launcher.ports.targets import (
        ports_for,
        target_of_profile,
        target_of_receipt,
    )
    from naavik.launcher.services.launch_place import launch_place
    from naavik.launcher.services.resume import task_index
    from naavik.launcher.services.status import fetch_batches, missing_files

    receipt = _receipt(mission_id, receipts_dir)
    if not receipt.get("staged"):
        raise HpcError(f"{mission_id} never reached its host ({receipt.get('status')}); it has "
                       "no checkpoints")
    recorded = target_of_receipt(receipt)
    if recorded is None:
        raise HpcError(f"the receipt of {mission_id} does not record its host (it was written "
                       "before receipts did); launch the training again, or fetch it and "
                       "analyse it on this machine")
    place, host = launch_place(receipt), target_of_profile(profile)
    source = place.target
    copy_here = host.is_local and os.path.isdir(os.path.join(fetched, mission_id))
    if source == host:
        if require_tools is not None:
            require_tools(*host.tools(transfer=False))
        executor = ports_for(host).executor
        mission_dir = receipt["batch_dir"]
        files = fetch_batches(executor, [mission_dir]).get(mission_dir)
        if problem := missing_files(receipt, files):
            raise HpcError(f"{problem} on {host}")
        names = list(task_index(files.tables))
        return _listed(executor, mission_dir, names, mission_id, f"on host '{profile.name}' (read-only)",
                       mission_dir=mission_dir)
    if source is None:
        if copy_here:
            return _from_fetched_copy(mission_id, fetched, f"it {place.refusal}")
        if place.another:
            raise HpcError(f"{mission_id} {place.refusal}")
        raise HpcError(f"{mission_id} {place.problem}; launch the analysis from {recorded} ({place.seen})")
    # Held on another host: listed there; each chosen one is copied to this
    # mission's host when it is launched (to this machine: fetched into the
    # mission's fetched copy, which is then the copy).
    here = source.is_local
    name = receipt.get("profile") or str(source)
    try:
        if require_tools is not None:
            require_tools(*source.tools(transfer=True), *host.tools(transfer=True))
        executor = ports_for(source).executor
        mission_dir = receipt["batch_dir"]
        files = fetch_batches(executor, [mission_dir]).get(mission_dir)
        if problem := missing_files(receipt, files):
            raise HpcError(f"{problem} on {source}")
        names = list(task_index(files.tables))
        held_on = HeldOn(source.as_json(), name, mission_dir,
                         None if here else os.path.abspath(os.path.join(fetched, mission_id)))
        return _listed(executor, mission_dir, names, mission_id,
                       f"on {'this machine' if here else f'host {name!r}'} (read-only)", held_on=held_on)
    except HpcError as error:
        if not copy_here:
            raise
        # What is here is all that can be read: said, so that a checkpoint it
        # lacks is not taken for one the training never wrote.
        return _from_fetched_copy(mission_id, fetched,
                                  f"it could not be read on {'this machine' if here else f'host {name!r}'} ({error})")


def launch_checkpoints_here(config, *, receipts_dir=None, fetched) -> dict[str, dict[str, str]]:
    """Where each checkpoint reference in `config` is on this machine:
    reference -> {"path"}, or {"problem"} when it cannot be had; left out when
    only the launch's own host can say (no host is asked). `fetched`: where
    fetched copies are."""
    from naavik.session.checkpoint_references import references_in

    found: dict[str, dict[str, str]] = {}
    for text in dict.fromkeys(text for _, text in references_in(config)):
        try:
            path = _checkpoint_here(text, receipts_dir, fetched)
        except (HpcError, ValueError) as error:
            found[text] = {"problem": str(error)}
        else:
            if path is not None:
                found[text] = {"path": path}
    return found


def _checkpoint_here(text: str, receipts_dir, fetched) -> str | None:
    """The checkpoint directory `text` names on this machine: in the launch's
    own folder when that is here, else in its fetched copy; None when neither
    has it and another host may. HpcError when it is not to be had."""
    from naavik.launcher.ports.local import LocalExecutor
    from naavik.launcher.services.checkpoints import find_checkpoints, newest
    from naavik.launcher.services.launch_place import launch_place
    from naavik.launcher.services.resume import task_index
    from naavik.session.checkpoint_references import parse_reference

    reference = parse_reference(text)
    receipt = _receipt(reference.launch, receipts_dir)
    if not receipt.get("staged"):
        raise HpcError(f"{reference.launch} never reached its host ({receipt.get('status')}); it has no checkpoints")
    place = launch_place(receipt)
    ran_here = place.target is not None and place.target.is_local
    folder = receipt["batch_dir"] if ran_here else os.path.abspath(os.path.join(fetched, reference.launch))
    names = task_index(_tables(folder))
    listed = (find_checkpoints(LocalExecutor(), folder, [reference.experiment], configs=False)
              .checkpoints[reference.experiment] if reference.experiment in names else [])
    checkpoint = newest([item for item in listed if reference.iteration in (None, item.iteration)])
    if checkpoint is not None:
        return checkpoint.path
    if ran_here:
        raise HpcError(f"{reference.launch} has no complete checkpoint {reference.experiment}@"
                       f"{'latest' if reference.iteration is None else reference.iteration} in {folder}")
    if place.problem is not None:
        raise HpcError(f"{reference.launch} {place.refusal}")
    return None


def _from_fetched_copy(mission_id, fetched, why: str) -> SourceMission:
    """The mission's fetched copy here, read alone because (`why`) the mission
    is not read where it ran."""
    executor, mission_dir, names = fetched_copy(mission_id, fetched)
    return _listed(executor, mission_dir, names, mission_id, f"from its fetched copy {mission_dir}",
                   not_read_where_it_ran=why)


def _listed(executor, folder, names, mission_id, where, *, mission_dir=None, held_on=None,
            not_read_where_it_ran="") -> SourceMission:
    """The complete checkpoints of the experiments `names` in `folder`."""
    found, variants, _ = read_checkpoints(executor, folder, names, mission_id)
    return SourceMission(
        {name: tuple(SourceCheckpoint(checkpoint.path, checkpoint.iteration, checkpoint.total_iterations)
                     for checkpoint in found.get(name, []) if checkpoint.iteration is not None)
         for name in names},
        [], where, variants, mission_dir, held_on, not_read_where_it_ran)


def fetched_copy(mission_id: str, fetched: str | os.PathLike, *, missing: str | None = None):
    """(executor, its folder, its experiments) of a mission's copy brought back
    by `naavik fetch` (`<fetched>/<mission-id>`; `fetched`: where the project
    keeps them, `fetch_destination`, or another folder named); HpcError when
    there is none (`missing` says why one is needed)."""
    from naavik.launcher.ports.local import LocalExecutor
    from naavik.launcher.services.resume import task_index

    copy = os.path.abspath(os.path.join(fetched, mission_id))
    if not os.path.isdir(copy):
        raise HpcError(f"{missing or f'{mission_id} has no fetched copy here'} (looked at {copy})")
    names = list(task_index(_tables(copy)))
    if not names:
        raise HpcError(f"the fetched copy {copy} has no experiment tables (groups/*/tasks.tsv)")
    return LocalExecutor(), copy, names


def read_checkpoints(executor, mission_dir: str, names: list[str], mission_id: str):
    """({experiment: [FoundCheckpoint]}, {experiment: its varied values},
    {experiment: its values of settings others varied, `fixed_settings`}) of a
    mission's folder, read-only (one command; no tensor is read)."""
    from naavik.launcher.services.checkpoints import find_checkpoints

    listed = find_checkpoints(executor, mission_dir, names, configs=False, plan=True)
    variants = _variants(listed.plan, listed.plan_problem, mission_dir, mission_id)
    fixed = {task["name"]: tuple(task.get("fixed_settings", ())) for task in listed.plan["tasks"]}
    return listed.checkpoints, variants, fixed


def _variants(plan: dict | None, problem: str, mission_dir, mission_id) -> dict[str, tuple[dict, ...]]:
    """Each experiment's varied values, from the mission's plan."""
    try:
        return {task["name"]: tuple(task.get("variant", ())) for task in plan["tasks"]}
    except (TypeError, KeyError):
        raise HpcError(f"the plan of {mission_id} ({mission_dir}/plan.json) cannot be read"
                       + (f": {problem}" if problem else "")) from None


def _receipt(mission_id, receipts_dir) -> dict:
    import json

    from naavik.launcher.services.receipt import default_receipts_dir
    from naavik.launcher.services.status import receipt_problem

    path = Path(receipts_dir or default_receipts_dir()) / f"{mission_id}.json"
    if not path.is_file():
        raise HpcError(f"no receipt for {mission_id} on this machine (looked at {path}); "
                       "name a mission launched from here")
    try:
        receipt = json.loads(path.read_text())
    except (OSError, ValueError) as error:
        raise HpcError(f"the receipt {path} cannot be read ({error})") from None
    if problem := receipt_problem(receipt):
        raise HpcError(f"the receipt {path} is not valid ({problem})")
    return receipt


def _tables(copy: str) -> dict[str, str]:
    """{job: its experiment table} of a fetched copy."""
    tables = {}
    for path in sorted(Path(copy, "groups").glob("*/tasks.tsv")):
        tables[path.parent.name] = path.read_text()
    return tables
