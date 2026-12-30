from __future__ import annotations

import time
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

_JPEG_2000 = frozenset({"1.2.840.10008.1.2.4.90", "1.2.840.10008.1.2.4.91"})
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
    if (
        level.transfer_syntax_uid not in _JPEG_2000
        or level.dimension_organization_type != "TILED_FULL"
    ):
        return None, "CUDA pilot requires a TILED_FULL JPEG 2000 level"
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


def _check_cuda_pixels(
    torch: Any,
    slide: DicomSlide,
    level: DicomLevelMetadata,
    coordinates: tuple[_Tile, ...],
    decoder: NvImageCodecDecoder,
) -> int:
    expected = _host_batch(torch, slide, level, coordinates, "cuda")
    actual = _device_batch(torch, slide, level, coordinates, decoder)
    max_error = int(torch.abs(expected.to(torch.int16) - actual.to(torch.int16)).max().item())
    if max_error > 1:
        raise DeviceDecodeUnavailableError(
            f"CUDA pixels differ from CPU reference (max channel error {max_error})"
        )
    return max_error


def _warm_up(
    torch: Any,
    model: Any,
    slide: DicomSlide,
    level: DicomLevelMetadata,
    options: InferenceOptions,
    device: InferenceDevice,
    coordinates: tuple[_Tile, ...],
) -> tuple[NvImageCodecDecoder | None, str | None, int | None]:
    decoder, fallback = _decoder_for(options, device, level)
    oracle_max_error = None
    warmup = coordinates[: options.batch_size]
    with torch.inference_mode():
        if decoder is not None:
            try:
                # Use spread-out coordinates for the untimed, per-slide color check.
                stride = max(1, len(coordinates) // 16)
                oracle_max_error = _check_cuda_pixels(
                    torch, slide, level, coordinates[::stride][:16], decoder
                )
                _model_result(torch, model, _device_batch(torch, slide, level, warmup, decoder))
            except DeviceDecodeUnavailableError as error:
                fallback = str(error)
                decoder = None
        if decoder is None:
            _model_result(torch, model, _host_batch(torch, slide, level, warmup, device))
    return decoder, fallback, oracle_max_error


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
    decoder, fallback, oracle_max_error = _warm_up(
        torch, model, slide, level, options, device, coordinates
    )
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
            pixels = None
            if decoder is not None:
                try:
                    pixels = _device_batch(torch, slide, level, tiles, decoder)
                except DeviceDecodeUnavailableError as error:
                    fallback = str(error)
                    decoder = None
            if pixels is None:
                pixels = _host_batch(torch, slide, level, tiles, device)
                cpu_batches += 1
            else:
                cuda_batches += 1
            scores += _model_result(torch, model, pixels)
    checksum = scores.item()
    elapsed = time.perf_counter() - start
    return DicomInferenceReport(
        device=device,
        decode_requested=options.decode,
        fallback_reason=fallback,
        cuda_pixel_oracle_max_error=oracle_max_error,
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
