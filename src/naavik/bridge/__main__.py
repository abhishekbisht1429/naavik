"""`naavik bridge [--port PORT] [--no-browser]`: start the bridge on
127.0.0.1 (never another address) with a token made for this start.

One bridge per user: the running one holds a lock on
`$XDG_STATE_HOME/naavik/bridge/bridge.lock` (mode 0600; it records the
pid, port and token), and a second start prints the running one's address
instead of starting. Use it from elsewhere through an SSH tunnel to the port.
"""

from __future__ import annotations

import argparse
import contextlib
import fcntl
import json
import os
import signal
import socket
import threading
import sys
import webbrowser
from pathlib import Path

from naavik.paths import app_dir

#: The port when `--port` is not given (0: any free port).
DEFAULT_PORT = 8790
#: The only address the bridge listens on (security rule 1).
ADDRESS = "127.0.0.1"


#: Seconds the requests still open when the bridge stops (Ctrl-C) have to
#: finish before they are ended: a followed stream never finishes by itself.
SHUTDOWN_GRACE = 2


def lock_path() -> Path:
    """The running bridge's lockfile."""
    return app_dir("state") / "bridge" / "bridge.lock"


def bridge_url(port: int, token: str) -> str:
    """The address to open: the token in the fragment, which a browser
    never sends to the server."""
    return f"http://{ADDRESS}:{port}/#token={token}"


def _parser(prog: str) -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(prog=prog, description="Start the control room's bridge on "
                                     f"{ADDRESS}, for this repository.")
    parser.add_argument("--port", type=int, default=DEFAULT_PORT,
                        help=f"port to listen on (default {DEFAULT_PORT}; 0 picks a free one)")
    parser.add_argument("--no-browser", action="store_true", help="do not open a browser")
    return parser


def main(argv: list[str] | None = None, prog: str = "naavik bridge") -> int:
    args = _parser(prog).parse_args(argv)
    try:
        import uvicorn

        from naavik.bridge.api import BridgeSettings, create_app
        from naavik.bridge.api.auth import new_token
    except ImportError as error:
        print(f"{prog}: needs the bridge's dependencies ({error.name} is missing): "
              "pip install 'naavik[bridge]'", file=sys.stderr)
        return 2
    from naavik.bridge import web
    from naavik.component_services import services_for
    from naavik.launcher.ports.ssh import shared_connections
    from naavik.launcher.errors import HpcError
    from naavik.launcher.ports.repository import GitRepository

    try:
        repository = GitRepository(Path.cwd()).root
    except HpcError as error:
        print(f"{prog}: {error}; start it inside the repository it serves", file=sys.stderr)
        return 2
    with _single_bridge(prog) as claim:
        if claim is None:
            return 1
        try:
            listener = socket.create_server((ADDRESS, args.port))
        except OSError as error:
            print(f"{prog}: cannot listen on {ADDRESS}:{args.port}: {error.strerror}", file=sys.stderr)
            return 1
        port = listener.getsockname()[1]
        token = new_token()
        app = create_app(BridgeSettings(repository=repository), token=token, port=port)
        # The base process imports naavik while the bridge starts, so the
        # canvas's first question does not wait for it (ended at exit).
        services_for(repository).start()
        # The config histories are packed away from any save's path.
        threading.Thread(target=_tidy_histories, args=(repository,), daemon=True).start()
        # CLI commands run meanwhile use the bridge's SSH connections (no login).
        shared_connections.share_with_other_processes()
        web.mount(app)
        server = uvicorn.Server(uvicorn.Config(app, log_level="warning", lifespan="off",
                                               timeout_graceful_shutdown=SHUTDOWN_GRACE))
        # uvicorn raises SIGTERM again once it has shut down; exiting on it
        # (rather than dying) clears the lockfile on the way out.
        signal.signal(signal.SIGTERM, lambda *_: sys.exit(0))
        # The socket already accepts connections. Publish its address only
        # once the shared SSH record and shutdown handler are in place.
        claim(port, token)
        url = bridge_url(port, token)
        print(f"naavik bridge for {repository}\n  {url}\n"
              f"from another machine: ssh -L {port}:{ADDRESS}:{port} <this host>, then open the "
              "same address there", flush=True)
        if not web.built():
            print(f"{prog}: the control room's UI is not built (its address shows how to build "
                  f"it): {web.BUILD_COMMAND}", file=sys.stderr, flush=True)
        if not args.no_browser:
            webbrowser.open(url)
        try:
            server.run(sockets=[listener])
        except KeyboardInterrupt:      # uvicorn raises Ctrl-C again once it has shut down
            pass
    return 0


def _tidy_histories(repository) -> None:
    """Tidy the repository's config histories (`config_files.versions.tidy`);
    a history that cannot be tidied now is tidied at another start."""
    from naavik.config_files.versions import tidy
    from naavik.launcher.errors import HpcError

    with contextlib.suppress(HpcError, OSError):
        tidy(repository)


@contextlib.contextmanager
def _single_bridge(prog: str):
    """Yields a function recording (port, token) in the held lockfile, or
    None when another bridge holds it (its address printed)."""
    path = lock_path()
    path.parent.mkdir(parents=True, exist_ok=True, mode=0o700)
    descriptor = os.open(path, os.O_RDWR | os.O_CREAT, 0o600)
    os.fchmod(descriptor, 0o600)
    try:
        try:
            fcntl.flock(descriptor, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            print(f"{prog}: a bridge is already running{_running(path)}", file=sys.stderr)
            yield None
            return

        def claim(port: int, token: str) -> None:
            os.ftruncate(descriptor, 0)
            os.pwrite(descriptor, json.dumps({"pid": os.getpid(), "port": port,
                                              "token": token}).encode(), 0)

        try:
            yield claim
        finally:
            os.ftruncate(descriptor, 0)
    finally:
        os.close(descriptor)


def _running(path: Path) -> str:
    try:
        held = json.loads(path.read_text())
        return f" (pid {held['pid']}): {bridge_url(held['port'], held['token'])}"
    except (OSError, ValueError, KeyError, TypeError):
        return f"; it holds {path}"


if __name__ == "__main__":
    sys.exit(main())
