"""The runs of a mission: those its tasks recorded in its directory on its
host, and those in this machine's registry that name it (recorded by a naavik
from before missions held them, and synced)."""

from __future__ import annotations

import base64
import io
import shutil
import tarfile
import tempfile
from collections.abc import Iterator
from contextlib import contextmanager
from dataclasses import dataclass
from pathlib import Path

from naavik.launcher.actions.hosts import HostSelection, require_tools, target_ports
from naavik.launcher.actions.receipts import load_receipt, receipt_host
from naavik.launcher.actions.reporting import Reporter
from naavik.launcher.errors import HpcError, NotFound
from naavik.runs.registry import CONFIGS, RUN_RECORDS, Run, list_runs, registry_dir


@dataclass(frozen=True)
class MissionRuns:
    """A mission's runs, newest first, and what could not be read."""

    mission: str
    runs: list[Run]
    problems: list[str]
    #: A registry holding them all (`find_run`, `Run.config`), while open.
    root: Path
    #: Where they were read, for people: the mission's records on its host,
    #: else this machine's registry.
    where: str
    #: The mission's own records were read on its host.
    from_host: bool


# Exit 3: the mission recorded none; 4: its directory cannot be read. A record that
# grows while it is read is read as far as it was written.
_READ = 'cd "$1" || exit 4; [ -d "$2" ] || exit 3; LC_ALL=C tar -czf - "$2" | base64'


def _copy_from_host(executor, batch_dir: str, into: Path, problems: list[str]) -> bool:
    """The mission's records, into the folder `into`; False: it has none.
    What could not be read of them is added to `problems`."""
    result = executor.run(["sh", "-c", _READ, "sh", batch_dir, RUN_RECORDS])
    if result.status == 3:
        return False
    if result.status != 0:
        raise HpcError(f"reading {batch_dir}/{RUN_RECORDS} failed: {result.stderr.strip()}")
    try:
        with tarfile.open(fileobj=io.BytesIO(base64.b64decode(result.stdout)), mode="r:gz") as archive:
            archive.extractall(into, filter="data")
    except (ValueError, tarfile.TarError, OSError, EOFError) as error:
        raise HpcError(f"{batch_dir}/{RUN_RECORDS} could not be read ({type(error).__name__}: {error})") from None
    problems += [line for line in result.stderr.splitlines()
                 if line.startswith("tar: ") and "changed as we read it" not in line]
    return True


def _copy_from_registry(registry: Path, mission: str, into: Path) -> None:
    """This machine's recorded runs naming `mission`, beside those there."""
    runs, _ = list_runs(registry)
    for run in runs:
        target = into / run.run_id
        if run.launch.get("batch_id") != mission or target.exists():
            continue
        shutil.copytree(run.directory, target)
        for session in run.sessions:
            config = registry / CONFIGS / f"{session.get('config_sha256')}.yaml"
            if config.is_file():
                (into / CONFIGS).mkdir(exist_ok=True)
                shutil.copyfile(config, into / CONFIGS / config.name)


@contextmanager
def mission_runs(mission: str, *, receipts_dir: Path | None, selection: HostSelection, report: Reporter,
                 registry: Path | None = None) -> Iterator[MissionRuns]:
    """`mission`'s runs (read when entered, gone when left). Its host is
    asked when it has a receipt here; what could not be read there is a
    problem, and the registry's runs (`registry`; None: this machine's) are
    given. NotFound: no receipt, and the registry is turned off."""
    registry = registry if registry is not None else registry_dir()
    problems: list[str] = []
    try:
        _, receipt = load_receipt(mission, receipts_dir)
    except NotFound:
        if registry is None:
            raise
        receipt = None
    mission_id = mission if receipt is None else receipt["batch_id"]
    with tempfile.TemporaryDirectory(prefix="naavik-runs-") as folder:
        root = Path(folder, RUN_RECORDS)
        root.mkdir()
        where = str(registry) if registry is not None else f"{receipt['batch_dir']}/{RUN_RECORDS}"
        from_host = False
        if receipt is not None and receipt.get("staged"):
            try:
                host, _, _ = receipt_host(receipt, selection, report)
                require_tools(*host.tools(transfer=False))
                from_host = _copy_from_host(target_ports(host, report).executor, receipt["batch_dir"],
                                            Path(folder), problems)
                if from_host:
                    where = f"{host}:{receipt['batch_dir']}/{RUN_RECORDS}"
            except HpcError as error:
                problems.append(f"the runs recorded on the mission's host could not be read: {error}")
        if registry is not None:
            _copy_from_registry(Path(registry), mission_id, root)
        runs, unread = list_runs(root)
        yield MissionRuns(mission_id, runs, problems + unread, root, where, from_host)


def local_registries(receipts_dir: Path | None = None) -> list[Path]:
    """Every registry of runs on this machine: its own (when on), and those
    of the missions launched on it whose folders are here (`launch_place`)."""
    from naavik.launcher.services.batches import load_receipts
    from naavik.launcher.services.launch_place import launch_place
    from naavik.launcher.services.receipt import default_receipts_dir
    from naavik.launcher.services.status import receipt_problem

    own = registry_dir()
    found = [own] if own is not None else []
    for view in load_receipts(str(receipts_dir or default_receipts_dir())):
        if receipt_problem(view.receipt) or view.host is None or not view.host.is_local:
            continue
        records = Path(view.receipt["batch_dir"], RUN_RECORDS)
        if records.is_dir() and launch_place(view.receipt).target is not None:
            found.append(records)
    return found
