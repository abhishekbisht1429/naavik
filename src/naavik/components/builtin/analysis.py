from __future__ import annotations

from typing import TYPE_CHECKING

from naavik.components import hook
from naavik.components.builtin.observability import LOGGER_DEPRECATION, Logger, MetricsRecorder

if TYPE_CHECKING:
    from naavik.session import Session


@hook("logger", session_type="analysis", deprecated=LOGGER_DEPRECATION)
class AnalysisLogger(Logger):
    """Deprecated: `metrics_recorder` replaces it."""

    def pre_iteration_callback(self, session: Session) -> None:
        self.print(
            f"Analysis iteration {session.iteration}/"
            f"{session.session_config.max_iterations}"
        )


@hook("metrics_recorder", session_type="analysis")
class AnalysisMetricsRecorder(MetricsRecorder):
    """`metrics_recorder` in analysis sessions: its line reads "Analysis
    iteration i/max", as the analysis logger's did."""

    line_prefix = "Analysis iteration"
