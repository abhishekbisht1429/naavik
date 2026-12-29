from collections.abc import Mapping

from naavik.session.base import Session
from naavik.session.config import ANALYSIS_SESSION_TYPE
from naavik.session.registry import register_session_type


@register_session_type(ANALYSIS_SESSION_TYPE)
class AnalysisSession(Session):
    """Analysis workflow driven by a trained-model session checkpoint.

    It takes no run length: it runs one pass, the batches of its
    `data_manager` once, or its steps once when it has none."""

    run_length_fields = ()

    @classmethod
    def _replaced_defaults(cls) -> Mapping[str, str]:
        return {"data_recorder": "logger"}            # logger is deprecated

    @classmethod
    def _default_component_configs(cls) -> Mapping[str, Mapping]:
        return {
            "trained_model": {},
            "data_recorder": {"scalars": {"call_every": 10}},
        }

    def __init__(self, config: dict):
        if isinstance(config, Mapping) and "model_checkpoint_path" in config:
            raise ValueError(
                "The top-level 'model_checkpoint_path' entry is no longer "
                "supported. Configure "
                "'trained_model.model_checkpoint_path' instead."
            )
        super().__init__(config)
