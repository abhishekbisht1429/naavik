"""`naavik bridge`: it serves on 127.0.0.1 with a per-start token, one
bridge per user, and a second start points to the running one."""

import json
import os
import shlex
import socket
import subprocess
import sys
import time

import pytest

import naavik

pytest.importorskip("fastapi")
httpx = pytest.importorskip("httpx")


@pytest.fixture
def repository(tmp_path):
    folder = tmp_path / "repo"
    folder.mkdir()
    subprocess.run(["git", "init", "-q", str(folder)], check=True)
    return folder


@pytest.fixture
def environment(tmp_path):
    # The bridge runs in the repository it serves: naavik from where this test imports it.
    source = os.path.dirname(os.path.dirname(naavik.__file__))
    path = os.pathsep.join(filter(None, [source, os.environ.get("PYTHONPATH")]))
    return {**os.environ, "XDG_STATE_HOME": str(tmp_path / "state"), "PYTHONPATH": path}


def start(repository, environment, *arguments):
    return subprocess.Popen([sys.executable, "-m", "naavik.cli", "bridge", *arguments],
                            cwd=repository, env=environment, stdout=subprocess.PIPE,
                            stderr=subprocess.PIPE, text=True)


def run(repository, environment, *arguments):
    return subprocess.run([sys.executable, "-m", "naavik.cli", "bridge", "--no-browser", *arguments],
                          cwd=repository, env=environment, capture_output=True, text=True, timeout=60)


def held(environment):
    lock = os.path.join(environment["XDG_STATE_HOME"], "naavik", "bridge", "bridge.lock")
    deadline = time.monotonic() + 30
    while time.monotonic() < deadline:
        try:
            text = open(lock).read()
        except FileNotFoundError:
            text = ""
        if text:
            entry = json.loads(text)
            try:
                with socket.create_connection(("127.0.0.1", entry["port"]), timeout=1):
                    return lock, entry
            except OSError:
                pass
        time.sleep(0.1)
    raise AssertionError("the bridge did not start")


def test_the_bridge_serves_once_per_user_and_cleans_up(repository, environment, tmp_path):
    opened = tmp_path / "opened"
    record = f"import sys; open({str(opened)!r}, 'w').write(sys.argv[1])"
    environment["BROWSER"] = f"{sys.executable} -c {shlex.quote(record)} %s"
    bridge = start(repository, environment, "--port", "0")
    try:
        lock, entry = held(environment)
        assert os.stat(lock).st_mode & 0o777 == 0o600
        assert entry["pid"] == bridge.pid
        base = f"http://127.0.0.1:{entry['port']}"
        meta = httpx.get(f"{base}/api/v1/meta", headers={"Authorization": f"Bearer {entry['token']}"})
        assert meta.status_code == 200 and meta.json()["repository"] == str(repository.resolve())
        assert httpx.get(f"{base}/api/v1/meta").status_code == 401
        second = run(repository, environment, "--port", "0")
        assert second.returncode == 1
        assert "already running" in second.stderr and f"#token={entry['token']}" in second.stderr
    finally:
        bridge.terminate()
        output, _ = bridge.communicate(timeout=30)
    url = f"http://127.0.0.1:{entry['port']}/#token={entry['token']}"
    assert url in output and opened.read_text() == url
    assert open(lock).read() == ""


def test_without_its_dependencies_the_bridge_names_the_extra(repository, environment, tmp_path):
    missing = tmp_path / "without-uvicorn" / "uvicorn"
    missing.mkdir(parents=True)
    (missing / "__init__.py").write_text(
        "raise ModuleNotFoundError(\"No module named 'uvicorn'\", name='uvicorn')\n")
    environment["PYTHONPATH"] = os.pathsep.join([str(missing.parent), environment["PYTHONPATH"]])
    result = run(repository, environment)
    assert result.returncode == 2
    assert "uvicorn is missing" in result.stderr and "naavik[bridge]" in result.stderr


def test_the_bridge_refuses_a_port_in_use(repository, environment):
    with socket.create_server(("127.0.0.1", 0)) as taken:
        result = run(repository, environment, "--port", str(taken.getsockname()[1]))
    assert result.returncode == 1 and "cannot listen on 127.0.0.1" in result.stderr


def test_the_bridge_starts_only_inside_a_repository(tmp_path, environment):
    result = run(tmp_path, environment)
    assert result.returncode == 2 and "not inside a Git repository" in result.stderr


def test_a_second_start_names_the_lockfile_when_it_cannot_read_it(repository, environment, tmp_path):
    import fcntl

    lock = tmp_path / "state" / "naavik" / "bridge" / "bridge.lock"
    lock.parent.mkdir(parents=True)
    with open(lock, "w") as handle:
        fcntl.flock(handle, fcntl.LOCK_EX)
        result = run(repository, environment)
    assert result.returncode == 1 and f"it holds {lock}" in result.stderr


def test_the_bridge_serves_its_page_and_says_when_the_ui_is_not_built(repository, environment):
    from naavik.bridge import web

    bridge = start(repository, environment, "--port", "0", "--no-browser")
    try:
        _, entry = held(environment)
        page = httpx.get(f"http://127.0.0.1:{entry['port']}/missions")
        assert page.status_code == 200 and "content-security-policy" in page.headers
    finally:
        bridge.terminate()
        _, errors = bridge.communicate(timeout=30)
    # The UI built here or not (`npm run build` writes it beside the package).
    assert ("UI is not built" in errors) == (not web.built())
    assert ("is not built" in page.text) == (not web.built())


def _children(pid: int) -> list[tuple[int, list[str]]]:
    """(pid, command line) of each process whose parent is `pid`."""
    found = []
    for entry in os.listdir("/proc"):
        try:
            with open(f"/proc/{entry}/stat") as status:
                parent = int(status.read().rsplit(") ", 1)[1].split()[1])
            if parent == pid:
                with open(f"/proc/{entry}/cmdline", "rb") as line:
                    found.append((int(entry), line.read().decode().split("\0")))
        except (OSError, ValueError, IndexError):
            continue
    return found


@pytest.mark.skipif(not os.path.isdir("/proc"), reason="reads the process table from /proc")
def test_the_bridge_starts_the_base_process_and_ends_it_with_itself(repository, environment):
    bridge = start(repository, environment, "--no-browser", "--port", "0")
    try:
        held(environment)
        [base] = [pid for pid, line in _children(bridge.pid)
                  if line[1:4] == ["-m", "naavik.component_services", "--base"]]
    finally:
        bridge.terminate()
        bridge.communicate(timeout=30)
    deadline = time.monotonic() + 10
    while os.path.exists(f"/proc/{base}") and time.monotonic() < deadline:
        time.sleep(0.1)
    assert not os.path.exists(f"/proc/{base}")


def test_the_bridge_records_its_ssh_connections_for_other_processes_while_it_runs(repository, environment):
    record = os.path.join(environment["XDG_STATE_HOME"], "naavik", "ssh", "connections.json")
    bridge = start(repository, environment, "--no-browser", "--port", "0")
    try:
        held(environment)
        recorded = json.loads(open(record).read())
        assert recorded["pid"] == bridge.pid
        assert open(os.path.join(recorded["folder"], "owner")).read() == str(bridge.pid)
        assert os.stat(record).st_mode & 0o777 == 0o600
    finally:
        bridge.terminate()
        bridge.communicate(timeout=30)
    assert not os.path.exists(record) and not os.path.exists(recorded["folder"])
