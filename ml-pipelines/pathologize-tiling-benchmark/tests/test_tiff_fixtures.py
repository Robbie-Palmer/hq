from __future__ import annotations

import hashlib
import io
import json
import tarfile
from pathlib import Path
from typing import BinaryIO, TextIO, cast

import pytest

from pathologize_tiling_benchmark import tiff_fixtures
from pathologize_tiling_benchmark.tiff_fixtures import (
    acquire_tiff_gpu_fixtures,
    stage_tiff_gpu_fixtures,
    verify_tiff_gpu_fixtures,
)


def _digest(content: bytes) -> str:
    return hashlib.sha256(content).hexdigest()


def _write_manifest(
    path: Path,
    *,
    packaging: str,
    member_path: str,
    expected_content: bytes,
) -> None:
    path.write_text(
        json.dumps(
            {
                "schema_version": "pathologize.tiff-gpu-fixtures.v1",
                "sources": [
                    {
                        "id": "fixture-source",
                        "url": f"https://fixtures.example/fixture.{packaging}",
                        "bytes": len(expected_content) if packaging == "file" else 1,
                        "sha256": _digest(expected_content) if packaging == "file" else "0" * 64,
                        "packaging": packaging,
                        "revision": "v1",
                        "source_commit": None,
                        "license": "CC0-1.0",
                        "members": [
                            {
                                "path": member_path,
                                "bytes": len(expected_content),
                                "sha256": _digest(expected_content),
                                "format": "tiled_tiff",
                                "codec": "none",
                                "license_spdx": "CC0-1.0",
                            }
                        ],
                    }
                ],
            }
        ),
        encoding="utf-8",
    )


def test_tiff_fixture_acquisition_reuses_verified_members(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    direct_content = b"direct fixture"
    archived_content = b"archived fixture"
    manifest_path = tmp_path / "manifest.json"
    manifest_path.write_text(
        json.dumps(
            {
                "schema_version": "pathologize.tiff-gpu-fixtures.v1",
                "sources": [
                    {
                        "id": "direct",
                        "url": "https://fixtures.example/direct.tiff",
                        "bytes": len(direct_content),
                        "sha256": _digest(direct_content),
                        "packaging": "file",
                        "revision": "v1",
                        "source_commit": None,
                        "license": "CC0-1.0",
                        "members": [
                            {
                                "path": "direct.tiff",
                                "bytes": len(direct_content),
                                "sha256": _digest(direct_content),
                                "format": "tiled_tiff",
                                "codec": "none",
                                "license_spdx": "CC0-1.0",
                            }
                        ],
                    },
                    {
                        "id": "archive",
                        "url": "https://fixtures.example/fixtures.tar",
                        "bytes": 1,
                        "sha256": "0" * 64,
                        "packaging": "tar",
                        "revision": "v1",
                        "source_commit": None,
                        "license": "CC-BY-4.0",
                        "members": [
                            {
                                "path": "nested/archive.tiff",
                                "bytes": len(archived_content),
                                "sha256": _digest(archived_content),
                                "format": "tiled_tiff",
                                "codec": "lzw",
                                "license_spdx": "CC-BY-4.0",
                            }
                        ],
                    },
                ],
            }
        ),
        encoding="utf-8",
    )

    install_options: list[dict[str, object]] = []

    def fake_install(client: object, url: str, destination: Path, **kwargs: object) -> bool:
        install_options.append({"client": client, **kwargs})
        destination.parent.mkdir(parents=True, exist_ok=True)
        if url.endswith("direct.tiff"):
            destination.write_bytes(direct_content)
            return True
        with tarfile.open(destination, "w") as archive:
            member = tarfile.TarInfo("nested/archive.tiff")
            member.size = len(archived_content)
            archive.addfile(member, io.BytesIO(archived_content))
        return True

    monkeypatch.setattr(tiff_fixtures, "install_https_artifact", fake_install)
    fixture_root = tmp_path / "fixtures"

    assert acquire_tiff_gpu_fixtures(manifest_path, fixture_root) == {
        "acquired": 2,
        "reused": 0,
    }
    expected_common = {
        "artifact_kind": "TIFF fixture source",
        "allowed_redirect_hosts": frozenset({"fixtures.example"}),
        "allowed_redirect_host_suffixes": tiff_fixtures.TIFF_FIXTURE_REDIRECT_SUFFIXES,
    }
    assert install_options == [
        {
            "client": tiff_fixtures._artifact_client("https://fixtures.example/direct.tiff"),
            "expected_bytes": len(direct_content),
            "expected_sha256": _digest(direct_content),
            **expected_common,
        },
        {
            "client": tiff_fixtures._artifact_client("https://fixtures.example/fixtures.tar"),
            "expected_bytes": 1,
            "expected_sha256": "0" * 64,
            **expected_common,
        },
    ]
    assert acquire_tiff_gpu_fixtures(manifest_path, fixture_root) == {
        "acquired": 0,
        "reused": 2,
    }
    assert verify_tiff_gpu_fixtures(manifest_path, fixture_root) == 2

    backup_root = tiff_fixtures._fixture_backup_path(fixture_root)
    fixture_root.replace(backup_root)
    assert verify_tiff_gpu_fixtures(manifest_path, fixture_root) == 2
    assert fixture_root.is_dir()
    assert not backup_root.exists()

    lock_path = fixture_root.parent / f".{fixture_root.name}.lock"
    original_open = Path.open

    def open_read_only_lock(
        path: Path,
        mode: str = "r",
        buffering: int = -1,
        encoding: str | None = None,
        errors: str | None = None,
        newline: str | None = None,
    ) -> BinaryIO | TextIO:
        if path == lock_path and mode == "a+b":
            raise PermissionError(lock_path)
        return cast(
            BinaryIO | TextIO,
            original_open(path, mode, buffering, encoding, errors, newline),
        )

    with monkeypatch.context() as lock_context:
        lock_context.setattr(Path, "open", open_read_only_lock)
        assert verify_tiff_gpu_fixtures(manifest_path, fixture_root) == 2

    abandoned_part = fixture_root / ".artifact-abandoned.part"
    abandoned_temporary = fixture_root / "nested/.artifact-abandoned.tmp"
    abandoned_part.write_bytes(b"partial")
    abandoned_temporary.write_bytes(b"partial")
    assert acquire_tiff_gpu_fixtures(manifest_path, fixture_root) == {
        "acquired": 0,
        "reused": 2,
    }
    assert not abandoned_part.exists()
    assert not abandoned_temporary.exists()

    staged_root = tmp_path / "staged"
    assert stage_tiff_gpu_fixtures(manifest_path, fixture_root, staged_root) == 2
    assert (staged_root / "direct.tiff").read_bytes() == direct_content
    assert (staged_root / "nested/archive.tiff").read_bytes() == archived_content

    (fixture_root / "undeclared-private.tiff").write_bytes(b"private")
    with pytest.raises(tiff_fixtures.AcquisitionError, match="undeclared files"):
        verify_tiff_gpu_fixtures(manifest_path, fixture_root)


def test_tiff_fixture_paths_cannot_follow_links_outside_root(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    manifest_path = tmp_path / "manifest.json"
    _write_manifest(
        manifest_path,
        packaging="file",
        member_path="linked/fixture.tiff",
        expected_content=b"fixture",
    )
    fixture_root = tmp_path / "fixtures"
    fixture_root.mkdir()
    outside = tmp_path / "outside"
    outside.mkdir()
    (fixture_root / "linked").symlink_to(outside, target_is_directory=True)
    install_called = False

    def record_install(*_args: object, **_kwargs: object) -> bool:
        nonlocal install_called
        install_called = True
        return True

    monkeypatch.setattr(tiff_fixtures, "install_https_artifact", record_install)

    with pytest.raises(tiff_fixtures.AcquisitionError, match="symbolic link"):
        acquire_tiff_gpu_fixtures(manifest_path, fixture_root)

    assert not install_called
    assert list(outside.iterdir()) == []


def test_tar_members_are_verified_before_replacing_live_fixtures(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    direct_content = b"new direct fixture"
    expected_content = b"expected archive fixture"
    manifest_path = tmp_path / "manifest.json"
    manifest_path.write_text(
        json.dumps(
            {
                "schema_version": "pathologize.tiff-gpu-fixtures.v1",
                "sources": [
                    {
                        "id": "direct",
                        "url": "https://fixtures.example/direct.tiff",
                        "bytes": len(direct_content),
                        "sha256": _digest(direct_content),
                        "packaging": "file",
                        "revision": "v2",
                        "source_commit": None,
                        "license": "CC0-1.0",
                        "members": [
                            {
                                "path": "direct.tiff",
                                "bytes": len(direct_content),
                                "sha256": _digest(direct_content),
                                "format": "tiled_tiff",
                                "codec": "none",
                                "license_spdx": "CC0-1.0",
                            }
                        ],
                    },
                    {
                        "id": "archive",
                        "url": "https://fixtures.example/fixture.tar",
                        "bytes": 1,
                        "sha256": "0" * 64,
                        "packaging": "tar",
                        "revision": "v2",
                        "source_commit": None,
                        "license": "CC0-1.0",
                        "members": [
                            {
                                "path": "nested/fixture.tiff",
                                "bytes": len(expected_content),
                                "sha256": _digest(expected_content),
                                "format": "tiled_tiff",
                                "codec": "none",
                                "license_spdx": "CC0-1.0",
                            }
                        ],
                    },
                ],
            }
        ),
        encoding="utf-8",
    )
    fixture_root = tmp_path / "fixtures"
    direct_path = fixture_root / "direct.tiff"
    live_path = fixture_root / "nested/fixture.tiff"
    live_path.parent.mkdir(parents=True)
    direct_path.write_bytes(b"previous direct fixture")
    live_path.write_bytes(b"previous")

    def install_invalid_archive(
        _client: object, url: str, destination: Path, **_kwargs: object
    ) -> bool:
        if url.endswith("direct.tiff"):
            destination.parent.mkdir(parents=True, exist_ok=True)
            destination.write_bytes(direct_content)
            return True
        with tarfile.open(destination, "w") as archive:
            member = tarfile.TarInfo("nested/fixture.tiff")
            member.size = len(expected_content)
            archive.addfile(member, io.BytesIO(b"x" * len(expected_content)))
        return True

    monkeypatch.setattr(
        tiff_fixtures,
        "install_https_artifact",
        install_invalid_archive,
    )

    with pytest.raises(tiff_fixtures.AcquisitionError, match="failed verification"):
        acquire_tiff_gpu_fixtures(manifest_path, fixture_root)

    assert direct_path.read_bytes() == b"previous direct fixture"
    assert live_path.read_bytes() == b"previous"
