from __future__ import annotations

import hashlib
import io
import json
import tarfile
from pathlib import Path

import pytest

from pathologize_tiling_benchmark import tiff_fixtures
from pathologize_tiling_benchmark.tiff_fixtures import (
    acquire_tiff_gpu_fixtures,
    verify_tiff_gpu_fixtures,
)


def _digest(content: bytes) -> str:
    return hashlib.sha256(content).hexdigest()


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
