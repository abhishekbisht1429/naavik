from __future__ import annotations

from typing import TYPE_CHECKING

from naavik.components import hook
from naavik.components.builtin.data_recording import DataRecorder
from naavik.components.builtin.observability import LOGGER_DEPRECATION, Logger

if TYPE_CHECKING:
    from naavik.session import Session


@hook("logger", session_type="analysis", deprecated=LOGGER_DEPRECATION)
class AnalysisLogger(Logger):
    """Deprecated: `data_recorder.scalars` replaces it."""

    def pre_iteration_callback(self, session: Session) -> None:
        self.print(
            f"Analysis iteration {session.iteration}/"
            f"{session.session_config.max_iterations}"
        )


@hook("data_recorder", session_type="analysis")
class AnalysisDataRecorder(DataRecorder):
    """`data_recorder` in analysis sessions: its scalars' line reads
    "Analysis iteration i/max", as the analysis logger's did."""

    line_prefix = "Analysis iteration"
