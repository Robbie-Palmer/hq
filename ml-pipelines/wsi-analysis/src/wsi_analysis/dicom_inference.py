from __future__ import annotations

import time
from dataclasses import dataclass
from importlib import import_module
from itertools import islice, product
from pathlib import Path
from typing import Any, Literal

from pathologize_tiler import (
    DeviceDecodeUnavailableError,
    DicomLevelMetadata,
    DicomSlide,
    NvImageCodecDecoder,
    decode_dicom_frames_nvimagecodec,
)
from pydantic import BaseModel, Field

from wsi_analysis.models import DicomInferenceReport, InferenceDevice

_JPEG_2000_LOSSLESS_ONLY = "1.2.840.10008.1.2.4.90"
_JPEG_2000_LOSSY_ALLOWED = "1.2.840.10008.1.2.4.91"
_MAX_CHANNEL_ERROR = 1
_Tile = tuple[int, int]


class InferenceOptions(BaseModel):
    level: int = Field(default=0, ge=0)
    batch_size: int = Field(default=16, ge=1, le=128)
    batches: int = Field(default=16, ge=1, le=512)
    device: Literal["auto", "cpu", "cuda"] = "auto"
    decode: InferenceDevice = "cpu"


def _batch_coordinates(level: DicomLevelMetadata, options: InferenceOptions) -> tuple[_Tile, ...]:
    width, height = level.dimensions
    tile_width, tile_height = level.tile_size
    locations = product(range(height // tile_height), range(width // tile_width))
    return tuple((x, y) for y, x in islice(locations, options.batch_size * options.batches))


def _select_device(torch: Any, requested: str) -> InferenceDevice:
    if requested == "cpu":
        return "cpu"
    if torch.cuda.is_available():
        return "cuda"
    if requested == "cuda":
        raise ValueError("a CUDA model device was requested but is unavailable")
    return "cpu"


def _decoder_for(
    options: InferenceOptions, device: str, level: DicomLevelMetadata
) -> tuple[NvImageCodecDecoder | None, str | None]:
    if options.decode == "cpu":
        return None, None
    if device != "cuda":
        return None, "CUDA model device unavailable"
    if level.transfer_syntax_uid == _JPEG_2000_LOSSY_ALLOWED:
        return None, "JPEG 2000 transfer syntax permits lossy compression; using CPU decode"
    if (
        level.transfer_syntax_uid != _JPEG_2000_LOSSLESS_ONLY
        or level.dimension_organization_type != "TILED_FULL"
    ):
        return None, "CUDA pilot requires a TILED_FULL JPEG 2000 Lossless Only level"
    try:
        return NvImageCodecDecoder(), None
    except DeviceDecodeUnavailableError as error:
        return None, str(error)


def _host_batch(
    torch: Any,
    slide: DicomSlide,
    level: DicomLevelMetadata,
    coordinates: tuple[_Tile, ...],
    device: str,
) -> Any:
    numpy = import_module("numpy")
    width, height = level.tile_size
    batch = torch.empty(
        (len(coordinates), height, width, 3), dtype=torch.uint8, pin_memory=device == "cuda"
    )
    host_view = batch.numpy()
    for index, coordinate in enumerate(coordinates):
        with slide.read_host_tile(level.logical_level, coordinate).image as image:
            host_view[index] = numpy.asarray(image)
    return batch.to(device, non_blocking=device == "cuda")


def _device_batch(
    torch: Any,
    slide: DicomSlide,
    level: DicomLevelMetadata,
    coordinates: tuple[_Tile, ...],
    decoder: NvImageCodecDecoder,
) -> Any:
    frames = tuple(slide.read_encoded_frame(level.logical_level, tile) for tile in coordinates)
    stream = torch.cuda.current_stream()
    decoded = decode_dicom_frames_nvimagecodec(
        frames, decoder=decoder, cuda_stream=stream.cuda_stream
    )
    width, height = level.tile_size
    images = tuple(torch.as_tensor(image, device=stream.device) for image in decoded.images)
    if any(image.shape != (height, width, 3) or image.dtype != torch.uint8 for image in images):
        raise DeviceDecodeUnavailableError("CUDA decode did not return full-sized RGB uint8 tiles")
    batch = torch.stack(images)
    # Keep the decoder-owned buffers alive through the device-to-device pack.
    stream.synchronize()
    return batch


def _model_result(torch: Any, model: Any, pixels: Any) -> Any:
    inputs = pixels.permute(0, 3, 1, 2).to(dtype=torch.float32).div_(255)
    return model(inputs).sum()


@dataclass(slots=True)
class _BatchReader:
    decoder: NvImageCodecDecoder | None
    fallback_reason: str | None
    pixel_error: int | None = None

    def read(
        self,
        torch: Any,
        slide: DicomSlide,
        level: DicomLevelMetadata,
        coordinates: tuple[_Tile, ...],
        device: InferenceDevice,
    ) -> Any:
        expected = _host_batch(torch, slide, level, coordinates, device)
        if self.decoder is None:
            return expected
        try:
            actual = _device_batch(torch, slide, level, coordinates, self.decoder)
        except DeviceDecodeUnavailableError as error:
            self.fallback_reason = str(error)
        else:
            error = int(torch.abs(expected.to(torch.int16) - actual.to(torch.int16)).max().item())
            self.pixel_error = max(self.pixel_error or 0, error)
            if error <= _MAX_CHANNEL_ERROR:
                return actual
            self.fallback_reason = (
                f"CUDA pixels differ from CPU reference (max channel error {error})"
            )
        self.decoder = None
        return expected


def _run(
    torch: Any,
    model: Any,
    slide: DicomSlide,
    level: DicomLevelMetadata,
    options: InferenceOptions,
    device: InferenceDevice,
) -> DicomInferenceReport:
    coordinates = _batch_coordinates(level, options)
    if not coordinates:
        raise ValueError("the selected DICOM level has no complete native tiles")
    reader = _BatchReader(*_decoder_for(options, device, level))
    with torch.inference_mode():
        warmup = reader.read(torch, slide, level, coordinates[: options.batch_size], device)
        _model_result(torch, model, warmup)
    cuda_batches = 0
    cpu_batches = 0
    scores = torch.zeros((), device=device)
    if device == "cuda":
        torch.cuda.synchronize()
        torch.cuda.reset_peak_memory_stats()
    start = time.perf_counter()
    start_cpu = time.process_time()
    with torch.inference_mode():
        for offset in range(0, len(coordinates), options.batch_size):
            tiles = coordinates[offset : offset + options.batch_size]
            pixels = reader.read(torch, slide, level, tiles, device)
            if reader.decoder is None:
                cpu_batches += 1
            else:
                cuda_batches += 1
            scores += _model_result(torch, model, pixels)
    checksum = scores.item()
    elapsed = time.perf_counter() - start
    return DicomInferenceReport(
        device=device,
        decode_requested=options.decode,
        fallback_reason=reader.fallback_reason,
        cuda_pixel_oracle_max_error=reader.pixel_error,
        cpu_batches=cpu_batches,
        cuda_batches=cuda_batches,
        tiles=len(coordinates),
        logical_level=level.logical_level,
        microns_per_pixel_xy=level.microns_per_pixel,
        logit_sum=checksum,
        wall_seconds=elapsed,
        tiles_per_second=len(coordinates) / elapsed,
        process_cpu_seconds=time.process_time() - start_cpu,
        peak_torch_cuda_reserved_bytes=(
            torch.cuda.max_memory_reserved() if device == "cuda" else None
        ),
    )


def infer_dicom(
    slide: str,
    *,
    level: int = 0,
    batch_size: int = 16,
    batches: int = 16,
    device: str = "auto",
    decode: str = "cpu",
) -> None:
    options = InferenceOptions.model_validate(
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
            "DICOM inference requires PyTorch and torchvision. "
            "The WSI Analysis model extra installs them on Linux x86-64 only."
        ) from error
    selected_device = _select_device(torch, options.device)
    torch.manual_seed(0)
    model = torchvision.models.resnet18(weights=None).eval().to(selected_device)
    with DicomSlide.open(
        Path(slide), decoded_frame_cache_size=0, encoded_frame_cache_size=0
    ) as source:
        selected_level = next(
            (item for item in source.metadata.levels if item.logical_level == options.level), None
        )
        if selected_level is None:
            raise ValueError(f"DICOM logical level {options.level} is absent")
        report = _run(torch, model, source, selected_level, options, selected_device)
        print(report.model_dump_json())
