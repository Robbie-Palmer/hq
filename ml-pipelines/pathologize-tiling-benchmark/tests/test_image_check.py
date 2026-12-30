from __future__ import annotations

from collections.abc import Callable
from pathlib import Path
from types import SimpleNamespace

import pytest

from pathologize_tiling_benchmark.image_check import check_image_dependencies, main


def _module_import(runtime_version: int) -> Callable[[str], object]:
    cupy = SimpleNamespace(
        cuda=SimpleNamespace(
            runtime=SimpleNamespace(runtimeGetVersion=lambda: runtime_version),
        )
    )

    def load(name: str) -> object:
        if name == "cupy":
            return cupy
        if name in {"cucim", "nvidia.nvimgcodec", "pynvml", "torch", "torchvision"}:
            return object()
        raise ImportError(name)

    return load


def test_model_image_requires_cuda_13() -> None:
    report = check_image_dependencies(
        "model",
        distribution_version=lambda name: {
            "cupy-cuda13x": "14.2.0",
            "torch": "2.13.0",
            "torchvision": "0.28.0",
        }[name],
        module_import=_module_import(13000),
    )

    assert report.cuda_runtime_version == 13000
    cuda_12_import = _module_import(12090)
    with pytest.raises(RuntimeError, match=r"CUDA 13\.0"):
        check_image_dependencies(
            "model",
            distribution_version=lambda name: {
                "cupy-cuda13x": "14.2.0",
                "torch": "2.13.0",
                "torchvision": "0.28.0",
            }[name],
            module_import=cuda_12_import,
        )


def test_cucim_image_requires_locked_distributions() -> None:
    versions = {
        "cucim-cu12": "26.10.0",
        "cupy-cuda12x": "14.2.0",
        "nvidia-libnvcomp-cu12": "5.3.0.16",
        "nvidia-nvimgcodec-cu12": "0.9.0.20",
        "nvidia-nvjpeg-cu12": "12.4.0.76",
        "nvidia-nvjpeg2k-cu12": "0.12.0.58",
        "nvidia-nvtiff-cu12": "0.9.0.86",
    }
    report = check_image_dependencies(
        "cucim",
        distribution_version=versions.__getitem__,
        module_import=_module_import(12090),
    )

    assert report.distributions == versions
    versions["cucim-cu12"] = "26.8.0"
    cuda_12_import = _module_import(12090)
    with pytest.raises(RuntimeError, match="versions differ"):
        check_image_dependencies(
            "cucim",
            distribution_version=versions.__getitem__,
            module_import=cuda_12_import,
        )


def test_image_check_cli_reports_validation_errors(capsys: pytest.CaptureFixture[str]) -> None:
    assert main(["dependencies", "--profile=unknown"]) == 2
    assert "profile" in capsys.readouterr().out


def test_image_check_cli_counts_fixture_files(
    tmp_path: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    (tmp_path / "first.dcm").write_bytes(b"one")
    (tmp_path / "second.dcm").write_bytes(b"two")

    assert (
        main(
            [
                "files",
                f"--root={tmp_path}",
                "--pattern=*.dcm",
                "--expected-count=2",
            ]
        )
        == 0
    )
    assert '"files": 2' in capsys.readouterr().out
