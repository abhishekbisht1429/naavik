"""A value a session file leaves to whoever launches it: `ask_at_launch`.

A session file writes the plain word `ask_at_launch` where a value goes
(`lr: ask_at_launch`, `model_checkpoint_path: ask_at_launch`): it does not
say the value, and nothing runs until something else does. A mission's
recipe gives it (an override, a vary, or the place `from_mission` writes a
checkpoint at); a session file launched by itself is given it with
`--override PLACE=VALUE` (the control room's launch box asks for it). A
launch with a place still asked is refused where it is compiled
(`launcher.compile.compiler`), naming the place; a session built directly
from such a config is refused before anything is built (`refuse_asked`).
Checking the file as written (`check_session_config`) takes an asked place
as not yet given: no problem of its own, said in a note.

It stands for a value, of any kind; not for a key, nor for what the
session is made of (a component's name, `components_package`).
"""

from __future__ import annotations

from collections.abc import Iterator, Mapping, Sequence
from typing import Any

#: What a session file writes where the value is given at launch.
ASK_AT_LAUNCH = "ask_at_launch"


def is_asked(value: Any) -> bool:
    """Whether `value` is the word that leaves a place to the launch."""
    return isinstance(value, str) and value == ASK_AT_LAUNCH


def asked_in(value: Any, at: tuple = ()) -> Iterator[tuple]:
    """The place (keys and list positions from `value`'s top) of every value
    asked at launch in `value`, in the order it is written."""
    if is_asked(value):
        yield at
    elif isinstance(value, Mapping):
        for key, item in value.items():
            yield from asked_in(item, (*at, key))
    elif isinstance(value, (list, tuple)):
        for index, item in enumerate(value):
            yield from asked_in(item, (*at, index))


def place_text(at: Sequence) -> str:
    """A place as an override names it (`--override PLACE=VALUE`):
    `optimizer.kwargs.lr`, `transforms[0].size`, `layers[block.0]` (a key with
    a dot); in a component listed in a group, `checkpointer:checkpoint_every`."""
    from naavik.components.config import COMPONENT_GROUPS

    component = ""
    if len(at) > 2 and at[0] in COMPONENT_GROUPS:
        component, at = f"{at[1]}:", at[2:]
    text = ""
    for part in at:
        text += f"[{part}]" if isinstance(part, int) or "." in str(part) else f".{part}" if text else str(part)
    return component + text


def unanswered_problem(place: str) -> str:
    """What a session built directly says of a place still asked."""
    return (f"{place} is asked at launch ({ASK_AT_LAUNCH}): a launch gives it (a mission's override or vary, "
            f"or --override {place}=VALUE on naavik run or naavik launch --session); "
            "a session built directly needs the value itself")


def refuse_asked(config: Any) -> None:
    """Raise ValueError naming every place of `config` still asked at
    launch: nothing can be built from a value nobody gave."""
    asked = [place_text(at) for at in asked_in(config)]
    if len(asked) == 1:
        raise ValueError(unanswered_problem(asked[0]))
    if asked:
        raise ValueError(f"{', '.join(asked)} are asked at launch ({ASK_AT_LAUNCH}): a launch gives each "
                         "(a mission's override or vary, or --override PLACE=VALUE on naavik run or "
                         "naavik launch --session); a session built directly needs the values themselves")
