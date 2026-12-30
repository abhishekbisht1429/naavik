"""Whether the torch installed has kernels for the GPU a run is given.

A torch build runs on the GPU architectures it was compiled for. On another
one it still sees the GPU, and fails at the first operation with an error that
names neither; so a run is stopped before anything is built, with both."""

from __future__ import annotations

import re

import torch

#: The first architecture CUDA 13 has kernels for; older GPUs need a CUDA 12 build.
_FIRST_OF_CUDA_13 = (7, 5)
_KERNELS = re.compile(r"\Asm_(\d+)(\d)[a-z]?\Z")


class UnsupportedGPUError(RuntimeError):
    """The torch installed has no kernels for the GPU."""


def check_gpu_support(device: torch.device) -> None:
    """Raise `UnsupportedGPUError` when the torch installed cannot run on the
    CUDA device `device`."""
    compiled = [(int(match[1]), int(match[2])) for match in map(_KERNELS.match, torch.cuda.get_arch_list()) if match]
    if not compiled:                                 # not an NVIDIA build: nothing is known
        return
    major, minor = torch.cuda.get_device_capability(device)
    # Kernels run on their own major version, from their minor one on.
    if any(built == major and least <= minor for built, least in compiled):
        return
    build = "cu126, whose last torch is 2.14" if (major, minor) < _FIRST_OF_CUDA_13 else "a newer one"
    raise UnsupportedGPUError(
        f"the torch installed ({torch.__version__}) cannot run on {torch.cuda.get_device_name(device)}: that GPU is "
        f"sm_{major}{minor}, and this build has kernels for "
        f"{', '.join(f'sm_{built}{least}' for built, least in sorted(compiled))}. It needs another build of torch "
        f"({build}). Where naavik builds the environment, name it as the host's torch_build and run "
        "`naavik update-requirements --torch-build <build>`; elsewhere install it from "
        "https://download.pytorch.org/whl/<build>")
