import json
from dataclasses import replace
from pathlib import Path
from types import SimpleNamespace
from typing import Any
from unittest.mock import MagicMock

import numpy as np
import pytest
from pathologize_tiler import DeviceDecodeUnavailableError, DicomLevelMetadata

from wsi_analysis.cli import main
from wsi_analysis.dicom_inference import (
    InferenceOptions,
    _batch_coordinates,
    _decoder_for,
    _device_batch,
    _run,
    _select_device,
)


@pytest.fixture
def level() -> DicomLevelMetadata:
    return DicomLevelMetadata(
        0,
        3,
        (101, 57),
        (32, 24),
        (0.25, 0.31),
        12,
        "1.2.840.10008.1.2.4.90",
        "YBR_RCT",
        "TILED_FULL",
        "OpenJPEG",
    )


def test_coordinates_use_only_complete_native_tiles(level: DicomLevelMetadata) -> None:
    assert _batch_coordinates(level, InferenceOptions(batch_size=4, batches=2)) == (
        (0, 0),
        (1, 0),
        (2, 0),
        (0, 1),
        (1, 1),
        (2, 1),
    )


def test_device_selection_and_cpu_fallback(level: DicomLevelMetadata) -> None:
    torch = SimpleNamespace(cuda=SimpleNamespace(is_available=lambda: False))
    assert _select_device(torch, "auto") == "cpu"
    with pytest.raises(ValueError, match="CUDA model device"):
        _select_device(torch, "cuda")
    assert _decoder_for(InferenceOptions(decode="cuda"), "cpu", level) == (
        None,
        "CUDA model device unavailable",
    )
    assert _decoder_for(InferenceOptions(), "cuda", level) == (None, None)


def test_lossy_allowed_level_uses_cpu_from_the_first_batch(
    monkeypatch: pytest.MonkeyPatch,
    level: DicomLevelMetadata,
) -> None:
    level = replace(level, transfer_syntax_uid="1.2.840.10008.1.2.4.91")
    torch = MagicMock()
    torch.zeros.return_value.__iadd__.return_value = torch.zeros.return_value
    torch.zeros.return_value.item.return_value = 12.5
    torch.cuda.max_memory_reserved.return_value = 1024
    decoder = MagicMock()
    host_batch = MagicMock()
    device_batch = MagicMock()
    model_result = MagicMock(return_value=0.0)
    monkeypatch.setattr("wsi_analysis.dicom_inference.NvImageCodecDecoder", decoder)
    monkeypatch.setattr("wsi_analysis.dicom_inference._host_batch", host_batch)
    monkeypatch.setattr("wsi_analysis.dicom_inference._device_batch", device_batch)
    monkeypatch.setattr("wsi_analysis.dicom_inference._model_result", model_result)

    report = _run(torch, MagicMock(), MagicMock(), level, InferenceOptions(decode="cuda"), "cuda")

    assert report.device == "cuda"
    assert (report.cpu_batches, report.cuda_batches) == (1, 0)
    assert report.cuda_pixel_oracle_max_error is None
    assert report.fallback_reason == (
        "JPEG 2000 transfer syntax permits lossy compression; using CPU decode"
    )
    decoder.assert_not_called()
    device_batch.assert_not_called()
    assert [call.args[4] for call in host_batch.call_args_list] == ["cuda", "cuda"]
    assert all(call.args[2] is host_batch.return_value for call in model_result.call_args_list)


def test_only_full_tiled_lossless_level_can_start_cuda_decoder(
    monkeypatch: pytest.MonkeyPatch,
    level: DicomLevelMetadata,
) -> None:
    options = InferenceOptions(decode="cuda")
    decoder = MagicMock()
    monkeypatch.setattr("wsi_analysis.dicom_inference.NvImageCodecDecoder", decoder)
    for rejected in (
        replace(level, transfer_syntax_uid="1.2.840.10008.1.2.4.50"),
        replace(level, dimension_organization_type="TILED_SPARSE"),
    ):
        assert _decoder_for(options, "cuda", rejected) == (
            None,
            "CUDA pilot requires a TILED_FULL JPEG 2000 Lossless Only level",
        )
    decoder.assert_not_called()
    assert _decoder_for(options, "cuda", level) == (decoder.return_value, None)
    decoder.assert_called_once_with()


@pytest.mark.parametrize(
    ("successful_decodes", "cuda_batches", "cpu_coordinates"),
    [
        (1, 0, [((0, 0), (1, 0)), ((2, 0), (0, 1)), ((1, 1), (2, 1))]),
        (2, 1, [((2, 0), (0, 1)), ((1, 1), (2, 1))]),
    ],
    ids=["first-measured-batch", "after-successful-measured-batch"],
)
def test_decoder_failure_falls_back_for_rest_of_run(
    monkeypatch: pytest.MonkeyPatch,
    level: DicomLevelMetadata,
    successful_decodes: int,
    cuda_batches: int,
    cpu_coordinates: list[tuple[tuple[int, int], ...]],
) -> None:
    torch = MagicMock(int16=np.int16, abs=np.abs)
    torch.zeros.return_value.__iadd__.return_value = torch.zeros.return_value
    torch.zeros.return_value.item.return_value = 12.5
    torch.cuda.max_memory_reserved.return_value = 1024
    decoder = MagicMock()
    model = MagicMock()
    slide = MagicMock()
    rgb = np.array([[[[0, 45, 255]]]], dtype=np.uint8)
    pixels = SimpleNamespace(to=rgb.astype)
    gpu_batch = MagicMock(
        side_effect=[pixels] * successful_decodes + [DeviceDecodeUnavailableError("bad frame")]
    )
    host_batch = MagicMock(return_value=pixels)
    monkeypatch.setattr("wsi_analysis.dicom_inference._decoder_for", lambda *_: (decoder, None))
    monkeypatch.setattr("wsi_analysis.dicom_inference._device_batch", gpu_batch)
    monkeypatch.setattr("wsi_analysis.dicom_inference._host_batch", host_batch)
    model_result = MagicMock(return_value=0.0)
    monkeypatch.setattr("wsi_analysis.dicom_inference._model_result", model_result)

    result = _run(torch, model, slide, level, InferenceOptions(decode="cuda", batch_size=2), "cuda")

    assert (result.cpu_batches, result.cuda_batches, result.tiles) == (
        len(cpu_coordinates),
        cuda_batches,
        6,
    )
    assert result.fallback_reason == "bad frame"
    assert result.cuda_pixel_oracle_max_error == 0
    assert result.peak_torch_cuda_reserved_bytes == 1024
    assert gpu_batch.call_count == successful_decodes + 1
    reference_requests = [call.args[3] for call in host_batch.call_args_list]
    assert reference_requests[0] == ((0, 0), (1, 0))
    assert reference_requests[-len(cpu_coordinates) :] == cpu_coordinates
    assert model_result.call_count == 4


@pytest.mark.parametrize("channel_error", [1, 2])
def test_pixel_gate_selects_decode_path(
    monkeypatch: pytest.MonkeyPatch,
    level: DicomLevelMetadata,
    channel_error: int,
) -> None:
    torch = MagicMock(int16=np.int16, abs=np.abs)
    torch.zeros.return_value.__iadd__.return_value = torch.zeros.return_value
    torch.zeros.return_value.item.return_value = 12.5
    torch.cuda.max_memory_reserved.return_value = 1024
    cpu_rgb = np.array([[[[0, 45, 255]]]], dtype=np.uint8)
    cuda_rgb = np.array([[[[channel_error, 45, 255]]]], dtype=np.uint8)
    host_batch = MagicMock(return_value=SimpleNamespace(to=cpu_rgb.astype))
    device_batch = MagicMock(return_value=SimpleNamespace(to=cuda_rgb.astype))
    monkeypatch.setattr("wsi_analysis.dicom_inference._decoder_for", lambda *_: (MagicMock(), None))
    monkeypatch.setattr("wsi_analysis.dicom_inference._host_batch", host_batch)
    monkeypatch.setattr("wsi_analysis.dicom_inference._device_batch", device_batch)
    monkeypatch.setattr("wsi_analysis.dicom_inference._model_result", lambda *_: 0.0)

    report = _run(
        torch,
        MagicMock(),
        MagicMock(),
        level,
        InferenceOptions(decode="cuda", batch_size=4),
        "cuda",
    )

    if channel_error == 1:
        assert (report.cpu_batches, report.cuda_batches) == (0, 2)
        assert report.cuda_pixel_oracle_max_error == 1
        assert report.fallback_reason is None
        assert host_batch.call_count == 3  # Warm-up and two timed CPU references.
        assert device_batch.call_count == 3
    else:
        assert (report.cpu_batches, report.cuda_batches) == (2, 0)
        assert report.cuda_pixel_oracle_max_error == 2
        assert (
            report.fallback_reason == "CUDA pixels differ from CPU reference (max channel error 2)"
        )
        assert host_batch.call_count == 3
        assert device_batch.call_count == 1


def test_later_tile_missed_by_sample_never_reaches_model(
    monkeypatch: pytest.MonkeyPatch,
    level: DicomLevelMetadata,
) -> None:
    # Slide 1 first failed at raster index 148 (36, 2) in the 512-tile Vector run.
    level = DicomLevelMetadata(
        0,
        0,
        (14400, 14770),
        (256, 256),
        (0.2501, 0.2501),
        3306,
        level.transfer_syntax_uid,
        "YBR_ICT",
        level.dimension_organization_type,
        level.decoder,
    )
    options = InferenceOptions(decode="cuda", batch_size=4, batches=128)
    coordinates = _batch_coordinates(level, options)
    mismatch = (36, 2)
    assert coordinates[148] == mismatch
    assert mismatch not in coordinates[::32]

    torch = MagicMock(int16=np.int16, abs=np.abs)
    torch.zeros.return_value.__iadd__.return_value = torch.zeros.return_value
    torch.zeros.return_value.item.return_value = 12.5

    def pixels(value: int) -> SimpleNamespace:
        return SimpleNamespace(to=np.array([[[[value, 45, 255]]]], dtype=np.uint8).astype)

    cpu_rgb, accepted_rgb, rejected_rgb = pixels(2), pixels(1), pixels(0)
    host_batch = MagicMock(return_value=cpu_rgb)

    def decode(
        _torch: object,
        _slide: object,
        _level: object,
        tiles: tuple[tuple[int, int], ...],
        _decoder: object,
    ) -> SimpleNamespace:
        return rejected_rgb if mismatch in tiles else accepted_rgb

    device_batch = MagicMock(side_effect=decode)
    model_result = MagicMock(return_value=0.0)
    monkeypatch.setattr("wsi_analysis.dicom_inference._decoder_for", lambda *_: (MagicMock(), None))
    monkeypatch.setattr("wsi_analysis.dicom_inference._host_batch", host_batch)
    monkeypatch.setattr("wsi_analysis.dicom_inference._device_batch", device_batch)
    monkeypatch.setattr("wsi_analysis.dicom_inference._model_result", model_result)

    report = _run(torch, MagicMock(), MagicMock(), level, options, "cuda")

    assert device_batch.call_args.args[3][0] == mismatch
    assert (report.cuda_batches, report.cpu_batches) == (37, 91)
    assert report.cuda_pixel_oracle_max_error == 2
    assert report.fallback_reason is not None
    assert host_batch.call_count == 129
    assert [call.args[2] for call in model_result.call_args_list] == (
        [accepted_rgb] * 38 + [cpu_rgb] * 91
    )


def test_device_batch_packs_on_stream(
    monkeypatch: pytest.MonkeyPatch,
    level: DicomLevelMetadata,
) -> None:
    torch = MagicMock()
    slide = MagicMock()
    decoder = MagicMock()
    image = SimpleNamespace(shape=(24, 32, 3), dtype=torch.uint8)
    torch.as_tensor.return_value = image
    decode = MagicMock(return_value=SimpleNamespace(images=(image,)))
    monkeypatch.setattr("wsi_analysis.dicom_inference.decode_dicom_frames_nvimagecodec", decode)

    assert _device_batch(torch, slide, level, ((1, 0),), decoder) is torch.stack.return_value
    slide.read_encoded_frame.assert_called_once_with(3, (1, 0))
    decode.assert_called_once_with(
        (slide.read_encoded_frame.return_value,),
        decoder=decoder,
        cuda_stream=torch.cuda.current_stream.return_value.cuda_stream,
    )
    torch.cuda.current_stream.return_value.synchronize.assert_called_once()
    image.shape = (32, 24, 3)
    with pytest.raises(DeviceDecodeUnavailableError, match="full-sized RGB"):
        _device_batch(torch, slide, level, ((1, 0),), decoder)


def test_inference_cli_cpu(
    monkeypatch: pytest.MonkeyPatch,
    capsys: pytest.CaptureFixture[str],
    tmp_path: Path,
    level: DicomLevelMetadata,
) -> None:
    torch = MagicMock()
    torch.zeros.return_value.__iadd__.return_value = torch.zeros.return_value
    torch.zeros.return_value.item.return_value = 12.5
    torchvision = MagicMock()
    modules: dict[str, Any] = {
        "torch": torch,
        "torchvision": torchvision,
        "numpy": MagicMock(),
    }
    source = MagicMock()
    source.__enter__.return_value.metadata.levels = (level,)
    monkeypatch.setattr("wsi_analysis.dicom_inference.import_module", modules.__getitem__)
    monkeypatch.setattr("wsi_analysis.dicom_inference.DicomSlide.open", lambda *_, **__: source)
    assert (
        main(
            [
                "infer-dicom",
                str(tmp_path / "slide.dcm"),
                "--level=3",
                "--device=cpu",
                "--decode=cuda",
            ]
        )
        == 0
    )

    report = json.loads(capsys.readouterr().out)
    assert report["microns_per_pixel_xy"] == [0.25, 0.31]
    assert report["cpu_batches"] == 1
    assert report["fallback_reason"] == "CUDA model device unavailable"
    assert report["cuda_pixel_oracle_max_error"] is None
    assert report["peak_torch_cuda_reserved_bytes"] is None
    assert report["logit_sum"] == 12.5
    torchvision.models.resnet18.assert_called_once_with(weights=None)


def test_missing_model_dependencies_explain_platform_requirement(
    monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    def missing_import(module: str) -> None:
        raise ImportError(module)

    monkeypatch.setattr("wsi_analysis.dicom_inference.import_module", missing_import)
    assert main(["infer-dicom", "slide.dcm", "--device=cpu"]) == 2
    assert "model extra installs them on Linux x86-64 only" in capsys.readouterr().out
