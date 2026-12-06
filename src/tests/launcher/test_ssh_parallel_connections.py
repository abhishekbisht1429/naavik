"""Several SSH connections to one host at once, for commands run at the same
time (transfers in parallel): numbered, each shared, opened and ended as a
host's one connection is, and used by other naavik processes too; fewer
where a new one cannot be opened. An upload of a directory runs that many
rsyncs at once over them, in parts, and tells how far all of it is."""

from __future__ import annotations

import json
import os
import subprocess
import sys
from pathlib import Path

import pytest

import naavik
from naavik.launcher.config.schema import DEFAULT_UPLOAD_STREAMS, parse_profiles
from naavik.launcher.errors import HpcError, PlanError
from naavik.launcher.ports.ssh import (
    RsyncTransfer,
    SshExecutor,
    parallel_ssh_options,
    shared_connections,
    ssh_options,
    ssh_options_for_long_commands,
    upload_parts,
)
from tests.hpc.batch_repo import PROFILE
from tests.launcher.test_ssh_round_trips import calls, kinds, ssh  # noqa: F401 (the fake ssh fixture)


@pytest.fixture(autouse=True)
def state(tmp_path, monkeypatch):
    monkeypatch.setenv("XDG_STATE_HOME", str(tmp_path / "state"))
    yield
    shared_connections.close()


def control_path(options: tuple[str, ...]) -> str | None:
    paths = [option.split("=", 1)[1] for option in options if option.startswith("ControlPath=")]
    return paths[-1] if paths else None


# Connections ------------------------------------------------------------------------


def test_parallel_commands_get_connections_of_their_own_and_the_first_is_everyones(ssh, tmp_path):  # noqa: F811
    connections = parallel_ssh_options(ssh, "cluster", 3)
    paths = [control_path(options) for options in connections]
    assert len(set(paths)) == 3 and None not in paths
    assert paths[0] == control_path(ssh_options(ssh, "cluster"))           # what every other command uses
    assert kinds(tmp_path) == ["opened"] * 3
    assert [control_path(options) for options in parallel_ssh_options(ssh, "cluster", 3)] == paths
    assert kinds(tmp_path) == ["opened"] * 3                               # kept open: none opened again
    shared_connections.close()
    assert kinds(tmp_path)[-3:] == ["closed"] * 3


def test_a_command_can_ask_for_a_numbered_connection(ssh, tmp_path):  # noqa: F811
    second = control_path(ssh_options(ssh, "cluster", connection=1))
    assert second == control_path(parallel_ssh_options(ssh, "cluster", 2)[1])
    assert second != control_path(ssh_options(ssh, "cluster"))
    with pytest.raises(ValueError, match="connection must be an integer >= 0"):
        ssh_options(ssh, "cluster", connection=-1)


@pytest.mark.parametrize("count", [0, -2, 1.5, True])
def test_a_count_of_connections_must_be_a_positive_integer(ssh, count):  # noqa: F811
    with pytest.raises(ValueError, match="count must be an integer >= 1"):
        parallel_ssh_options(ssh, "cluster", count)


def test_only_one_connection_where_none_can_be_shared(ssh, tmp_path, monkeypatch):  # noqa: F811
    monkeypatch.setenv("FAKE_SSH_NO_SHARING", "1")
    (only,) = parallel_ssh_options(ssh, "cluster", 4)
    assert control_path(only) is None                                      # each command logs in itself


def test_only_one_connection_where_the_users_configuration_keeps_its_own(ssh, tmp_path, monkeypatch):  # noqa: F811
    monkeypatch.setenv("FAKE_SSH_CONFIG", "controlpath ~/.ssh/cm-%C;controlmaster auto")
    assert len(parallel_ssh_options(ssh, "cluster", 4)) == 1
    assert "opened" not in kinds(tmp_path)


OTHER_PROCESS = ("import json, sys; from naavik.launcher.ports.ssh import parallel_ssh_options; "
                 "print(json.dumps(parallel_ssh_options(tuple(sys.argv[2:]), sys.argv[1], 2)))")


def test_another_process_uses_the_recorded_processs_parallel_connections(ssh, tmp_path):  # noqa: F811
    shared_connections.share_with_other_processes()
    mine = [control_path(options) for options in parallel_ssh_options(ssh, "cluster", 2)]
    source = os.path.dirname(os.path.dirname(naavik.__file__))
    result = subprocess.run([sys.executable, "-c", OTHER_PROCESS, "cluster", *ssh], capture_output=True,
                            text=True, env={**os.environ, "PYTHONPATH": source}, timeout=60, check=True)
    theirs = [control_path(tuple(options)) for options in json.loads(result.stdout)]
    assert theirs == mine
    assert kinds(tmp_path).count("opened") == 2                            # the other process opened none


# Parts --------------------------------------------------------------------------------


def tree(root: Path, files: dict[str, str]) -> Path:
    for name, text in files.items():
        (root / name).parent.mkdir(parents=True, exist_ok=True)
        (root / name).write_text(text)
    return root


def test_a_directory_is_split_by_its_folders_deep_enough_for_the_parts_wanted(tmp_path):
    source = tree(tmp_path / "data", {
        f"{split}/{label}/{index}.jpg": "x" for split in ("train", "val") for label in "abc" for index in range(2)
    } | {"README": "x"})
    parts = upload_parts(str(source), 4)
    assert sorted(name for part in parts for name in part) == [
        "README", "train/a", "train/b", "train/c", "val/a", "val/b", "val/c"]
    assert len(parts) == 4 and all(parts)
    assert upload_parts(str(source), 2) == [["README", "val"], ["train"]]   # enough at the top


def test_a_split_looks_three_levels_down_at_most(tmp_path):
    source = tree(tmp_path / "data", {"a/b/c/d/e.txt": "x", "a/b/c/f/g.txt": "x"})
    assert upload_parts(str(source), 8) == [["a/b/c"]]


# Uploads --------------------------------------------------------------------------------


def ssh_tree(root: Path) -> dict[str, str]:
    return {str(path.relative_to(root)): path.read_text() for path in sorted(root.rglob("*")) if path.is_file()}


DATA = {f"{label}/{index}.bin": label * (index + 1) * 100 for label in "abcdef" for index in range(3)} | {
    "top.txt": "top"}


def test_a_directory_is_uploaded_in_several_streams_and_said_how_far_all_of_it_is(ssh, tmp_path):  # noqa: F811
    source = tree(tmp_path / "data", DATA)
    size = sum(len(text) for text in DATA.values())
    remote = tmp_path / "host" / "datasets" / "key" / "data"
    lines, told = [], []
    transfer = RsyncTransfer("cluster", ssh=ssh, report=lines.append, amounts=told.append, upload_streams=3)

    assert transfer.sync(str(source), str(remote), size=size) == size
    assert ssh_tree(remote) == DATA
    assert told[-1].finished and told[-1].bytes_in_place == size and told[-1].destination == str(remote)
    assert lines[-1].startswith(f"upload to cluster:{remote} finished: 3.5 KiB in place in 3 streams; "
                                f"{len(DATA)} of {len(DATA)} files sent now, 0 were already there")
    uploads = [call for call in calls(tmp_path) if call["kind"] == "shared"]
    assert len({call["options"]["ControlPath"] for call in uploads}) == 3

    transfer.sync(str(source), str(remote), size=size)                     # all there: nothing sent again
    assert lines[-1].endswith(f"0 of {len(DATA)} files sent now, {len(DATA)} were already there")


def test_an_upload_with_one_connection_runs_in_one_stream_and_says_why(ssh, tmp_path, monkeypatch):  # noqa: F811
    monkeypatch.setenv("FAKE_SSH_NO_SHARING", "1")
    source = tree(tmp_path / "data", DATA)
    lines = []
    transfer = RsyncTransfer("cluster", ssh=ssh, report=lines.append, upload_streams=4)
    transfer.sync(str(source), str(tmp_path / "host" / "data"))
    assert ssh_tree(tmp_path / "host" / "data") == DATA
    assert lines[0].startswith("uploading in one stream: only one SSH connection to cluster could be opened")


FAILING_RSYNC = r'''
import os, sys
listing = [arg.split("=", 1)[1] for arg in sys.argv if arg.startswith("--files-from=")]
if listing and any(line == "b" or line.startswith("b/") for line in open(listing[0]).read().splitlines()):
    sys.stderr.write("rsync: write failed: Disk quota exceeded\n"); sys.exit(11)
os.execvp("rsync", ["rsync", *sys.argv[1:]])
'''


def test_one_part_failing_fails_the_upload_with_its_error(ssh, tmp_path):  # noqa: F811
    rsync = tmp_path / "rsync"
    rsync.write_text(f"#!{sys.executable}\n{FAILING_RSYNC}")
    rsync.chmod(0o755)
    source = tree(tmp_path / "data", DATA)
    transfer = RsyncTransfer("cluster", ssh=ssh, rsync=str(rsync), upload_streams=2)
    with pytest.raises(HpcError, match="Disk quota exceeded"):
        transfer.sync(str(source), str(tmp_path / "host" / "data"))


@pytest.mark.parametrize("streams", [0, -1, "4", True])
def test_upload_streams_must_be_a_positive_integer(streams):
    with pytest.raises(ValueError, match="upload_streams must be an integer >= 1"):
        RsyncTransfer("cluster", upload_streams=streams)


# The host's setting ----------------------------------------------------------------------


def host(**changes):
    data = json.loads(json.dumps(PROFILE))
    data["profiles"]["cluster"].update(changes)
    return parse_profiles(data, "cluster", "hosts.yaml")


def test_a_hosts_upload_streams_is_read_with_a_default():
    assert host().upload_streams == DEFAULT_UPLOAD_STREAMS == 4
    assert host(upload_streams=8).upload_streams == 8


@pytest.mark.parametrize("value", [0, "4", 1.5])
def test_a_hosts_upload_streams_must_be_a_positive_integer(value):
    with pytest.raises(PlanError, match="upload_streams must be an integer >= 1"):
        host(upload_streams=value)


# Connection 0 is for short commands -------------------------------------------------------


def test_long_commands_get_connections_of_their_own_never_the_short_commands_one(ssh, tmp_path):  # noqa: F811
    short = control_path(ssh_options(ssh, "cluster"))
    long = [control_path(options) for options in ssh_options_for_long_commands(ssh, "cluster", 3)]
    assert len(set(long)) == 3 and None not in long and short not in long
    assert [control_path(options) for options in ssh_options_for_long_commands(ssh, "cluster", 3)] == long
    assert kinds(tmp_path) == ["opened"] * 4                                # kept open: none opened again


def test_where_no_connection_of_their_own_can_be_had_long_commands_run_as_every_command(ssh, tmp_path,  # noqa: F811
                                                                                       monkeypatch):
    monkeypatch.setenv("FAKE_SSH_NO_SHARING", "1")
    (only,) = ssh_options_for_long_commands(ssh, "cluster", 4)
    assert control_path(only) is None


@pytest.mark.parametrize("count", [0, -2, 1.5, True])
def test_a_count_of_long_command_connections_must_be_a_positive_integer(ssh, count):  # noqa: F811
    with pytest.raises(ValueError, match="count must be an integer >= 1"):
        ssh_options_for_long_commands(ssh, "cluster", count)


def test_parallel_ssh_options_is_deprecated_and_still_starts_with_connection_0(ssh):  # noqa: F811
    with pytest.warns(DeprecationWarning, match="ssh_options_for_long_commands"):
        first = parallel_ssh_options(ssh, "cluster", 2)[0]
    assert control_path(first) == control_path(ssh_options(ssh, "cluster"))


@pytest.mark.parametrize("streams", [1, 3])
def test_an_upload_never_runs_over_the_short_commands_connection(ssh, tmp_path, streams):  # noqa: F811
    source = tree(tmp_path / "data", DATA)
    short = control_path(ssh_options(ssh, "cluster"))
    RsyncTransfer("cluster", ssh=ssh, upload_streams=streams).sync(str(source), str(tmp_path / "host" / "data"))
    assert ssh_tree(tmp_path / "host" / "data") == DATA
    used = {call["options"]["ControlPath"] for call in calls(tmp_path) if call["kind"] == "shared"}
    assert used and short not in used and len(used) == streams


def test_downloads_never_run_over_the_short_commands_connection(ssh, tmp_path):  # noqa: F811
    remote = tree(tmp_path / "host" / "results", {"a/log.txt": "a", "b/log.txt": "b"})
    short = control_path(ssh_options(ssh, "cluster"))
    transfer = RsyncTransfer("cluster", ssh=ssh)
    transfer.pull_tree(str(remote), str(tmp_path / "here" / "tree"))
    transfer.fetch(str(remote), ["a/log.txt"], str(tmp_path / "here" / "fetched"))
    assert ssh_tree(tmp_path / "here" / "tree") == {"a/log.txt": "a", "b/log.txt": "b"}
    assert ssh_tree(tmp_path / "here" / "fetched") == {"a/log.txt": "a"}
    used = {call["options"]["ControlPath"] for call in calls(tmp_path) if call["kind"] == "shared"}
    assert used and short not in used
