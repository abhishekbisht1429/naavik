"""Built-in component implementations registered by the component package."""

from naavik.components.builtin.checkpointing import CheckpointSaved, Checkpointer
from naavik.components.builtin.analysis import AnalysisLogger, AnalysisMetricsRecorder
from naavik.components.builtin.computation import (
    AnalysisForward,
    Compute,
    Forward,
    LoadBatch,
)
from naavik.components.builtin.data import (
    AnalysisDataManager,
    DataManager,
)
from naavik.components.builtin.data_recording import DataRecorder, SessionDataSaved
from naavik.components.builtin.diagram import ModelDiagram
from naavik.components.builtin.event_emitter import EventEmitter
from naavik.components.builtin.distributed import DDPResource
from naavik.components.builtin.fine_tuning import (
    BackboneWithHead,
    FineTunedModel,
    ModulePart,
)
from naavik.components.builtin.layer_inspection import (
    LayerCapture,
    LayerInspector,
)
from naavik.components.builtin.model import TrainedModel
from naavik.components.builtin.observability import (
    Logger,
    MetricsRecorder,
    Tensorboard,
    TensorboardSummaries,
    Timer,
)
from naavik.components.builtin.optimization import (
    Backward,
    ClipGradients,
    ForwardContext,
    FreezeGradients,
    GradientProcessor,
    OptimizerResource,
    OptimizerStep,
)
from naavik.components.builtin.profiling import Profiler
from naavik.components.builtin.self_supervised import (
    DINOLoss,
    EMATeacher,
    EMAUpdate,
    MultiView,
    ProjectionHead,
)
from naavik.components.builtin.transformer import (
    AttentionPooledEncoder,
    PatchTransformer,
    PooledPatchTransformer,
)

__all__ = [
    "AnalysisDataManager",
    "AnalysisForward",
    "AnalysisLogger",
    "AnalysisMetricsRecorder",
    "AttentionPooledEncoder",
    "BackboneWithHead",
    "Backward",
    "CheckpointSaved",
    "Checkpointer",
    "ClipGradients",
    "Compute",
    "DataManager",
    "DataRecorder",
    "DDPResource",
    "DINOLoss",
    "EMATeacher",
    "EMAUpdate",
    "EventEmitter",
    "FineTunedModel",
    "Forward",
    "ForwardContext",
    "FreezeGradients",
    "GradientProcessor",
    "LayerCapture",
    "LayerInspector",
    "LoadBatch",
    "Logger",
    "MetricsRecorder",
    "ModelDiagram",
    "ModulePart",
    "MultiView",
    "OptimizerResource",
    "OptimizerStep",
    "PatchTransformer",
    "PooledPatchTransformer",
    "Profiler",
    "ProjectionHead",
    "SessionDataSaved",
    "Tensorboard",
    "TensorboardSummaries",
    "Timer",
    "TrainedModel",
]
