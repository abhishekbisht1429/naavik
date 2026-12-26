"""Checkpoint copies: an analysis on a host that does not hold its
training's checkpoints reads a copy of each checkpoint it chooses, made on
its host when it is launched (an upload of its own, `copied_from` saying
where the checkpoint is), and only of those it chooses."""

from __future__ import annotations

import copy
import dataclasses
import hashlib
import json
import socket
import sys
from datetime import timedelta
from pathlib import Path

import pytest
import yaml

from naavik.launcher.actions.cancellation import OperationCancelled
from naavik.launcher.compile.compiler import HeldOn, SourceCheckpoint, SourceMission, compile_plan
from naavik.launcher.compile.data import CONTENT_KEY_AT_LAUNCH, resolve_upload_contents
from naavik.launcher.config.schema import parse_profiles
from naavik.launcher.errors import HpcError, PlanError
from naavik.launcher.ports.local import LocalExecutor, LocalFilesystem
from naavik.launcher.ports.repository import GitRepository
from naavik.launcher.ports.ssh import RsyncTransfer
from naavik.launcher.ports.targets import Ports, this_machine
from naavik.launcher.remote.lease import check_marker
from naavik.launcher.services.checkpoint_copies import (
    checkpoint_content_here,
    checkpoint_contents_on,
    fetch_checkpoint_here,
    read_checkpoint_contents,
)
from tests.hpc.batch_repo import CLOCK, PROFILE, FakeFacts, make_repo
from tests.hpc.fake_cluster import fake_cluster  # noqa: F401 (fixture)
from tests.hpc.services.test_artifact_services import profile_for
from tests.hpc.services.test_artifact_services import run as submit_with_fakes
from tests.hpc.services.test_fetch import FAKE_RSYNC
from tests.launcher.test_from_mission import (
    ANALYSIS,
    FOUND,
    SOURCE,
    checkpoint,
    checkpoint_of,
    compile_with,
    hand_made_mission,
    mission,
    read,
    write_receipt,
)

#: The training's host, and its mission's fetched copy here.
BIGRED = {"transport": "ssh", "host": "bigred"}
EXPERIMENT = "short/base/000"
FETCHED = f"/home/me/repo/hpc-results/{SOURCE}"
#: Where the test profile's host keeps checkpoint copies (its missions_directory's folder).
COPIES = "/scratch/me/batches/checkpoint-copies"


class HeldElsewhere:
    """The `checkpoint_facts` port of a mission held on another host."""

    def __init__(self, fetched_copy=FETCHED, host=BIGRED, found=FOUND, mission_dir=f"/m/{SOURCE}"):
        self.held_on = HeldOn(host, "bigred", mission_dir, fetched_copy)
        self.found = found

    def __call__(self, mission_id):
        return SourceMission(dict(self.found), [], "on host 'bigred' (read-only)", {}, None, self.held_on)


def copy_of(name, iteration):
    """Where the analysis's host reads the copy of `name`'s checkpoint at `iteration`."""
    return f"{COPIES}/{CONTENT_KEY_AT_LAUNCH}/{SOURCE}/tasks/{name}/sessions/s/checkpoints/{iteration}"


def uploads(compiled):
    return [artifact for artifact in compiled.plan.artifacts if artifact.kind == "upload"]


def test_each_chosen_checkpoint_held_on_another_host_is_read_from_its_copy(tmp_path):
    compiled = compile_with(tmp_path, mission(), HeldElsewhere())
    tasks = compiled.plan.tasks
    expected = [copy_of("short/base/000", 2000), copy_of("short/base/001", 1000), copy_of("long/full/000", 5000)]
    assert [checkpoint_of(task) for task in tasks] == [task.source["checkpoint"] for task in tasks] == expected
    assert tasks[0].source["copied_from"] == {"host": BIGRED, "checkpoint": checkpoint("short/base/000", 2000).path}
    copies = uploads(compiled)
    assert [artifact.location for artifact in copies] == expected
    assert copies[0].source == f"short/base/000 at iteration 2000 of {SOURCE}"
    assert copies[0].key is None                    # worked out when it is launched
    assert copies[0].details["local"] == f"{FETCHED}/tasks/short/base/000/sessions/s/checkpoints/2000"
    assert copies[0].details["copied_from"] == tasks[0].source["copied_from"]
    assert (f"the 3 chosen checkpoint(s) of {SOURCE} are copied to host 'cluster' from host 'bigred' through "
            f"this machine when it is launched, unless the host has them already (in {COPIES})") in compiled.plan.notes


def test_only_the_checkpoints_a_recipe_chooses_are_copied(tmp_path):
    manifest = mission(from_mission={"id": SOURCE, "experiments": ["short/base/00[01]"], "checkpoint": [1000]})
    compiled = compile_with(tmp_path, manifest, HeldElsewhere())
    assert [artifact.location for artifact in uploads(compiled)] == [
        copy_of("short/base/000", 1000), copy_of("short/base/001", 1000)]


def test_a_checkpoint_two_recipes_choose_is_copied_once(tmp_path):
    manifest = mission()
    manifest["jobs"]["eval"]["recipes"].append({
        "name": "small-batches", "from_mission": {"id": SOURCE, "experiments": ["long/*"]},
        "overrides": [{"component": "test_set", "path": ["batch_size"], "value": 8}]})
    compiled = compile_with(tmp_path, manifest, HeldElsewhere())
    assert [checkpoint_of(task) for task in compiled.plan.tasks][-2:] == [copy_of("long/full/000", 5000)] * 2
    assert [artifact.location for artifact in uploads(compiled)].count(copy_of("long/full/000", 5000)) == 1


def test_a_checkpoint_on_this_machine_is_copied_from_where_it_is(tmp_path):
    compiled = compile_with(tmp_path, mission(), HeldElsewhere(fetched_copy=None, host={
        "transport": "local", "host": "workstation"}))
    first = uploads(compiled)[0]
    assert first.details["local"] == checkpoint("short/base/000", 2000).path
    assert any("copied to host 'cluster' from this machine when it is launched" in note
               for note in compiled.plan.notes)


def test_a_checkpoint_of_a_mission_held_elsewhere_cannot_be_chosen_when_a_task_starts(tmp_path):
    with pytest.raises(PlanError, match=rf"{SOURCE} ran on host 'bigred', so its checkpoints are copied .* "
                                        rf"launch this analysis once {SOURCE} has ended, without `after`"):
        compile_with(tmp_path, dict(mission(), after=[SOURCE]), HeldElsewhere())


# Where they are listed: the port ------------------------------------------------------------------


def test_a_training_on_this_machine_is_listed_here_for_an_analysis_on_a_host(tmp_path):
    mission_dir = tmp_path / "missions" / SOURCE
    checkpoint_dir = hand_made_mission(mission_dir)
    receipts = write_receipt(tmp_path / "receipts", ssh_host=None, batch_dir=str(mission_dir),
                             target={"transport": "local", "host": socket.gethostname()})
    found = read(tmp_path, "gpubox", receipts_dir=receipts)
    assert found.problems == [] and found.where == "on this machine (read-only)"
    assert [item.path for item in found.experiments["cpu/seeds/000"]] == [str(checkpoint_dir)]
    assert found.mission_dir is None
    assert found.held_on == HeldOn({"transport": "local", "host": socket.gethostname()}, "cluster",
                                   str(mission_dir), None)


# Where the analysis's host keeps them -------------------------------------------------------------


def test_a_host_keeps_checkpoint_copies_in_its_missions_directory_unless_it_says_where():
    assert parse_profiles(PROFILE, None, "profiles.yaml").roots["checkpoint_copies"] == COPIES
    from tests.launcher.test_hosts_file import CURRENT

    hosts = copy.deepcopy(CURRENT)
    hosts["hosts"]["cluster"]["checkpoint_copies_directory"] = "/scratch/me/copies"
    assert parse_profiles(hosts, "cluster", "hosts.yaml").roots["checkpoint_copies"] == "/scratch/me/copies"
    hosts["hosts"]["cluster"]["checkpoint_copies_directory"] = "copies"
    with pytest.raises(PlanError, match="checkpoint_copies_directory must be an absolute path"):
        parse_profiles(hosts, "cluster", "hosts.yaml")


# At launch: each copy's content, read where its checkpoint is ------------------------------------


def write_checkpoint(folder: Path, weights: bytes) -> Path:
    """A checkpoint as a session saves it: its manifest (the SHA-256 of each
    component file), `session.pt`, and one component."""
    (folder / "components").mkdir(parents=True)
    (folder / "components" / "model.pt").write_bytes(weights)
    (folder / "session.pt").write_bytes(b"session state " + weights[:8])
    (folder / "manifest.json").write_text(json.dumps({"components": {"model": {
        "file": "components/model.pt", "sha256": hashlib.sha256(weights).hexdigest()}}}))
    return folder


def test_a_checkpoint_has_the_same_content_read_on_its_host_or_here(tmp_path):
    folder = write_checkpoint(tmp_path / "checkpoints" / "2000", b"weights" * 1000)
    on_host = checkpoint_contents_on(LocalExecutor(), [str(folder)], "host bigred")[str(folder)]
    assert on_host == checkpoint_content_here(str(folder))
    assert (on_host.files, on_host.size) == (3, sum(path.stat().st_size for path in folder.rglob("*") if path.is_file()))
    other = write_checkpoint(tmp_path / "checkpoints" / "3000", b"other weights" * 1000)
    assert checkpoint_content_here(str(other)).key != on_host.key


@pytest.mark.parametrize("reader", ["on_host", "here"])
def test_a_folder_without_a_file_the_key_is_made_of_is_refused(tmp_path, reader):
    folder = write_checkpoint(tmp_path / "2000", b"weights")
    (folder / "session.pt").unlink()
    with pytest.raises(HpcError, match=r"2000 has no session\.pt|it has no session\.pt"):
        if reader == "on_host":
            checkpoint_contents_on(LocalExecutor(), [str(folder)], "host bigred")
        else:
            checkpoint_content_here(str(folder))


#: The training: two checkpoints of short/base/000 on host bigred, its run's
#: other files, and the mission's own.
RUN = f"tasks/{EXPERIMENT}/sessions/s"


@dataclasses.dataclass
class Training:
    mission_dir: Path
    fetched_copy: Path
    port: HeldElsewhere

    def checkpoint(self, iteration):
        return self.mission_dir / RUN / "checkpoints" / str(iteration)


def training_on_bigred(tmp_path, host=BIGRED) -> Training:
    mission_dir = tmp_path / "bigred" / SOURCE
    for iteration in (1000, 2000):
        write_checkpoint(mission_dir / RUN / "checkpoints" / str(iteration), f"weights {iteration}".encode() * 500)
    (mission_dir / RUN / "events.out").write_text("tensorboard events")
    (mission_dir / "groups" / "short").mkdir(parents=True)
    (mission_dir / "groups" / "short" / "tasks.tsv").write_text(f"index\ttask\n0\t{EXPERIMENT}\n")
    (mission_dir / "plan.json").write_text(json.dumps({"tasks": [{"name": EXPERIMENT}]}))
    (mission_dir / "receipt.json").write_text(json.dumps({"batch_id": SOURCE}))
    found = {EXPERIMENT: tuple(SourceCheckpoint(str(mission_dir / RUN / "checkpoints" / str(iteration)), iteration)
                               for iteration in (2000, 1000))}
    here = host == this_machine().as_json()
    fetched_copy = tmp_path / "hpc-results" / SOURCE
    port = HeldElsewhere(None if here else str(fetched_copy), host, found=found, mission_dir=str(mission_dir))
    return Training(mission_dir, fetched_copy, port)


def analysis_plan(tmp_path, training, clock=CLOCK, **origin):
    """The analysis compiled for a host whose folders are in `tmp_path`, and
    resolved as its launch does: the copies' contents read (on bigred: by a
    command, run here)."""
    root = tmp_path / "repo"
    if not root.exists():
        make_repo(tmp_path, manifest=mission(from_mission={"id": SOURCE, **origin}),
                  extra_files={"configs/analysis.yaml": yaml.safe_dump(ANALYSIS)})
    compiled = compile_plan(manifest_path="batch.yaml", repository=GitRepository(root),
                            profile=parse_profiles(profile_for(tmp_path), None, "profiles.yaml"),
                            facts=FakeFacts(root), clock=clock, checkpoint_facts=training.port)
    plan = resolve_upload_contents(compiled.plan, lambda local: pytest.fail("no copy from this machine"),
                                   lambda copies: read_checkpoint_contents(copies, lambda host: LocalExecutor()))
    return dataclasses.replace(compiled, plan=plan)


class Fetcher:
    """`fetch_first` as a launch gives it: bigred reached by an executor
    here and a fake rsync that copies what its file list names."""

    def __init__(self, tmp_path, monkeypatch, cancel_at=None):
        rsync = tmp_path / "fake-rsync"
        rsync.write_text(f"#!{sys.executable}\n{FAKE_RSYNC}")
        rsync.chmod(0o755)
        self.listing = tmp_path / "rsync-list"
        monkeypatch.setenv("RSYNC_ARGV", str(tmp_path / "rsync-argv"))
        monkeypatch.setenv("RSYNC_LIST", str(self.listing))
        self.transfer = RsyncTransfer("bigred", rsync=str(rsync))
        self.cancel_at, self.told, self.calls = cancel_at, [], 0

    def fetched(self) -> list[str]:
        """The files the last fetch took, then forgets it."""
        if not self.listing.exists():
            return []
        files = self.listing.read_text().split()
        self.listing.unlink()
        return files

    def __call__(self, copy):
        self.calls += 1

        def cancelled():
            if self.cancel_at == self.calls:
                raise OperationCancelled("the launch was cancelled")

        fetch_checkpoint_here(copy, lambda host: Ports(LocalExecutor(), LocalFilesystem(), self.transfer),
                              progress=self.told.append, raise_if_cancelled=cancelled)


def copies_in(plan):
    return [artifact for artifact in plan.artifacts if artifact.kind == "upload"]


def test_a_launch_reads_each_copys_key_and_places_it_in_the_configs_and_sources(tmp_path):
    training = training_on_bigred(tmp_path)
    plan = analysis_plan(tmp_path, training).plan
    [made] = copies_in(plan)
    checkpoint = training.checkpoint(2000)
    content = checkpoint_content_here(str(checkpoint))
    place = f"{tmp_path}/cluster/batches/checkpoint-copies/{content.key}/{SOURCE}/{RUN}/checkpoints/2000"
    assert (made.key, made.location) == (content.key, place)
    assert (made.details["files"], made.details["size"]) == (content.files, content.size)
    [task] = plan.tasks
    assert checkpoint_of(task) == task.source["checkpoint"] == place
    assert task.source["copied_from"] == {"host": BIGRED, "checkpoint": str(checkpoint)}


def test_a_launch_cannot_resolve_copies_without_reading_them_where_they_are(tmp_path):
    training = training_on_bigred(tmp_path)
    root = make_repo(tmp_path, manifest=mission(from_mission={"id": SOURCE}),
                     extra_files={"configs/analysis.yaml": yaml.safe_dump(ANALYSIS)})
    compiled = compile_plan(manifest_path="batch.yaml", repository=GitRepository(root),
                            profile=parse_profiles(profile_for(tmp_path), None, "profiles.yaml"),
                            facts=FakeFacts(root), clock=CLOCK, checkpoint_facts=training.port)
    with pytest.raises(HpcError, match=f"checkpoint copy of {EXPERIMENT} at iteration 2000 of {SOURCE}: "
                                       "its content is read where its checkpoint is"):
        resolve_upload_contents(compiled.plan, lambda local: None)


# At launch: the copy is fetched here, checked and sent --------------------------------------------


def test_a_launch_fetches_the_chosen_checkpoint_alone_checks_it_and_sends_it(tmp_path, monkeypatch):
    training = training_on_bigred(tmp_path)
    compiled = analysis_plan(tmp_path, training)
    [made] = copies_in(compiled.plan)
    fetch = Fetcher(tmp_path, monkeypatch)
    receipt, _ = submit_with_fakes(compiled, tmp_path, fetch_first=fetch)
    assert receipt.status == "submitted"
    # Only that checkpoint and the mission's own files came here: no other
    # checkpoint, nothing else of its run.
    assert sorted(fetch.fetched()) == sorted([
        "groups/short/tasks.tsv", "plan.json", "receipt.json",
        *(f"{RUN}/checkpoints/2000/{name}" for name in ("components/model.pt", "manifest.json", "session.pt"))])
    local = training.fetched_copy / RUN / "checkpoints" / "2000"
    assert made.details["local"] == str(local)
    index = json.loads((training.fetched_copy / "fetched.json").read_text())
    assert index["batch_id"] == SOURCE and index["cluster_batch_dir"] == str(training.mission_dir)
    assert index["tasks"][EXPERIMENT]["checkpoints"] == [
        {"path": f"{RUN}/checkpoints/2000", "iteration": 2000, "verified": True, "problems": []}]
    # Sent to the analysis's host, where it is ready and its tasks read it.
    sent = Path(made.location)
    assert (sent / "components" / "model.pt").read_bytes() == (training.checkpoint(2000) / "components" / "model.pt").read_bytes()
    assert check_marker(LocalFilesystem(), made.location, made.key)
    recorded = json.loads((Path(compiled.plan.batch_dir) / "plan.json").read_text())
    assert recorded["tasks"][0]["source"]["copied_from"] == {"host": BIGRED, "checkpoint": str(training.checkpoint(2000))}
    assert recorded["tasks"][0]["source"]["checkpoint"] == made.location


def test_a_copy_the_host_has_is_neither_fetched_nor_sent_again(tmp_path, monkeypatch):
    training = training_on_bigred(tmp_path)
    fetch = Fetcher(tmp_path, monkeypatch)
    submit_with_fakes(analysis_plan(tmp_path, training), tmp_path, fetch_first=fetch)
    fetch.fetched()
    later = analysis_plan(tmp_path, training, clock=CLOCK + timedelta(minutes=1))
    receipt, _ = submit_with_fakes(later, tmp_path, fetch_first=fetch)
    assert receipt.status == "submitted" and fetch.calls == 1 and fetch.fetched() == []


def test_a_checkpoint_its_fetched_copy_has_is_not_fetched_again(tmp_path, monkeypatch):
    training = training_on_bigred(tmp_path)
    [made] = copies_in(analysis_plan(tmp_path, training).plan)
    fetch = Fetcher(tmp_path, monkeypatch)
    fetch(made)
    assert fetch.fetched() != []
    fetch(made)
    assert fetch.fetched() == [] and any("has it already" in line for line in fetch.told)


@pytest.mark.parametrize("damaged, problem", [
    ("components/model.pt", r"component 'model': components/model\.pt does not match its SHA-256"),
    ("session.pt", r"session\.pt differs from the checkpoint's"),
])
def test_a_fetched_copy_that_does_not_match_is_not_sent(tmp_path, monkeypatch, damaged, problem):
    training = training_on_bigred(tmp_path)
    compiled = analysis_plan(tmp_path, training)
    [made] = copies_in(compiled.plan)
    original = training.checkpoint(2000) / damaged
    original.write_bytes(bytes(reversed(original.read_bytes())))     # changed after its key was read
    with pytest.raises(HpcError, match=problem) as error:
        submit_with_fakes(compiled, tmp_path, fetch_first=Fetcher(tmp_path, monkeypatch))
    assert f"delete {made.details['local']} and launch again" in str(error.value)
    assert not Path(made.location).exists()
    index = json.loads((training.fetched_copy / "fetched.json").read_text())
    assert index["tasks"][EXPERIMENT]["checkpoints"][0]["verified"] is False


def test_a_cancelled_fetch_sends_nothing_and_the_next_launch_makes_the_copy(tmp_path, monkeypatch):
    training = training_on_bigred(tmp_path)
    compiled = analysis_plan(tmp_path, training)
    [made] = copies_in(compiled.plan)
    with pytest.raises(OperationCancelled):
        submit_with_fakes(compiled, tmp_path, fetch_first=Fetcher(tmp_path, monkeypatch, cancel_at=1))
    assert not check_marker(LocalFilesystem(), made.location, made.key)
    later = analysis_plan(tmp_path, training, clock=CLOCK + timedelta(minutes=1))
    receipt, _ = submit_with_fakes(later, tmp_path, fetch_first=Fetcher(tmp_path, monkeypatch))
    assert receipt.status == "submitted" and check_marker(LocalFilesystem(), made.location, made.key)


def test_copies_over_the_hosts_limit_are_asked_about_and_declined_send_nothing(tmp_path, monkeypatch):
    training = training_on_bigred(tmp_path)
    compiled = analysis_plan(tmp_path, training)
    [made] = copies_in(compiled.plan)
    fetch, reviewed = Fetcher(tmp_path, monkeypatch), []

    def review(plan, summary):
        reviewed.append(summary)
        return False

    receipt, _ = submit_with_fakes(compiled, tmp_path, fetch_first=fetch, upload_limit=1, review=review)
    [summary] = reviewed
    assert summary.over_limit and summary.upload_bytes == made.details["size"]
    assert any(line.startswith(f"upload checkpoint copy of {EXPERIMENT} at iteration 2000 of {SOURCE} from host "
                               f"bigred, through this machine: {made.details['local']}")
               for line in summary.lines(compiled.plan.batch_id))
    assert receipt.status == "staged" and fetch.calls == 0 and not Path(made.location).exists()


def test_a_checkpoint_on_this_machine_is_sent_from_its_own_folder(tmp_path, monkeypatch):
    training = training_on_bigred(tmp_path, host=this_machine().as_json())
    compiled = analysis_plan(tmp_path, training)
    [made] = copies_in(compiled.plan)
    assert made.details["local"] == str(training.checkpoint(2000))
    fetch = Fetcher(tmp_path, monkeypatch)
    receipt, _ = submit_with_fakes(compiled, tmp_path, fetch_first=fetch)
    assert receipt.status == "submitted" and fetch.fetched() == []
    assert not training.fetched_copy.exists()
    assert check_marker(LocalFilesystem(), made.location, made.key)


# What the control room is told -------------------------------------------------------------------


def test_the_bridge_says_where_each_checkpoint_copy_comes_from(tmp_path):
    from naavik.bridge.api.v1.operations import LaunchCopiedFrom, LaunchUploads

    elsewhere = training_on_bigred(tmp_path / "elsewhere")
    here = training_on_bigred(tmp_path / "here", host=this_machine().as_json())
    [copied] = copies_in(analysis_plan(tmp_path / "elsewhere", elsewhere).plan)
    [sent] = copies_in(analysis_plan(tmp_path / "here", here).plan)
    fetched = training_on_bigred(tmp_path / "fetched")
    [fetched_here] = copies_in(local_analysis_plan(tmp_path / "fetched", fetched).plan)
    items = LaunchUploads.of([copied, sent, fetched_here], None).items
    assert [item.copied_from for item in items] == [
        LaunchCopiedFrom(host="bigred", on_this_machine=False, fetch_only=False,
                         checkpoint=str(elsewhere.checkpoint(2000))),
        LaunchCopiedFrom(host=socket.gethostname(), on_this_machine=True, fetch_only=False,
                         checkpoint=str(here.checkpoint(2000))),
        LaunchCopiedFrom(host="bigred", on_this_machine=False, fetch_only=True,
                         checkpoint=str(fetched.checkpoint(2000)))]
    assert [item.name for item in items] == [f"{EXPERIMENT} at iteration 2000 of {SOURCE}"] * 3


# An analysis on this machine of a training elsewhere: the fetched copy is the copy -----------------


def local_analysis_plan(tmp_path, training, clock=CLOCK):
    from tests.launcher.test_local_target import _local_profile

    root = tmp_path / "repo"
    if not root.exists():
        make_repo(tmp_path, manifest=mission(), extra_files={"configs/analysis.yaml": yaml.safe_dump(ANALYSIS)})
    here = _local_profile(roots={key: str(tmp_path / "here" / key) for key in ("batches", "envs", "data")})
    compiled = compile_plan(manifest_path="batch.yaml", repository=GitRepository(root),
                            profile=parse_profiles(here, None, "profiles.yaml"),
                            facts=FakeFacts(root), clock=clock, checkpoint_facts=training.port)
    plan = resolve_upload_contents(compiled.plan, lambda local: pytest.fail("no copy from this machine"),
                                   lambda copies: read_checkpoint_contents(copies, lambda host: LocalExecutor()))
    return dataclasses.replace(compiled, plan=plan)


def test_a_training_elsewhere_without_a_fetched_copy_is_listed_on_its_host(tmp_path, fake_cluster):
    mission_dir = tmp_path / "missions" / SOURCE
    checkpoint_dir = hand_made_mission(mission_dir)
    receipts = write_receipt(tmp_path / "receipts", batch_dir=str(mission_dir))
    found = read(tmp_path, "here", receipts_dir=receipts, fetched=str(tmp_path / "hpc-results"))
    assert found.problems == [] and found.where == "on host 'cluster' (read-only)"
    assert [item.path for item in found.experiments["cpu/seeds/000"]] == [str(checkpoint_dir)]
    assert found.held_on == HeldOn({"transport": "ssh", "host": "cluster"}, "cluster", str(mission_dir),
                                   str(tmp_path / "hpc-results" / SOURCE))


def test_an_analysis_here_reads_each_checkpoint_from_its_fetched_copy_made_at_launch(tmp_path, monkeypatch):
    training = training_on_bigred(tmp_path)
    compiled = local_analysis_plan(tmp_path, training)
    [made] = copies_in(compiled.plan)
    local = training.fetched_copy / RUN / "checkpoints" / "2000"
    assert made.location == made.details["local"] == str(local) == checkpoint_of(compiled.plan.tasks[0])
    assert (f"the 1 chosen checkpoint(s) of {SOURCE} are fetched from host 'bigred' into its fetched copy "
            f"{training.fetched_copy} when it is launched, which is then read") in compiled.plan.notes
    fetch = Fetcher(tmp_path, monkeypatch)
    receipt, _ = submit_with_fakes(compiled, tmp_path, fetch_first=fetch)
    assert receipt.status == "submitted" and len(fetch.fetched()) == 6
    assert (local / "components" / "model.pt").read_bytes() == (
        training.checkpoint(2000) / "components" / "model.pt").read_bytes()
    assert check_marker(LocalFilesystem(), made.location, made.key)
    again = local_analysis_plan(tmp_path, training, clock=CLOCK + timedelta(minutes=1))
    receipt, _ = submit_with_fakes(again, tmp_path, fetch_first=fetch)
    assert receipt.status == "submitted" and fetch.calls == 1 and fetch.fetched() == []


# A fetched copy here does not say what the training has ---------------------------------------------


#: A run's folder as a session names it: what the listing on a host looks for.
SESSION = f"tasks/{EXPERIMENT}/sessions/session_1"


def training_on_cluster(tmp_path, iterations=(4,)):
    """A training on the fake cluster with its receipt here: (its folder, the receipts' folder)."""
    mission_dir = tmp_path / "missions" / SOURCE
    for iteration in iterations:
        add_checkpoint(mission_dir, iteration)
    (mission_dir / "groups" / "short").mkdir(parents=True)
    (mission_dir / "groups" / "short" / "tasks.tsv").write_text(f"index\ttask\n0\t{EXPERIMENT}\n")
    (mission_dir / "plan.json").write_text(json.dumps({"tasks": [{"name": EXPERIMENT}]}))
    (mission_dir / "receipt.json").write_text(json.dumps({"batch_id": SOURCE}))
    return mission_dir, write_receipt(tmp_path / "receipts", batch_dir=str(mission_dir))


def add_checkpoint(mission_dir, iteration):
    folder = write_checkpoint(mission_dir / SESSION / "checkpoints" / f"iteration_{iteration}", f"weights {iteration}".encode() * 500)
    manifest = json.loads((folder / "manifest.json").read_text())
    (folder / "manifest.json").write_text(json.dumps({**manifest, "iteration": iteration}))
    return folder


def fetched_without_checkpoints(tmp_path, mission_dir):
    """The training's fetched copy here as a fetch of its metrics leaves it: its tables and plan, no checkpoint."""
    import shutil

    copy_dir = tmp_path / "hpc-results" / SOURCE
    shutil.copytree(mission_dir / "groups", copy_dir / "groups")
    shutil.copy(mission_dir / "plan.json", copy_dir / "plan.json")
    return copy_dir


def listed(tmp_path, receipts):
    return read(tmp_path, "here", receipts_dir=receipts, fetched=str(tmp_path / "hpc-results"))


def test_a_fetched_copy_without_the_checkpoints_does_not_hide_those_on_the_host(tmp_path, fake_cluster):
    mission_dir, receipts = training_on_cluster(tmp_path)
    copy_dir = fetched_without_checkpoints(tmp_path, mission_dir)
    found = listed(tmp_path, receipts)
    assert found.problems == [] and found.where == "on host 'cluster' (read-only)"
    assert [item.iteration for item in found.experiments[EXPERIMENT]] == [4]
    assert found.held_on is not None and found.held_on.fetched_copy == str(copy_dir)
    assert found.not_read_where_it_ran == ""


def test_a_fetched_copy_holding_an_earlier_checkpoint_does_not_hide_a_later_one(tmp_path, fake_cluster):
    import shutil

    mission_dir, receipts = training_on_cluster(tmp_path, iterations=(4, 8))
    copy_dir = fetched_without_checkpoints(tmp_path, mission_dir)
    shutil.copytree(mission_dir / SESSION / "checkpoints" / "iteration_4", copy_dir / SESSION / "checkpoints" / "iteration_4")
    found = listed(tmp_path, receipts)
    assert sorted(item.iteration for item in found.experiments[EXPERIMENT]) == [4, 8]
    assert all(item.path.startswith(str(mission_dir)) for item in found.experiments[EXPERIMENT])


def test_a_host_that_cannot_be_read_leaves_the_fetched_copy_and_says_so(tmp_path, fake_cluster, monkeypatch):
    mission_dir, receipts = training_on_cluster(tmp_path)
    copy_dir = fetched_without_checkpoints(tmp_path, mission_dir)
    monkeypatch.setenv("FAKE_SSH_DOWN", "1")
    found = listed(tmp_path, receipts)
    assert found.problems == [] and found.where == f"from its fetched copy {copy_dir}"
    assert found.held_on is None and found.experiments == {EXPERIMENT: ()}
    assert "could not be read on host 'cluster'" in found.not_read_where_it_ran
    # A checkpoint asked for and not here is said to be missing here, not of the training.
    make_repo(tmp_path, manifest=mission(from_mission={"id": SOURCE, "checkpoint": [4]}),
              extra_files={"configs/analysis.yaml": yaml.safe_dump(ANALYSIS)})
    with pytest.raises(PlanError) as refused:
        compile_plan(manifest_path="batch.yaml", repository=GitRepository(tmp_path / "repo"),
                     profile=parse_profiles(PROFILE, None, "profiles.yaml"), facts=FakeFacts(tmp_path / "repo"),
                     clock=CLOCK, checkpoint_facts=lambda mission_id: found)
    said = str(refused.value)
    assert "has no complete checkpoint at iteration 4 (it has: none)" in said
    assert f"listed from its fetched copy {copy_dir} alone" in said and "could not be read on host 'cluster'" in said


def test_a_host_that_cannot_be_read_without_a_fetched_copy_is_a_problem(tmp_path, fake_cluster, monkeypatch):
    _, receipts = training_on_cluster(tmp_path)
    monkeypatch.setenv("FAKE_SSH_DOWN", "1")
    found = listed(tmp_path, receipts)
    assert found.experiments == {} and len(found.problems) == 1


def test_an_analysis_here_fetches_what_it_chooses_into_a_fetched_copy_that_lacks_it(tmp_path, fake_cluster, monkeypatch):
    """After a fetch of the training's metrics (a copy without checkpoints), and
    again after the training wrote a later checkpoint: each launch fetches the
    one it chooses, and only that one."""
    from tests.launcher.test_local_target import _local_profile

    mission_dir, receipts = training_on_cluster(tmp_path)
    copy_dir = fetched_without_checkpoints(tmp_path, mission_dir)
    make_repo(tmp_path, manifest=mission(), extra_files={"configs/analysis.yaml": yaml.safe_dump(ANALYSIS)})
    here = parse_profiles(_local_profile(roots={key: str(tmp_path / "here" / key) for key in ("batches", "envs", "data")}),
                          None, "profiles.yaml")

    def launched(clock):
        compiled = compile_plan(manifest_path="batch.yaml", repository=GitRepository(tmp_path / "repo"), profile=here,
                                facts=FakeFacts(tmp_path / "repo"), clock=clock,
                                checkpoint_facts=lambda mission_id: listed(tmp_path, receipts))
        plan = resolve_upload_contents(compiled.plan, lambda local: pytest.fail("no copy from this machine"),
                                       lambda copies: read_checkpoint_contents(copies, lambda host: LocalExecutor()))
        compiled = dataclasses.replace(compiled, plan=plan)
        receipt, _ = submit_with_fakes(compiled, tmp_path, fetch_first=fetch)
        assert receipt.status == "submitted"
        return compiled

    fetch = Fetcher(tmp_path, monkeypatch)
    first = launched(CLOCK)
    assert checkpoint_of(first.plan.tasks[0]) == str(copy_dir / SESSION / "checkpoints" / "iteration_4")
    assert sorted(name for name in fetch.fetched() if "checkpoints" in name) == sorted(
        f"{SESSION}/checkpoints/iteration_4/{name}" for name in ("components/model.pt", "manifest.json", "session.pt"))
    add_checkpoint(mission_dir, 8)
    second = launched(CLOCK + timedelta(minutes=1))
    assert checkpoint_of(second.plan.tasks[0]) == str(copy_dir / SESSION / "checkpoints" / "iteration_8")
    assert sorted(name for name in fetch.fetched() if "checkpoints" in name) == sorted(
        f"{SESSION}/checkpoints/iteration_8/{name}" for name in ("components/model.pt", "manifest.json", "session.pt"))
    assert (copy_dir / SESSION / "checkpoints" / "iteration_8" / "components" / "model.pt").read_bytes() == (
        mission_dir / SESSION / "checkpoints" / "iteration_8" / "components" / "model.pt").read_bytes()
