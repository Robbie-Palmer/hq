from __future__ import annotations

import fcntl
import shutil
from collections.abc import Generator
from contextlib import contextmanager
from pathlib import Path
from tempfile import TemporaryDirectory
from typing import BinaryIO
from urllib.parse import urlsplit

from data_artifacts.acquisition import (
    AcquisitionError,
    HttpsMetadataClient,
    extract_tar_members,
    install_https_artifact,
    verify_file_integrity,
)
from data_artifacts.files import resolve_under, write_stream

from .tiff_gpu_contracts import TiffFixtureManifest, TiffFixtureSource

TIFF_FIXTURE_DOWNLOAD_TIMEOUT_SECONDS = 600
TIFF_FIXTURE_USER_AGENT = "pathologize-tiling-benchmark/0.1"
TIFF_FIXTURE_REDIRECT_SUFFIXES = (".githubusercontent.com",)


def load_fixture_manifest(path: Path) -> TiffFixtureManifest:
    return TiffFixtureManifest.model_validate_json(path.read_text(encoding="utf-8"))


def fixture_member_path(root: Path, relative_path: str) -> Path:
    try:
        return resolve_under(root, relative_path)
    except ValueError as error:
        raise AcquisitionError(f"fixture member escapes root: {relative_path}") from error


def _fixture_backup_path(root: Path) -> Path:
    return root.parent / f".{root.name}.previous"


def _open_fixture_lock(lock_path: Path, *, exclusive: bool) -> BinaryIO:
    lock_path.parent.mkdir(parents=True, exist_ok=True)
    try:
        return lock_path.open("a+b")
    except PermissionError:
        if exclusive:
            raise
        return lock_path.open("rb")


def _recover_interrupted_fixture_publish(root: Path) -> None:
    backup = _fixture_backup_path(root)
    if not backup.exists():
        return
    if root.exists():
        shutil.rmtree(backup)
    else:
        backup.replace(root)


@contextmanager
def _fixture_root_lock(root: Path, *, exclusive: bool) -> Generator[None]:
    lock_path = root.parent / f".{root.name}.lock"
    with _open_fixture_lock(lock_path, exclusive=exclusive) as lock:
        operation = fcntl.LOCK_EX if exclusive else fcntl.LOCK_SH
        fcntl.flock(lock, operation)
        try:
            if not exclusive and _fixture_backup_path(root).exists():
                fcntl.flock(lock, fcntl.LOCK_EX)
                _recover_interrupted_fixture_publish(root)
                fcntl.flock(lock, fcntl.LOCK_SH)
            elif exclusive:
                _recover_interrupted_fixture_publish(root)
            yield
        finally:
            fcntl.flock(lock, fcntl.LOCK_UN)


def _remove_abandoned_temporary_files(root: Path) -> None:
    if not root.exists():
        return
    for path in root.rglob(".artifact-*"):
        if path.is_file() and not path.is_symlink() and path.suffix in {".part", ".tmp"}:
            path.unlink()


def _members_are_valid(root: Path, source: TiffFixtureSource) -> bool:
    try:
        for member in source.members:
            path = fixture_member_path(root, member.path)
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


def _verify_fixture_inventory(root: Path, manifest: TiffFixtureManifest) -> None:
    declared = {member.path for source in manifest.sources for member in source.members}
    actual: set[str] = set()
    if root.exists():
        for path in root.rglob("*"):
            if path.is_symlink():
                raise AcquisitionError(f"fixture root contains a symbolic link: {path}")
            if path.is_file():
                actual.add(path.relative_to(root).as_posix())
    undeclared = sorted(actual - declared)
    if undeclared:
        raise AcquisitionError(f"fixture root contains undeclared files: {', '.join(undeclared)}")


def _verify_fixture_set(root: Path, manifest: TiffFixtureManifest) -> int:
    for source in manifest.sources:
        if not _members_are_valid(root, source):
            raise AcquisitionError(f"fixture source failed verification: {source.id}")
    _verify_fixture_inventory(root, manifest)
    return sum(len(source.members) for source in manifest.sources)


def _artifact_client(url: str) -> HttpsMetadataClient:
    parsed = urlsplit(url)
    if parsed.scheme != "https" or parsed.hostname is None:
        raise AcquisitionError(f"fixture URL must use HTTPS and include a host: {url}")
    return HttpsMetadataClient(
        allowed_hosts=frozenset({parsed.hostname}),
        user_agent=TIFF_FIXTURE_USER_AGENT,
        timeout_seconds=TIFF_FIXTURE_DOWNLOAD_TIMEOUT_SECONDS,
    )


def _install_source(source: TiffFixtureSource, destination: Path) -> None:
    client = _artifact_client(source.url)
    install_https_artifact(
        client,
        source.url,
        destination,
        expected_bytes=source.bytes,
        expected_sha256=source.sha256,
        artifact_kind="TIFF fixture source",
        allowed_redirect_hosts=client.allowed_hosts,
        allowed_redirect_host_suffixes=TIFF_FIXTURE_REDIRECT_SUFFIXES,
    )


def _publish_staged_members(
    staging_root: Path, destination_root: Path, source: TiffFixtureSource
) -> None:
    paths = tuple(
        (
            fixture_member_path(staging_root, member.path),
            fixture_member_path(destination_root, member.path),
        )
        for member in source.members
    )
    for staged, destination in paths:
        with staged.open("rb") as content:
            write_stream(destination, content)


def _publish_staged_fixture_set(staging_root: Path, destination_root: Path) -> None:
    backup = _fixture_backup_path(destination_root)
    if backup.exists():
        raise AcquisitionError(f"fixture backup already exists: {backup}")
    destination_existed = destination_root.exists()
    if destination_existed:
        destination_root.replace(backup)
    try:
        staging_root.replace(destination_root)
    except BaseException:
        if destination_existed and backup.exists() and not destination_root.exists():
            backup.replace(destination_root)
        raise
    if backup.exists():
        shutil.rmtree(backup)


def _acquire_source(root: Path, source: TiffFixtureSource) -> None:
    if source.packaging == "file":
        if len(source.members) != 1:
            raise ValueError(f"file source {source.id} must contain exactly one member")
        member = source.members[0]
        if source.bytes != member.bytes or source.sha256 != member.sha256:
            raise ValueError(f"file source {source.id} integrity must match its member")
        _install_source(source, fixture_member_path(root, member.path))
        return

    archive_name = Path(urlsplit(source.url).path).name
    if not archive_name:
        raise ValueError(f"tar source {source.id} URL must end in a filename")
    with TemporaryDirectory(prefix="pathologize-tiff-fixtures-") as temporary_directory:
        temporary_root = Path(temporary_directory)
        archive = temporary_root / archive_name
        staging_root = temporary_root / "staged"
        _install_source(source, archive)
        extract_tar_members(
            archive,
            staging_root,
            tuple(member.path for member in source.members),
        )
        if not _members_are_valid(staging_root, source):
            raise AcquisitionError(f"acquired fixture source failed verification: {source.id}")
        _publish_staged_members(staging_root, root, source)


def acquire_tiff_gpu_fixtures(manifest_path: Path, fixture_root: Path) -> dict[str, int]:
    manifest = load_fixture_manifest(manifest_path)
    with _fixture_root_lock(fixture_root, exclusive=True):
        fixture_root.mkdir(parents=True, exist_ok=True)
        _remove_abandoned_temporary_files(fixture_root)
        _verify_fixture_inventory(fixture_root, manifest)
        source_validity = tuple(
            (source, _members_are_valid(fixture_root, source)) for source in manifest.sources
        )
        if all(is_valid for _, is_valid in source_validity):
            return {
                "acquired": 0,
                "reused": sum(len(source.members) for source in manifest.sources),
            }

        with TemporaryDirectory(
            prefix=f".{fixture_root.name}.staging-",
            dir=fixture_root.parent,
        ) as temporary_directory:
            staging_root = Path(temporary_directory)
            acquired = 0
            reused = 0
            for source, is_valid in source_validity:
                if is_valid:
                    _publish_staged_members(fixture_root, staging_root, source)
                    reused += len(source.members)
                else:
                    _acquire_source(staging_root, source)
                    if not _members_are_valid(staging_root, source):
                        raise AcquisitionError(
                            f"acquired fixture source failed verification: {source.id}"
                        )
                    acquired += len(source.members)
            _verify_fixture_set(staging_root, manifest)
            staging_root.chmod(fixture_root.stat().st_mode & 0o777)
            _publish_staged_fixture_set(staging_root, fixture_root)
        _verify_fixture_set(fixture_root, manifest)
        return {"acquired": acquired, "reused": reused}


def verify_tiff_gpu_fixtures(manifest_path: Path, fixture_root: Path) -> int:
    manifest = load_fixture_manifest(manifest_path)
    with _fixture_root_lock(fixture_root, exclusive=False):
        return _verify_fixture_set(fixture_root, manifest)


def stage_tiff_gpu_fixture_snapshot(
    manifest: TiffFixtureManifest, fixture_root: Path, destination_root: Path
) -> int:
    with _fixture_root_lock(fixture_root, exclusive=False):
        count = _verify_fixture_set(fixture_root, manifest)
        for source in manifest.sources:
            _publish_staged_members(fixture_root, destination_root, source)
        _verify_fixture_set(destination_root, manifest)
        return count


def stage_tiff_gpu_fixtures(manifest_path: Path, fixture_root: Path, destination_root: Path) -> int:
    manifest = load_fixture_manifest(manifest_path)
    return stage_tiff_gpu_fixture_snapshot(manifest, fixture_root, destination_root)
