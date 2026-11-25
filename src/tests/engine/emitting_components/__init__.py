"""The integration components plus a step that emits through the `events`
resource: a package the engine's workers import (they are spawned)."""

from naavik.components import Step, requires_resource, requires_step, step
from tests.events.helpers import Step as StepEvent
from tests.integration import integration_training_components  # noqa: F401 (registers)


@requires_resource("event_emitter")
@requires_step("integration_loss")
@step("emitting_step")
class EmittingStep(Step):
    def run(self, session):
        self.get_dependency("event_emitter").emit(StepEvent(session.iteration))
