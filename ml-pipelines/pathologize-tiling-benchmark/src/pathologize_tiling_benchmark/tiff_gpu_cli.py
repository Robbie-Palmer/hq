from __future__ import annotations

import json
import sys
from collections.abc import Sequence
from pathlib import Path

import fire
from pydantic import ValidationError

from .tiff_fixtures import (
    acquire_tiff_gpu_fixtures,
    stage_tiff_gpu_fixtures,
    verify_tiff_gpu_fixtures,
)
from .tiff_gpu_benchmark import parse_batch_sizes, run_tiff_gpu_decode_benchmark
from .tiff_gpu_contracts import TiffGpuBenchmarkConfig

_DEFAULT_FIXTURE_ROOT = "data/tiff-gpu"
_DEFAULT_FIXTURE_MANIFEST = "fixtures/tiff-gpu-manifest.json"


class TiffGpuDecodeBenchmarkApplication:
    def acquire(
        self,
        fixture_root: str = _DEFAULT_FIXTURE_ROOT,
        fixture_manifest: str = _DEFAULT_FIXTURE_MANIFEST,
    ) -> None:
        result = acquire_tiff_gpu_fixtures(
            Path(fixture_manifest).resolve(),
            Path(fixture_root).resolve(),
        )
        print(json.dumps(result, sort_keys=True))

    def verify_fixtures(
        self,
        fixture_root: str = _DEFAULT_FIXTURE_ROOT,
        fixture_manifest: str = _DEFAULT_FIXTURE_MANIFEST,
    ) -> None:
        count = verify_tiff_gpu_fixtures(
            Path(fixture_manifest).resolve(),
            Path(fixture_root).resolve(),
        )
        print(f"Verified {count} TIFF GPU fixtures.")

    def stage_fixtures(
        self,
        destination_root: str,
        fixture_root: str = _DEFAULT_FIXTURE_ROOT,
        fixture_manifest: str = _DEFAULT_FIXTURE_MANIFEST,
    ) -> None:
        count = stage_tiff_gpu_fixtures(
            Path(fixture_manifest).resolve(),
            Path(fixture_root).resolve(),
            Path(destination_root).resolve(),
        )
        print(f"Staged {count} verified TIFF GPU fixtures.")

    def run(
        self,
        fixture_root: str,
        fixture_manifest: str,
        batch_sizes: int | str = "1,8,32,128",
        warmup_repetitions: int = 1,
        measured_repetitions: int = 5,
        correctness_samples: int = 8,
        random_seed: int = 1729,
    ) -> None:
        config = TiffGpuBenchmarkConfig(
            fixture_root=Path(fixture_root).resolve(),
            fixture_manifest=Path(fixture_manifest).resolve(),
            batch_sizes=parse_batch_sizes(batch_sizes),
            warmup_repetitions=warmup_repetitions,
            measured_repetitions=measured_repetitions,
            correctness_samples=correctness_samples,
            random_seed=random_seed,
        )
        report = run_tiff_gpu_decode_benchmark(config)
        print(report.model_dump_json(indent=2))


def main(command: Sequence[str] | None = None) -> int:
    try:
        fire.Fire(
            TiffGpuDecodeBenchmarkApplication,
            command=list(command) if command is not None else None,
        )
    except (
        ImportError,
        OSError,
        RuntimeError,
        ValidationError,
        ValueError,
    ) as error:
        print(error, file=sys.stderr)
        return 2
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
