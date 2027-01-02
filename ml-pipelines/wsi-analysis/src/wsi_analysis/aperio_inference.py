from __future__ import annotations

import os
import time
from dataclasses import dataclass
from hashlib import file_digest
from importlib import import_module
from itertools import islice, product
from math import isclose
from pathlib import Path
from typing import Any, Literal

from openslide import OpenSlide
from pydantic import Field

from wsi_analysis.inference import model_score, select_device
from wsi_analysis.models import InferenceDevice, StrictModel

_TILE_SIZE = 224
_BATCH_SIZE = 32
# WSILabs wsi-fixtures v8. Validation covered the full grid of in-bounds tiles.
_VALIDATED_SLIDES = {
    "367a2c811d26d4063c5107b4aff673332c9dbf7ee78c315146452ef2ffbcabb0": "lzw",
    "ad4205ea74e3664c4b4e319403650655d0851fb793ec511572869b30545fdd7c": "uncompressed",
}
# Vector's Aperio-only build at fork commit 2b0f0e8e, based on upstream 529796fc.
_VALIDATED_PLUGIN = "36ed8b5fc4ddc23ce9cf852897939d757defac6af1853e358c794cfca3127a27"
_VALIDATED_CORE = "fe9fb8e6b06d8f9dec0a3fd90963a63e4d7aff819f846c3bc2c6b257e9699d3f"
type Location = tuple[int, int]


class AperioOptions(StrictModel):
    level: int = Field(0, ge=0)
    batch_size: int = Field(_BATCH_SIZE, ge=1, le=128)
    batches: int = Field(16, ge=1, le=512)
    device: Literal["auto", "cpu", "cuda"] = "auto"
    decode: Literal["openslide", "cucim"] = "openslide"


class AperioInferenceReport(StrictModel):
    device: InferenceDevice
    decode_requested: Literal["openslide", "cucim"]
    fallback_reason: str | None
    validated_codec: str | None
    level: int
    cpu_batches: int
    cuda_batches: int
    tiles: int
    logit_sum: float
    preflight_seconds: float
    wall_seconds: float
    tiles_per_second: float
    peak_torch_cuda_reserved_bytes: int | None


class PilotDecodeError(RuntimeError):
    pass


def _sha256(path: Path) -> str:
    with path.open("rb") as handle:
        return file_digest(handle, "sha256").hexdigest()


def _locations(slide: OpenSlide, options: AperioOptions) -> tuple[Location, ...]:
    if options.level >= slide.level_count:
        raise ValueError(f"slide level {options.level} is absent")
    width, height = slide.level_dimensions[options.level]
    scale = slide.level_downsamples[options.level]
    grid = product(range(height // _TILE_SIZE), range(width // _TILE_SIZE))
    return tuple(
        (round(x * _TILE_SIZE * scale), round(y * _TILE_SIZE * scale))
        for y, x in islice(grid, options.batches * options.batch_size)
    )


def _eligible(path: Path, slide: OpenSlide, options: AperioOptions, device: InferenceDevice) -> str:
    if device != "cuda":
        raise PilotDecodeError("CUDA model device unavailable")
    if options.level != 0 or options.batch_size != _BATCH_SIZE:
        raise PilotDecodeError("cuCIM pilot requires level zero and batches of 32")
    if slide.properties.get("openslide.vendor") != "aperio" or slide.color_profile is not None:
        raise PilotDecodeError("cuCIM pilot requires profile-free Aperio")
    codec = _VALIDATED_SLIDES.get(_sha256(path))
    if codec is None:
        raise PilotDecodeError("slide is outside the public fixture allowlist")
    return codec


def _mapped_binary_matches(name: str, sha256: str) -> bool:
    libraries = {
        Path(line.split(maxsplit=5)[-1].strip())
        for line in Path("/proc/self/maps").read_text().splitlines()
        if name in line
    }
    return len(libraries) == 1 and _sha256(next(iter(libraries))) == sha256


def _open_cucim(path: Path, slide: OpenSlide) -> Any:
    plugin = Path(os.environ.get("CUCIM_PLUGINS", ""))
    if not plugin.is_absolute() or not plugin.is_file() or _sha256(plugin) != _VALIDATED_PLUGIN:
        raise PilotDecodeError("validated Aperio cuCIM plugin unavailable")
    cucim = import_module("cucim")
    # Check the core the process actually loaded. A matching plugin alone is insufficient.
    if not _mapped_binary_matches("/libcucim.so.", _VALIDATED_CORE):
        raise PilotDecodeError("validated cuCIM core unavailable")
    reader = cucim.CuImage(str(path))
    if not _mapped_binary_matches("/cucim.kit.cuslide2@", _VALIDATED_PLUGIN):
        raise PilotDecodeError("validated Aperio plugin was not loaded")
    resolutions = reader.resolutions
    if (
        tuple(resolutions["level_dimensions"]) != tuple(slide.level_dimensions)
        or tuple(resolutions["level_downsamples"]) != tuple(slide.level_downsamples)
        or reader.direction != [[1, 0, 0], [0, 1, 0], [0, 0, 1]]
    ):
        raise PilotDecodeError("cuCIM and OpenSlide geometry differ")
    mpp = tuple(float(slide.properties[f"openslide.mpp-{axis}"]) for axis in ("x", "y"))
    if not all(
        isclose(expected, actual, rel_tol=1e-4)
        for expected, actual in zip(mpp, reader.spacing("XY"), strict=True)
    ):
        raise PilotDecodeError("cuCIM and OpenSlide calibration differ")
    return reader


def _cpu_pixels(
    torch: Any,
    slide: OpenSlide,
    level: int,
    locations: tuple[Location, ...],
    device: InferenceDevice,
) -> Any:
    numpy = import_module("numpy")
    batch = torch.empty(
        (len(locations), _TILE_SIZE, _TILE_SIZE, 3), dtype=torch.uint8, pin_memory=device == "cuda"
    )
    host = batch.numpy()
    for index, location in enumerate(locations):
        with (
            slide.read_region(location, level, (_TILE_SIZE, _TILE_SIZE)) as rgba,
            rgba.convert("RGB") as rgb,
        ):
            host[index] = numpy.asarray(rgb)
    return batch.to(device, non_blocking=device == "cuda")


def _cuda_pixels(torch: Any, reader: Any, locations: tuple[Location, ...]) -> Any:
    regions = reader.read_region(
        locations,
        (_TILE_SIZE, _TILE_SIZE),
        level=0,
        device="cuda",
        num_workers=1,
        batch_size=_BATCH_SIZE,
    )
    owner = next(iter(regions), None)
    if owner is None:
        raise PilotDecodeError("cuCIM did not return a batch")
    if not hasattr(owner, "__cuda_array_interface__"):
        raise PilotDecodeError("cuCIM did not return CUDA pixels")
    pixels = torch.as_tensor(owner, device="cuda")
    if pixels.shape != (len(locations), _TILE_SIZE, _TILE_SIZE, 3) or pixels.dtype != torch.uint8:
        raise PilotDecodeError("cuCIM did not return complete RGB uint8 tiles")
    # Copy before releasing cuCIM's view, loader, or queued regions.
    batch = pixels.clone()
    torch.cuda.current_stream().synchronize()
    return batch


@dataclass(slots=True)
class _Reader:
    accelerated: Any = None
    codec: str | None = None
    fallback: str | None = None

    def try_enable(
        self,
        torch: Any,
        path: Path,
        slide: OpenSlide,
        options: AperioOptions,
        device: InferenceDevice,
        first: tuple[Location, ...],
    ) -> None:
        try:
            self.codec = _eligible(path, slide, options, device)
            if len(first) != _BATCH_SIZE:
                raise PilotDecodeError("cuCIM pilot requires at least one full batch")
            reader = _open_cucim(path, slide)
            reference = _cpu_pixels(torch, slide, 0, first, device)
            if not torch.equal(reference, _cuda_pixels(torch, reader, first)):
                raise PilotDecodeError("cuCIM preflight pixels differ from OpenSlide")
        except (ImportError, KeyError, OSError, RuntimeError, ValueError) as error:
            self._fallback(torch, error, check_cuda=device == "cuda")
        else:
            self.accelerated = reader

    def _fallback(self, torch: Any, error: Exception, *, check_cuda: bool = True) -> None:
        if any(
            text in str(error).lower()
            for text in (
                "illegal memory access",
                "device-side assert",
                "unspecified launch failure",
            )
        ):
            raise error
        if check_cuda:
            torch.cuda.current_stream().synchronize()
        self.fallback = str(error)
        self.accelerated = None

    def read(
        self,
        torch: Any,
        slide: OpenSlide,
        level: int,
        locations: tuple[Location, ...],
        device: InferenceDevice,
    ) -> tuple[Any, bool]:
        if self.accelerated is not None and len(locations) == _BATCH_SIZE:
            try:
                return _cuda_pixels(torch, self.accelerated, locations), True
            except (OSError, RuntimeError, ValueError) as error:
                self._fallback(torch, error)
        return _cpu_pixels(torch, slide, level, locations, device), False


def _run(
    torch: Any,
    model: Any,
    path: Path,
    slide: OpenSlide,
    options: AperioOptions,
    device: InferenceDevice,
) -> AperioInferenceReport:
    locations = _locations(slide, options)
    if not locations:
        raise ValueError("selected slide level has no complete 224-pixel tiles")
    reader = _Reader()
    setup = time.perf_counter()
    with torch.inference_mode():
        first = locations[: options.batch_size]
        if options.decode == "cucim":
            reader.try_enable(torch, path, slide, options, device, first)
        warmup, _ = reader.read(torch, slide, options.level, first, device)
        model_score(torch, model, warmup)
        if device == "cuda":
            torch.cuda.synchronize()
            torch.cuda.reset_peak_memory_stats()
        start = time.perf_counter()
        score = torch.zeros((), device=device)
        cpu_batches = cuda_batches = 0
        for offset in range(0, len(locations), options.batch_size):
            batch = locations[offset : offset + options.batch_size]
            pixels, accelerated = reader.read(torch, slide, options.level, batch, device)
            cuda_batches += accelerated
            cpu_batches += not accelerated
            score += model_score(torch, model, pixels)
        checksum = score.item()
    wall = time.perf_counter() - start
    return AperioInferenceReport(
        device=device,
        decode_requested=options.decode,
        fallback_reason=reader.fallback,
        validated_codec=reader.codec,
        level=options.level,
        cpu_batches=cpu_batches,
        cuda_batches=cuda_batches,
        tiles=len(locations),
        logit_sum=checksum,
        preflight_seconds=start - setup,
        wall_seconds=wall,
        tiles_per_second=len(locations) / wall,
        peak_torch_cuda_reserved_bytes=torch.cuda.max_memory_reserved()
        if device == "cuda"
        else None,
    )


def infer_aperio(
    slide: str,
    *,
    level: int = 0,
    batch_size: int = _BATCH_SIZE,
    batches: int = 16,
    device: str = "auto",
    decode: str = "openslide",
) -> None:
    options = AperioOptions.model_validate(
        {
            "level": level,
            "batch_size": batch_size,
            "batches": batches,
            "device": device,
            "decode": decode,
        }
    )
    try:
        torch = import_module("torch")
        torchvision = import_module("torchvision")
    except (ImportError, OSError) as error:
        raise ValueError(
            "Aperio inference requires the Linux x86-64 WSI Analysis model extra"
        ) from error
    selected = select_device(torch, options.device)
    torch.manual_seed(0)
    model = torchvision.models.resnet18(weights=None).eval().to(selected)
    path = Path(slide)
    with OpenSlide(path) as source:
        print(_run(torch, model, path, source, options, selected).model_dump_json())
