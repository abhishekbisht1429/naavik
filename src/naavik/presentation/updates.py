"""Updates of curves that are shown: the cursor that says what was read, and
how an update is applied.

A cursor holds which curves were asked for (quantity, range, bucket width)
and how far each session's store was read. An update asked with it holds
the buckets that hold a value recorded since, each as it is now: an appended
value changes the last bucket, a resumed run changes earlier ones. The
buckets replace those shown, by their start; a bucket such a value left with
nothing to show is named as removed. Merging new values into what is shown
would keep a value a resume replaced.
"""

from __future__ import annotations

import base64
import binascii
import json
from dataclasses import replace

from naavik.presentation.presentations import Curves, CurvesUpdate


def apply_update(shown: Curves, update: CurvesUpdate) -> Curves:
    """`shown` brought up to date by `update`: what `curves` gives now."""
    if update.reset:
        if update.curves is None:
            raise ValueError("a reset holds the curves that replace the ones shown")
        return update.curves
    lines = {line.session_id: line for line in update.lines}
    bands = {band.group: band for band in update.bands}
    unknown = sorted(set(lines) - {line.session_id for line in shown.lines}) \
        + sorted(set(bands) - {band.group for band in shown.bands})
    if unknown:
        raise ValueError(f"the update is of other curves: it changes {', '.join(unknown)}, which these do not have")
    return replace(shown, lines=tuple(_replaced(line, lines.get(line.session_id)) for line in shown.lines),
                   bands=tuple(_replaced(band, bands.get(band.group)) for band in shown.bands),
                   notes=update.notes, cursor=update.cursor)


def _replaced(shown, changed):
    """A line or band with the buckets `changed` holds replaced or added,
    and the ones it says hold nothing now taken away."""
    if changed is None:
        return shown
    buckets = {bucket.start: bucket for bucket in shown.buckets if bucket.start not in changed.removed}
    buckets.update((bucket.start, bucket) for bucket in changed.buckets)
    return replace(changed, buckets=tuple(buckets[start] for start in sorted(buckets)), removed=())


# -- the cursor: what was read, and of which curves -----------------------------------------


def encoded(read: dict) -> str:
    return base64.urlsafe_b64encode(json.dumps(read, separators=(",", ":")).encode()).decode()


def decoded(cursor: str | None) -> dict | None:
    """What `cursor` holds; None when it is not one of ours."""
    if not cursor or not isinstance(cursor, str):
        return None
    try:
        read = json.loads(base64.urlsafe_b64decode(cursor.encode()))
        return {"quantity": str(read["quantity"]), "width": int(read["width"]), "first": read["first"],
                "last": read["last"],
                "sessions": [[str(session_id), str(identity), int(position)]
                             for session_id, identity, position in read["sessions"]]}
    except (ValueError, TypeError, KeyError, binascii.Error):
        return None


def continues(since: dict, request: dict, read_to: list) -> bool:
    """Whether what `since` was read of are these curves, further on: the
    same quantity, range and bucket width, the same sessions and stores."""
    if any(since[name] != request[name] for name in request) or len(since["sessions"]) != len(read_to):
        return False
    return all(session_id == now_id and identity == now_identity
               for (session_id, identity, _), (now_id, now_identity, _) in zip(since["sessions"], read_to))


__all__ = ["apply_update", "continues", "decoded", "encoded"]
