from collections.abc import Mapping
from typing import TYPE_CHECKING, Any

from naavik.components.epochs import EpochSource
from naavik.session.config import RUN_LENGTH_FIELDS, SessionConfig, run_length_field

if TYPE_CHECKING:
    from naavik.session.components import SessionComponents


#: The resource a session asks how many iterations its epochs take.
EPOCH_SOURCE_NAME = "data_manager"


def resolve_session_config(
        settings: Mapping[str, Any],
        *,
        session_dir: str,
        components: "SessionComponents",
        run_length: tuple[str, ...] = RUN_LENGTH_FIELDS,
) -> SessionConfig:
    """The `SessionConfig` of normalized `settings`, its length resolved.

    The one place a run length becomes `max_iterations`: building a session
    and extending one both come here, after the components exist, so a
    length given in epochs is counted by the data that will run them.
    `run_length`: the fields the session takes its length by
    (`Session.run_length_fields`). A session that takes none runs one pass:
    one epoch of its `data_manager`, or one iteration when it has none.
    """
    epochs = None
    if not run_length:
        if components.has_resource(EPOCH_SOURCE_NAME):
            epochs = 1
            max_iterations = _counted(_epoch_source(components, _ONE_PASS), epochs)
        else:
            max_iterations = 1
    elif run_length_field(settings) == "epochs":
        epochs = settings["epochs"]
        max_iterations = _counted(_epoch_source(components, _EPOCHS_GIVEN), epochs)
    else:
        max_iterations = settings["max_iterations"]
    return SessionConfig(
        rng_seed=settings["rng_seed"],
        session_dir=session_dir,
        max_iterations=max_iterations,
        epochs=epochs,
    )


#: Who asks the data manager to count, and what else the session could do:
#: a length given in epochs, and the one pass of a session that takes none.
_EPOCHS_GIVEN = ("session_config.epochs", "; configure one or give session_config.max_iterations instead",
                 ", or give session_config.max_iterations instead")
_ONE_PASS = ("A session that runs one pass of its data", "", "")


def _counted(source: EpochSource, epochs: int) -> int:
    """How many iterations `source` says `epochs` epochs take."""
    max_iterations = source.iterations_for_epochs(epochs)
    if (
            not isinstance(max_iterations, int)
            or isinstance(max_iterations, bool)
            or max_iterations < 0
    ):
        raise TypeError(
            f"{EPOCH_SOURCE_NAME}.iterations_for_epochs({epochs}) "
            "returned "
            f"{max_iterations!r}; it must return a non-negative integer"
        )
    return max_iterations


def _epoch_source(components: "SessionComponents", asking: tuple[str, str, str]) -> EpochSource:
    who, without, uncounted = asking
    if not components.has_resource(EPOCH_SOURCE_NAME):
        raise ValueError(
            f"{who} needs a "
            f"'{EPOCH_SOURCE_NAME}' resource to count the epochs, and this "
            f"session has none{without}"
        )
    source = components.get_resource(EPOCH_SOURCE_NAME)
    if not isinstance(source, EpochSource):
        raise TypeError(
            f"{who} needs '{EPOCH_SOURCE_NAME}' to count "
            f"epochs, but {type(source).__name__} is not an EpochSource; "
            "subclass naavik.components.EpochSource and "
            f"implement iterations_for_epochs{uncounted}"
        )
    return source
