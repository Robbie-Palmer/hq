import json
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
    torch = MagicMock()
    torch.zeros.return_value.__iadd__.return_value = torch.zeros.return_value
    torch.zeros.return_value.item.return_value = 12.5
    torch.cuda.max_memory_reserved.return_value = 1024
    decoder = MagicMock()
    model = MagicMock()
    slide = MagicMock()
    gpu_batch = MagicMock(
        side_effect=[MagicMock()] * successful_decodes + [DeviceDecodeUnavailableError("bad frame")]
    )
    host_batch = MagicMock()
    monkeypatch.setattr("wsi_analysis.dicom_inference._decoder_for", lambda *_: (decoder, None))
    monkeypatch.setattr("wsi_analysis.dicom_inference._check_cuda_pixels", lambda *_: 1)
    monkeypatch.setattr("wsi_analysis.dicom_inference._device_batch", gpu_batch)
    monkeypatch.setattr("wsi_analysis.dicom_inference._host_batch", host_batch)

    result = _run(torch, model, slide, level, InferenceOptions(decode="cuda", batch_size=2), "cuda")

    assert (result.cpu_batches, result.cuda_batches, result.tiles) == (
        len(cpu_coordinates),
        cuda_batches,
        6,
    )
    assert result.fallback_reason == "bad frame"
    assert result.cuda_pixel_oracle_max_error == 1
    assert result.peak_torch_cuda_reserved_bytes == 1024
    assert gpu_batch.call_count == successful_decodes + 1
    assert [call.args[3] for call in host_batch.call_args_list] == cpu_coordinates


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
        assert host_batch.call_count == 1  # CPU reference for the pixel check.
        assert device_batch.call_count == 4  # Pixel check, warm-up, and two timed batches.
    else:
        assert (report.cpu_batches, report.cuda_batches) == (2, 0)
        assert report.cuda_pixel_oracle_max_error is None
        assert (
            report.fallback_reason == "CUDA pixels differ from CPU reference (max channel error 2)"
        )
        assert host_batch.call_count == 4
        assert device_batch.call_count == 1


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
