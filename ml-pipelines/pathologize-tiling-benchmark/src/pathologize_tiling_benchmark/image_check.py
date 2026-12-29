from __future__ import annotations

import json
from collections.abc import Callable, Sequence
from importlib import import_module, metadata
from pathlib import Path
from typing import Any, Literal

import fire
from pydantic import BaseModel, ConfigDict, Field, ValidationError

ImageProfile = Literal["model", "cucim"]


class ImageDependencyReport(BaseModel):
    model_config = ConfigDict(extra="forbid", frozen=True, strict=True)

    profile: ImageProfile
    cuda_runtime_version: int
    distributions: dict[str, str]


class ImageCheckOptions(BaseModel):
    model_config = ConfigDict(extra="forbid", frozen=True, strict=True)

    profile: ImageProfile


class ImageFilesOptions(BaseModel):
    model_config = ConfigDict(extra="forbid", frozen=True, strict=True)

    root: Path
    pattern: str = Field(min_length=1)
    expected_count: int = Field(ge=1)


_EXPECTED_CUCIM_DISTRIBUTIONS = {
    "cucim-cu12": "26.10.0",
    "cupy-cuda12x": "14.2.0",
    "nvidia-libnvcomp-cu12": "5.3.0.16",
    "nvidia-nvimgcodec-cu12": "0.9.0.20",
    "nvidia-nvjpeg-cu12": "12.4.0.76",
    "nvidia-nvjpeg2k-cu12": "0.12.0.58",
    "nvidia-nvtiff-cu12": "0.9.0.86",
}


def check_image_dependencies(
    profile: ImageProfile,
    *,
    distribution_version: Callable[[str], str] = metadata.version,
    module_import: Callable[[str], Any] = import_module,
) -> ImageDependencyReport:
    cupy = module_import("cupy")
    module_import("nvidia.nvimgcodec")
    cuda_runtime_version = int(cupy.cuda.runtime.runtimeGetVersion())

    if profile == "model":
        if cuda_runtime_version < 13000:
            raise RuntimeError("the model benchmark image requires CUDA 13.0 or newer")
        module_import("pynvml")
        module_import("torch")
        module_import("torchvision")
        distributions = {
            name: distribution_version(name) for name in ("cupy-cuda13x", "torch", "torchvision")
        }
        if not distributions["torch"].startswith("2.13.0"):
            raise RuntimeError("the model benchmark image requires torch 2.13.0")
        if not distributions["torchvision"].startswith("0.28.0"):
            raise RuntimeError("the model benchmark image requires torchvision 0.28.0")
    else:
        module_import("cucim")
        if not 12000 <= cuda_runtime_version < 13000:
            raise RuntimeError("the cuCIM benchmark image requires a CUDA 12 runtime")
        distributions = {name: distribution_version(name) for name in _EXPECTED_CUCIM_DISTRIBUTIONS}
        mismatches = {
            name: (expected, distributions[name])
            for name, expected in _EXPECTED_CUCIM_DISTRIBUTIONS.items()
            if distributions[name] != expected
        }
        if mismatches:
            raise RuntimeError(f"cuCIM image dependency versions differ: {mismatches}")

    return ImageDependencyReport(
        profile=profile,
        cuda_runtime_version=cuda_runtime_version,
        distributions=distributions,
    )


class BenchmarkImageCheckApplication:
    def dependencies(self, profile: str) -> None:
        options = ImageCheckOptions.model_validate({"profile": profile})
        report = check_image_dependencies(options.profile)
        print(json.dumps(report.model_dump(mode="json"), sort_keys=True))

    def files(self, root: str, pattern: str, expected_count: int) -> None:
        options = ImageFilesOptions(
            root=Path(root),
            pattern=pattern,
            expected_count=expected_count,
        )
        matches = tuple(options.root.glob(options.pattern))
        if len(matches) != options.expected_count:
            raise ValueError(
                f"expected {options.expected_count} files matching {options.pattern}, "
                f"found {len(matches)}"
            )
        print(json.dumps({"files": len(matches), "pattern": options.pattern}, sort_keys=True))


def main(command: Sequence[str] | None = None) -> int:
    try:
        fire.Fire(
            BenchmarkImageCheckApplication,
            command=list(command) if command is not None else None,
        )
    except (ImportError, RuntimeError, ValidationError, ValueError) as error:
        print(error)
        return 2
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
