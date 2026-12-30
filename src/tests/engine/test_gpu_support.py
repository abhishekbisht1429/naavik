"""A run is stopped before anything is built where torch has no kernels for its GPU."""

import pytest
import torch

from naavik.engine.gpu_support import UnsupportedGPUError, check_gpu_support
from naavik.engine.worker import load_session_for_worker

GPU = torch.device("cuda", 0)
CU130 = ["sm_75", "sm_80", "sm_86", "sm_90", "sm_100", "sm_120"]
CU126 = ["sm_50", "sm_60", "sm_70", "sm_75", "sm_80", "sm_86", "sm_90"]


@pytest.fixture
def machine(monkeypatch):
    def of(capability, kernels, name="Some GPU"):
        monkeypatch.setattr(torch.cuda, "is_available", lambda: True)
        monkeypatch.setattr(torch.cuda, "device_count", lambda: 1)
        monkeypatch.setattr(torch.cuda, "set_device", lambda device: None)
        monkeypatch.setattr(torch.cuda, "get_device_capability", lambda device=None: capability)
        monkeypatch.setattr(torch.cuda, "get_device_name", lambda device=None: name)
        monkeypatch.setattr(torch.cuda, "get_arch_list", lambda: kernels)
    return of


@pytest.mark.parametrize("capability, kernels", [
    ((7, 0), CU126), ((7, 5), CU130), ((8, 0), CU126),
    ((8, 9), CU126), ((8, 9), CU130),                # runs the kernels of 8.6
    ((12, 0), CU130),
    ((9, 0), ["gfx90a"]), ((9, 0), []),              # not an NVIDIA build
])
def test_a_gpu_torch_has_kernels_for_is_used(machine, capability, kernels):
    machine(capability, kernels)
    check_gpu_support(GPU)


@pytest.mark.parametrize("capability, kernels, build", [
    ((7, 0), CU130, "cu126"), ((6, 1), CU130, "cu126"),
    ((12, 0), CU126, "a newer one"),
    ((8, 0), ["sm_86"], "a newer one"),              # kernels of a later minor version do not run
])
def test_another_is_refused_with_the_build_it_needs(machine, capability, kernels, build):
    machine(capability, kernels)
    with pytest.raises(UnsupportedGPUError, match=build):
        check_gpu_support(GPU)


def test_a_run_stops_before_its_session_is_built(machine):
    machine((7, 0), CU130, "Tesla V100-SXM2-32GB")
    # Not a session that could be built: it is not reached.
    state = {"config": {"session_config": {"device": "cuda:0"}}}
    with pytest.raises(UnsupportedGPUError, match="Tesla V100-SXM2-32GB: that GPU is sm_70.*torch_build"):
        load_session_for_worker(state, 0)


@pytest.mark.skipif(not torch.cuda.is_available(), reason="asks a real GPU")
def test_a_real_gpu_it_runs_on_is_accepted():
    assert torch.ones(1, device=GPU).item() == 1
    check_gpu_support(GPU)
