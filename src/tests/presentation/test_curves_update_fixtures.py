"""The curves update protocol, pinned between the core and the control room.

The control room applies an update to the curves it shows itself
(`applyCurvesUpdate` in `bridge-ui/src/api/presentation.ts`). This test
writes what the bridge serves -- curves shown, the update asked for with
their cursor, and the curves asked for anew -- for a few cases, and checks
the committed copy (`bridge-ui/src/api/fixtures/curves-updates.json`) is
exactly that. The UI's test checks that applying each update gives what
asking anew gives. A change to the protocol on either side then fails a
test. To write the file again after a deliberate change:
`NAAVIK_WRITE_FIXTURES=1 python -m pytest <this file>`."""

from __future__ import annotations

import json
import math
import os
from pathlib import Path

from naavik import events, presentation
from naavik.bridge.api.v1.presentation import CurvesUpdateView, PresentedCurvesView
from naavik.components.builtin.observability import SessionMetrics
from naavik.presentation import Budget, RecordedSession
from naavik.session.session_events import SESSION_EVENTS_FILE

FIXTURES = Path(__file__).resolve().parents[2].parent / "bridge-ui" / "src" / "api" / "fixtures" / "curves-updates.json"


def session(root: Path, name: str, group: str | None) -> RecordedSession:
    (root / name).mkdir(parents=True)
    return RecordedSession(name, str(root / name), group)


def record(recorded: RecordedSession, values) -> None:
    """One attempt of the session (one writer) recording `values`: (iteration, value) pairs."""
    with events.EventWriter(events.FileStore(f"{recorded.session_dir}/{SESSION_EVENTS_FILE}")) as writer:
        for iteration, value in values:
            writer.emit(SessionMetrics(iteration=iteration, values={"loss": value}))


def case(root: Path, name: str, before, after, budget: Budget) -> dict:
    """Curves shown after `before`, the update asked for once `after` is recorded too, and the curves asked anew."""
    sessions = [session(root / name, "a", "seeds"), session(root / name, "b", "seeds"), session(root / name, "alone", None)]
    for each, values in zip(sessions, before):
        record(each, values)
    shown = presentation.curves(sessions, "loss", budget=budget)
    for each, values in zip(sessions, after):
        if values:
            record(each, values)
    update = presentation.curves_update(sessions, "loss", shown.cursor, budget=budget)
    anew = presentation.curves(sessions, "loss", budget=budget)
    assert presentation.apply_update(shown, update) == anew          # the core's own law (U1), on these cases too
    served = lambda view, value: view.model_validate(value, from_attributes=True).model_dump(mode="json")  # noqa: E731
    return {"name": name, "shown": served(PresentedCurvesView, shown), "update": served(CurvesUpdateView, update),
            "anew": served(PresentedCurvesView, anew)}


def cursors_named(cases: list[dict]) -> list[dict]:
    """Each distinct cursor replaced by a name (`cursor 1`, ...): a cursor names the stores read, which differ
    from run to run; that two cursors are the same is what matters."""
    names: dict[str, str] = {}

    def renamed(value):
        if isinstance(value, dict):
            return {key: (names.setdefault(item, f"cursor {len(names) + 1}") if key == "cursor" and isinstance(item, str)
                          else renamed(item)) for key, item in value.items()}
        if isinstance(value, list):
            return [renamed(item) for item in value]
        return value

    return [renamed(each) for each in cases]


def cases(root: Path) -> list[dict]:
    wide = Budget(points=8)
    rising = [(iteration, 1 / iteration) for iteration in range(1, 5)]
    return cursors_named([
        case(root, "values appended", [rising, rising, rising[:2]],
             [[(5, 0.2), (6, 0.18)], [(5, 0.25)], [(3, 0.4)]], Budget()),
        case(root, "a resumed run records an iteration again, not finite", [rising, rising, rising],
             [[(4, math.nan)], [(4, math.nan)], []], Budget()),
        case(root, "nothing new", [rising, rising, rising], [[], [], []], Budget()),
        case(root, "so many appended that buckets widen: everything again", [rising, rising, rising],
             [[(iteration, 1 / iteration) for iteration in range(5, 60)], [], []], wide),
    ])


def test_the_committed_curves_updates_are_what_the_bridge_serves(tmp_path):
    written = cases(tmp_path)
    # Appended; a band's bucket taken away (no member has a finite value there now); nothing; everything again.
    kinds = [(each["update"]["reset"], bool(each["update"]["lines"]),
              any(band["removed"] for band in each["update"]["bands"])) for each in written]
    assert kinds == [(False, True, False), (False, True, True), (False, False, False), (True, False, False)]
    text = json.dumps(written, indent=1, sort_keys=True) + "\n"
    if os.environ.get("NAAVIK_WRITE_FIXTURES"):
        FIXTURES.parent.mkdir(parents=True, exist_ok=True)
        FIXTURES.write_text(text, encoding="utf-8")
    assert FIXTURES.read_text(encoding="utf-8") == text, (
        f"{FIXTURES} is not what the core serves now; if the protocol changed on purpose, write it again with "
        "NAAVIK_WRITE_FIXTURES=1 and change the UI's applyCurvesUpdate to match")
