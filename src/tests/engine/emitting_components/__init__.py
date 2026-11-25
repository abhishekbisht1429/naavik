"""The integration components plus steps that emit through the
`event_emitter` resource, or warn and log: a package the engine's workers
import (they are spawned)."""

import logging
import time
import warnings

from naavik.components import Step, requires_resource, requires_step, step
from tests.events.helpers import Step as StepEvent
from tests.integration import integration_training_components  # noqa: F401 (registers)


@requires_resource("event_emitter")
@requires_step("integration_loss")
@step("emitting_step")
class EmittingStep(Step):
    def run(self, session):
        self.get_dependency("event_emitter").emit(StepEvent(session.iteration))


@requires_step("integration_loss")
@step("warning_step")
class WarningStep(Step):
    """Warns and logs the same thing every iteration."""

    def run(self, session):
        warnings.warn("a step warned", UserWarning)
        logging.getLogger(__name__).warning("a step logged")


@requires_resource("event_emitter")
@requires_step("integration_loss")
@step("stall_then_emit_step")
class StallThenEmitStep(Step):
    """Stalls (`seconds`) long enough for the engine to stop the run, then
    emits `count` events: more than a pipe holds unread."""

    def __init__(self, config: dict):
        self.config = dict(config)

    def run(self, session):
        time.sleep(self.config["seconds"])
        emitter = self.get_dependency("event_emitter")
        for index in range(self.config["count"]):
            emitter.emit(StepEvent(index))
