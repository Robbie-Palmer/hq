from __future__ import annotations

from pathlib import Path
from tempfile import TemporaryDirectory
from urllib.parse import urlsplit

from data_artifacts.acquisition import (
    AcquisitionError,
    download_verified_https_file,
    extract_tar_members,
    verify_file_integrity,
)

from .tiff_gpu_contracts import TiffFixtureManifest, TiffFixtureSource

TIFF_FIXTURE_DOWNLOAD_TIMEOUT_SECONDS = 600


def load_fixture_manifest(path: Path) -> TiffFixtureManifest:
    return TiffFixtureManifest.model_validate_json(path.read_text(encoding="utf-8"))


def _members_are_valid(root: Path, source: TiffFixtureSource) -> bool:
    try:
        for member in source.members:
            path = root / member.path
            if not path.is_file():
                return False
            verify_file_integrity(
                path,
                expected_bytes=member.bytes,
                expected_sha256=member.sha256,
            )
    except AcquisitionError:
        return False
    return True


def _acquire_source(root: Path, source: TiffFixtureSource) -> None:
    if source.packaging == "file":
        if len(source.members) != 1:
            raise ValueError(f"file source {source.id} must contain exactly one member")
        member = source.members[0]
        if source.bytes != member.bytes or source.sha256 != member.sha256:
            raise ValueError(f"file source {source.id} integrity must match its member")
        download_verified_https_file(
            source.url,
            root / member.path,
            expected_bytes=source.bytes,
            expected_sha256=source.sha256,
            timeout_seconds=TIFF_FIXTURE_DOWNLOAD_TIMEOUT_SECONDS,
        )
        return

    archive_name = Path(urlsplit(source.url).path).name
    if not archive_name:
        raise ValueError(f"tar source {source.id} URL must end in a filename")
    with TemporaryDirectory(prefix="pathologize-tiff-fixtures-") as temporary_directory:
        archive = Path(temporary_directory) / archive_name
        download_verified_https_file(
            source.url,
            archive,
            expected_bytes=source.bytes,
            expected_sha256=source.sha256,
            timeout_seconds=TIFF_FIXTURE_DOWNLOAD_TIMEOUT_SECONDS,
        )
        extract_tar_members(archive, root, tuple(member.path for member in source.members))


def acquire_tiff_gpu_fixtures(manifest_path: Path, fixture_root: Path) -> dict[str, int]:
    manifest = load_fixture_manifest(manifest_path)
    fixture_root.mkdir(parents=True, exist_ok=True)
    acquired = 0
    reused = 0
    for source in manifest.sources:
        if _members_are_valid(fixture_root, source):
            reused += len(source.members)
            continue
        _acquire_source(fixture_root, source)
        if not _members_are_valid(fixture_root, source):
            raise AcquisitionError(f"acquired fixture source failed verification: {source.id}")
        acquired += len(source.members)
    return {"acquired": acquired, "reused": reused}


def verify_tiff_gpu_fixtures(manifest_path: Path, fixture_root: Path) -> int:
    manifest = load_fixture_manifest(manifest_path)
    for source in manifest.sources:
        if not _members_are_valid(fixture_root, source):
            raise AcquisitionError(f"fixture source failed verification: {source.id}")
    return sum(len(source.members) for source in manifest.sources)
