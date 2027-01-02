import json
from pathlib import Path
from unittest.mock import MagicMock

import pytest
from PIL import Image

from wsi_analysis import aperio_inference as pilot
from wsi_analysis.cli import main


@pytest.fixture
def slide() -> MagicMock:
    source = MagicMock()
    source.properties = {
        "openslide.vendor": "aperio",
        "openslide.mpp-x": "0.4982",
        "openslide.mpp-y": "0.4982",
    }
    source.color_profile = None
    source.level_dimensions = ((2500, 2430), (1250, 1215))
    source.level_downsamples = (1.0, 2.0)
    source.level_count = 2
    return source


def test_locations_exclude_partial_tiles_and_keep_level_zero_coordinates(slide: MagicMock) -> None:
    assert len(pilot._locations(slide, pilot.AperioOptions())) == 110
    assert pilot._locations(slide, pilot.AperioOptions())[-1] == (2240, 2016)
    options = pilot.AperioOptions(level=1)
    assert pilot._locations(slide, options)[-1] == (1792, 1792)
    with pytest.raises(ValueError, match="level 2"):
        pilot._locations(slide, pilot.AperioOptions(level=2))


@pytest.mark.parametrize(
    ("device", "options", "profile", "message"),
    [
        ("cpu", pilot.AperioOptions(), None, "CUDA model device unavailable"),
        ("cuda", pilot.AperioOptions(level=1), None, "level zero"),
        ("cuda", pilot.AperioOptions(batch_size=8), None, "batches of 32"),
        ("cuda", pilot.AperioOptions(), object(), "profile-free Aperio"),
        ("cuda", pilot.AperioOptions(), None, "outside the public fixture allowlist"),
    ],
)
def test_guard(
    slide: MagicMock,
    tmp_path: Path,
    device: pilot.InferenceDevice,
    options: pilot.AperioOptions,
    profile: object,
    message: str,
) -> None:
    path = tmp_path / "590_crop_lzw_imagescope.tif"
    path.write_bytes(b"different contents")
    slide.color_profile = profile
    with pytest.raises(pilot.PilotDecodeError, match=message):
        pilot._eligible(path, slide, options, device)


def test_open_only_accepts_validated_loaded_plugin_and_geometry(
    monkeypatch: pytest.MonkeyPatch,
    tmp_path: Path,
    slide: MagicMock,
) -> None:
    plugin = tmp_path / "cucim.kit.cuslide2@27.02.00.so"
    plugin.touch()
    monkeypatch.setenv("CUCIM_PLUGINS", str(plugin))
    monkeypatch.setattr(pilot, "_sha256", lambda _: pilot._VALIDATED_PLUGIN)
    binary_matches = MagicMock(side_effect=(False, True, False, True, True, True, True, True, True))
    monkeypatch.setattr(pilot, "_mapped_binary_matches", binary_matches)
    module = MagicMock()
    monkeypatch.setattr(pilot, "import_module", MagicMock(return_value=module))
    reader = module.CuImage.return_value
    reader.resolutions = {
        "level_dimensions": slide.level_dimensions,
        "level_downsamples": slide.level_downsamples,
    }
    reader.direction = [[1, 0, 0], [0, 1, 0], [0, 0, 1]]
    reader.spacing.return_value = (0.4982, 0.4982)
    with pytest.raises(pilot.PilotDecodeError, match="core"):
        pilot._open_cucim(tmp_path / "slide", slide)
    with pytest.raises(pilot.PilotDecodeError, match="was not loaded"):
        pilot._open_cucim(tmp_path / "slide", slide)
    assert pilot._open_cucim(tmp_path / "slide", slide) is reader
    reader.spacing.return_value = (0.4982, 1.0)
    with pytest.raises(pilot.PilotDecodeError, match="calibration"):
        pilot._open_cucim(tmp_path / "slide", slide)
    reader.direction = None
    with pytest.raises(pilot.PilotDecodeError, match="geometry"):
        pilot._open_cucim(tmp_path / "slide", slide)
    monkeypatch.delenv("CUCIM_PLUGINS")
    with pytest.raises(pilot.PilotDecodeError, match="plugin unavailable"):
        pilot._open_cucim(tmp_path / "slide", slide)


def test_binary_map_requires_exactly_one_matching_file(
    monkeypatch: pytest.MonkeyPatch,
    tmp_path: Path,
) -> None:
    binary = tmp_path / "libcucim.so.27"
    binary.write_bytes(b"validated test binary")
    line = f"x r-xp 0 0 1 {binary}"
    monkeypatch.setattr(Path, "read_text", MagicMock(return_value=f"{line}\n{line}\n"))
    assert pilot._mapped_binary_matches("/libcucim.so.", pilot._sha256(binary))
    assert not pilot._mapped_binary_matches("/other", pilot._sha256(binary))


def test_cuda_batch_copies_owned_pixels_and_synchronizes() -> None:
    hardware = MagicMock()
    reader = MagicMock()
    location = ((0, 0),)
    owner = MagicMock()
    owner.__cuda_array_interface__ = {}
    reader.read_region.return_value = [owner]
    pixels = hardware.as_tensor.return_value
    pixels.shape = (1, 224, 224, 3)
    pixels.dtype = hardware.uint8
    assert pilot._cuda_pixels(hardware, reader, location) is pixels.clone.return_value
    hardware.cuda.current_stream.return_value.synchronize.assert_called_once()
    pixels.shape = (1, 224, 224, 4)
    with pytest.raises(pilot.PilotDecodeError, match="complete RGB"):
        pilot._cuda_pixels(hardware, reader, location)
    reader.read_region.return_value = [object()]
    with pytest.raises(pilot.PilotDecodeError, match="CUDA pixels"):
        pilot._cuda_pixels(hardware, reader, location)
    reader.read_region.return_value = []
    with pytest.raises(pilot.PilotDecodeError, match="return a batch"):
        pilot._cuda_pixels(hardware, reader, location)


@pytest.mark.parametrize(
    ("fail_decode", "match_pixels", "counts", "reason"),
    [
        (False, True, (1, 3), None),
        (True, True, (3, 1), "decoder failed"),
        (False, False, (4, 0), "cuCIM preflight pixels differ from OpenSlide"),
    ],
)
def test_allowlisted_run(
    monkeypatch: pytest.MonkeyPatch,
    tmp_path: Path,
    slide: MagicMock,
    fail_decode: bool,
    match_pixels: bool,
    counts: tuple[int, int],
    reason: str | None,
) -> None:
    hardware = MagicMock()
    hardware.equal.return_value = match_pixels
    hardware.zeros.return_value.__iadd__.return_value = hardware.zeros.return_value
    hardware.zeros.return_value.item.return_value = 0.0
    hardware.cuda.max_memory_reserved.return_value = 0
    monkeypatch.setattr(pilot, "_sha256", lambda _: next(iter(pilot._VALIDATED_SLIDES)))
    monkeypatch.setattr(pilot, "_open_cucim", MagicMock())
    monkeypatch.setattr(pilot, "_cpu_pixels", MagicMock())
    decode = MagicMock()
    if fail_decode:
        decode.side_effect = [MagicMock(), MagicMock(), MagicMock(), RuntimeError("decoder failed")]
    monkeypatch.setattr(pilot, "_cuda_pixels", decode)
    monkeypatch.setattr(pilot, "model_score", MagicMock())
    options = pilot.AperioOptions(decode="cucim")
    result = pilot._run(hardware, MagicMock(), tmp_path / "slide", slide, options, "cuda")
    assert (result.cpu_batches, result.cuda_batches) == counts
    assert result.fallback_reason == reason
    assert result.validated_codec == "lzw"
    assert result.tiles == 110
    assert all(len(call.args[2]) == 32 for call in decode.call_args_list)


def test_fatal_cuda_error_propagates() -> None:
    hardware = MagicMock()
    with pytest.raises(RuntimeError, match="illegal memory access"):
        pilot._Reader()._fallback(hardware, RuntimeError("CUDA illegal memory access"))
    hardware.cuda.current_stream.return_value.synchronize.side_effect = RuntimeError(
        "CUDA context failed"
    )
    with pytest.raises(RuntimeError, match="context failed"):
        pilot._Reader()._fallback(hardware, RuntimeError("decoder failed"))


def test_cli_open_slide_default(
    monkeypatch: pytest.MonkeyPatch,
    tmp_path: Path,
    capsys: pytest.CaptureFixture[str],
    slide: MagicMock,
) -> None:
    hardware = MagicMock()
    hardware.zeros.return_value.__iadd__.return_value = hardware.zeros.return_value
    hardware.zeros.return_value.item.return_value = 0.0
    constructor = MagicMock()
    constructor.return_value.__enter__.return_value = slide
    slide.read_region.side_effect = lambda *_: Image.new("RGBA", (224, 224))
    monkeypatch.setattr(pilot, "OpenSlide", constructor)
    imports = MagicMock(return_value=hardware)
    monkeypatch.setattr(pilot, "import_module", imports)
    monkeypatch.setattr(pilot, "model_score", MagicMock())
    assert main(["infer-aperio", str(tmp_path / "slide"), "--device=cpu", "--batches=1"]) == 0
    result = json.loads(capsys.readouterr().out)
    assert result["cpu_batches"] == 1
    assert result["cuda_batches"] == 0
    assert result["fallback_reason"] is None
    assert all(call.args[0] != "cucim" for call in imports.call_args_list)


def test_cli_not_installed(
    monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    monkeypatch.setattr(pilot, "import_module", MagicMock(side_effect=ImportError))
    assert main(["infer-aperio", "slide"]) == 2
    assert "model extra" in capsys.readouterr().out
