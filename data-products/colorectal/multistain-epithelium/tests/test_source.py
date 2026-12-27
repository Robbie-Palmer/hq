import hashlib
import io
import json
import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from typing import cast
from zipfile import ZIP_STORED, ZipFile

import pytest
from pydantic import ValidationError
from remotezip import RangeNotSupported

from colorectal_multistain_source.cli import Application
from colorectal_multistain_source.models import (
    MarkerRole,
    NativeAssay,
    NativeTissue,
    SourceArtifact,
    SourceArtifactRole,
    SourceManifest,
)
from colorectal_multistain_source.source import (
    SourceDataError,
    _artifact_records,
    _member_names_sha256,
    _remote_zip_names,
    _verify_dataverse,
    _verify_zenodo,
    acquire_artifact,
    index_native_references,
    load_manifest,
    verify_local_artifact,
    verify_metadata,
)

PROJECT_DIR = Path(__file__).resolve().parents[1]


def _manifest() -> SourceManifest:
    return load_manifest(PROJECT_DIR)


def _dataverse_payload(manifest: SourceManifest) -> dict[str, object]:
    files = [
        {
            "label": artifact.label,
            "dataFile": {
                "id": artifact.datafile_id,
                "persistentId": artifact.persistent_id,
                "filesize": artifact.bytes,
                "contentType": artifact.content_type,
                "checksum": {"type": "MD5", "value": artifact.md5},
            },
        }
        for artifact in manifest.artifacts
    ]
    return {
        "status": "OK",
        "data": {
            "id": 4496,
            "versionNumber": 1,
            "versionMinorNumber": 0,
            "versionState": "RELEASED",
            "releaseTime": "2025-01-21T15:40:45Z",
            "license": {"rightsIdentifier": "CC0-1.0"},
            "files": files,
        },
    }


def _zenodo_payload(manifest: SourceManifest) -> dict[str, object]:
    record = manifest.authoritative_records.zenodo
    return {
        "id": record.record_id,
        "doi": manifest.doi,
        "metadata": {
            "license": {"id": "cc-by-4.0"},
            "description": (
                "Total: 13,179 image/mask pairs. Dataset use must adhere to the CC0 licence."
            ),
        },
        "files": [
            {
                "key": file.name,
                "size": file.bytes,
                "checksum": f"md5:{file.md5}",
            }
            for file in record.files
        ],
    }


def _artifact(manifest: SourceManifest, artifact_id: str) -> SourceArtifact:
    return next(artifact for artifact in manifest.artifacts if artifact.artifact_id == artifact_id)


def _artifact_for_names(
    artifact: SourceArtifact, names: list[str], expected_pair_count: int
) -> SourceArtifact:
    return artifact.model_copy(
        update={
            "expected_pair_count": expected_pair_count,
            "member_names_sha256": _member_names_sha256(names),
        }
    )


def test_manifest_preserves_every_native_assay_marker_and_control() -> None:
    manifest = _manifest()
    image_artifacts = [
        artifact
        for artifact in manifest.artifacts
        if artifact.source_role is SourceArtifactRole.IMAGE_MASK_PAIRS
    ]

    assert len(manifest.artifacts) == 20
    assert len(image_artifacts) == 18
    assert sum(artifact.expected_pair_count or 0 for artifact in image_artifacts) == 13179
    assert {artifact.native_assay for artifact in image_artifacts} == set(NativeAssay)
    assert {
        artifact.native_marker
        for artifact in image_artifacts
        if artifact.marker_role
        in {MarkerRole.MIRNA_PROBE, MarkerRole.NEGATIVE_CONTROL, MarkerRole.POSITIVE_CONTROL}
    } == {"Scrambled probe", "U6 snRNA", "miR-143", "miR-145"}
    assert {
        artifact.native_marker
        for artifact in image_artifacts
        if artifact.marker_role is MarkerRole.PROTEIN
    } == {
        "CD44",
        "CTNND1",
        "E-Cadherin",
        "FSCN1",
        "KLF5",
        "KRAS",
        "Ki-67",
        "LASP1",
        "MACC1",
        "NAIP",
        "SMAD3",
        "Smooth Muscle Actin (SMA)",
        "Vimentin",
    }
    assert manifest.native_corpus.publisher_partition is None
    assert manifest.native_corpus.represented_specimen_group_count == 567
    assert (
        manifest.native_corpus.annotation_validation == "all annotations validated by pathologists"
    )
    assert manifest.rights.canonical.spdx_id == "CC0-1.0"
    assert manifest.rights.zenodo_metadata_discrepancy.platform_license_id == "cc-by-4.0"


def test_dataverse_metadata_matches_pinned_version_files_and_rights() -> None:
    manifest = _manifest()

    result = _verify_dataverse(_dataverse_payload(manifest), manifest)

    assert result["file_count"] == 20
    assert result["total_bytes"] == 470971048454
    assert result["license_spdx_id"] == "CC0-1.0"


def test_dataverse_metadata_rejects_changed_checksum() -> None:
    manifest = _manifest()
    payload = _dataverse_payload(manifest)
    data = payload["data"]
    assert isinstance(data, dict)
    files = data["files"]
    assert isinstance(files, list)
    files[0]["dataFile"]["checksum"]["value"] = "0" * 32

    with pytest.raises(SourceDataError, match="files differ"):
        _verify_dataverse(payload, manifest)


def test_zenodo_metadata_preserves_rights_discrepancy_and_files() -> None:
    manifest = _manifest()

    result = _verify_zenodo(_zenodo_payload(manifest), manifest)

    assert result["rights_discrepancy_preserved"] is True
    assert result["platform_license_id"] == "cc-by-4.0"
    assert result["description_license_spdx_id"] == "CC0-1.0"


@pytest.mark.parametrize(
    "description",
    [
        "Not CC0; 13,179 image/mask pairs.",
        "No CC0 licence applies; 13,179 image/mask pairs.",
    ],
)
def test_zenodo_metadata_rejects_nonaffirmative_description_rights(description: str) -> None:
    manifest = _manifest()
    payload = _zenodo_payload(manifest)
    metadata = payload["metadata"]
    assert isinstance(metadata, dict)
    metadata["description"] = description

    with pytest.raises(SourceDataError, match="pinned corpus size and CC0 terms"):
        _verify_zenodo(payload, manifest)


def test_verify_metadata_writes_stable_payload_without_archive_downloads(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    manifest = _manifest()
    (tmp_path / "manifest.json").write_text(
        (PROJECT_DIR / "manifest.json").read_text(encoding="utf-8"), encoding="utf-8"
    )

    class FakeMetadataClient:
        def get_json_object(self, url: str) -> dict[str, object]:
            if "zenodo" in url:
                return _zenodo_payload(manifest)
            return _dataverse_payload(manifest)

    monkeypatch.setattr(
        "colorectal_multistain_source.source._METADATA_CLIENT", FakeMetadataClient()
    )
    monkeypatch.setattr(
        "colorectal_multistain_source.source.RemoteZip",
        lambda *_args, **_kwargs: pytest.fail("metadata verification opened an archive"),
    )
    monkeypatch.setattr(
        "colorectal_multistain_source.source.requests.get",
        lambda *_args, **_kwargs: pytest.fail("metadata verification downloaded an artifact"),
    )

    report = verify_metadata(tmp_path)

    assert report["verification_mode"] == "publisher metadata only; no archive payloads fetched"
    written = json.loads(
        (tmp_path / "outputs/metadata-verification.json").read_text(encoding="utf-8")
    )
    assert written == report


def test_artifact_records_preserve_pair_and_specimen_group() -> None:
    manifest = _manifest()
    names = [
        "HE/",
        "HE/Cancer/",
        "HE/Cancer/HE__A001-4.jpg",
        "HE/Cancer/HE__A001-4.png",
        "HE/Normal mucosa/",
        "HE/Normal mucosa/HE__A001-1.jpg",
        "HE/Normal mucosa/HE__A001-1.png",
    ]
    artifact = _artifact_for_names(_artifact(manifest, "he"), names, 2)

    records = _artifact_records(manifest, artifact, names)

    assert len(records) == 2
    assert {record.patient_group_id for record in records} == {"A001"}
    assert {record.specimen_group_id for record in records} == {
        "A001:Cancer:4",
        "A001:Normal mucosa:1",
    }
    assert all(
        record.image_member.removesuffix(".jpg") == record.source_pair_stem for record in records
    )
    assert all(
        record.mask_member.removesuffix(".png") == record.source_pair_stem for record in records
    )
    assert all(record.publisher_partition is None for record in records)


def test_artifact_records_preserve_member_case_and_reject_duplicates() -> None:
    manifest = _manifest()
    image_member = "HE/Cancer/HE__A001-4.JPG"
    mask_member = "HE/Cancer/HE__A001-4.PNG"
    artifact = _artifact_for_names(
        _artifact(manifest, "he"), [image_member, mask_member], 1
    )

    records = _artifact_records(manifest, artifact, [image_member, mask_member])

    assert records[0].image_member == image_member
    assert records[0].mask_member == mask_member
    with pytest.raises(SourceDataError, match="duplicate archive members"):
        _artifact_records(manifest, artifact, [image_member, image_member, mask_member])


def test_artifact_records_reject_orphan_masks_and_wrong_core_groups() -> None:
    manifest = _manifest()
    source_artifact = _artifact(manifest, "cd44")
    orphan_names = ["CD44/Cancer/CD44_A001-4.jpg"]
    artifact = _artifact_for_names(source_artifact, orphan_names, 1)

    with pytest.raises(SourceDataError, match="images without masks"):
        _artifact_records(manifest, artifact, orphan_names)
    wrong_core_names = [
        "CD44/Normal mucosa/CD44_A001-4.jpg",
        "CD44/Normal mucosa/CD44_A001-4.png",
    ]
    artifact = _artifact_for_names(source_artifact, wrong_core_names, 1)
    with pytest.raises(SourceDataError, match="conflicts with source tissue"):
        _artifact_records(manifest, artifact, wrong_core_names)


def test_artifact_records_reject_directory_drift() -> None:
    manifest = _manifest()
    artifact = _artifact(manifest, "he")
    changed_names = [
        "HE/Cancer/HE__A999-4.jpg",
        "HE/Cancer/HE__A999-4.png",
    ]

    with pytest.raises(SourceDataError, match="pinned archive directory"):
        _artifact_records(manifest, artifact, changed_names)


def _fake_archive_names(artifact: SourceArtifact) -> list[str]:
    assert artifact.expected_pair_count is not None
    root = artifact.label.removesuffix(".zip")
    names = [f"{root}/", f"{root}/Cancer/", f"{root}/Normal mucosa/"]
    specimen_groups = [
        (patient_number, tissue, core)
        for patient_number in range(1, 101)
        for tissue, cores in (
            (NativeTissue.NORMAL_MUCOSA, (1, 2, 3)),
            (NativeTissue.CANCER, (4, 5, 6)),
        )
        for core in cores
        if not (patient_number <= 33 and tissue is NativeTissue.CANCER and core == 6)
    ]
    assert len(specimen_groups) == 567
    for index in range(artifact.expected_pair_count):
        patient_number, tissue, core = specimen_groups[index % len(specimen_groups)]
        stem = f"{root}/{tissue}/{root}_batch{index:04d}_A{patient_number:03d}-{core}"
        names.extend((f"{stem}.jpg", f"{stem}.png"))
    return names


def test_index_writes_all_stable_native_references_from_zip_metadata(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    manifest = _manifest()
    image_artifacts = [
        artifact
        for artifact in manifest.artifacts
        if artifact.source_role is SourceArtifactRole.IMAGE_MASK_PAIRS
    ]
    names_by_artifact = {
        artifact.artifact_id: _fake_archive_names(artifact) for artifact in image_artifacts
    }
    patched_artifacts = [
        artifact.model_copy(
            update={
                "member_names_sha256": _member_names_sha256(
                    names_by_artifact[artifact.artifact_id]
                )
            }
        )
        if artifact.source_role is SourceArtifactRole.IMAGE_MASK_PAIRS
        else artifact
        for artifact in manifest.artifacts
    ]
    patched_manifest = manifest.model_copy(update={"artifacts": patched_artifacts})
    monkeypatch.setattr(
        "colorectal_multistain_source.source.load_manifest", lambda _root: patched_manifest
    )

    metrics = index_native_references(tmp_path, names_by_artifact)

    assert metrics["record_count"] == 13179
    assert metrics["patient_group_count"] == 100
    assert metrics["paired_image_count"] == metrics["paired_mask_count"] == 13179
    assert metrics["native_index_sha256"] == hashlib.sha256(
        (tmp_path / "outputs/native-index.jsonl").read_bytes()
    ).hexdigest()
    assert metrics["records_by_native_assay"] == {
        "H&E": 552,
        "ISH": 5495,
        "Immunohistochemistry": 7132,
    }
    lines = (tmp_path / "outputs/native-index.jsonl").read_text(encoding="utf-8").splitlines()
    assert len(lines) == 13179
    first = json.loads(lines[0])
    assert first["source_artifact_persistent_id"].startswith("doi:10.18710/DIGQGQ/")


def test_remote_zip_reads_only_member_names(monkeypatch: pytest.MonkeyPatch) -> None:
    manifest = _manifest()
    artifact = _artifact(manifest, "he")

    class FakeRemoteZip:
        def __init__(self, url: str, *, timeout: tuple[int, int]) -> None:
            assert str(artifact.datafile_id) in url
            assert timeout == (10, 60)

        def __enter__(self) -> "FakeRemoteZip":
            return self

        def __exit__(self, *_args: object) -> None:
            return None

        def namelist(self) -> list[str]:
            return ["HE/Cancer/HE__A001-4.jpg", "HE/Cancer/HE__A001-4.png"]

    monkeypatch.setattr("colorectal_multistain_source.source.RemoteZip", FakeRemoteZip)

    assert _remote_zip_names(artifact) == [
        "HE/Cancer/HE__A001-4.jpg",
        "HE/Cancer/HE__A001-4.png",
    ]


def test_remote_zip_uses_bounded_ranges_and_rejects_full_responses(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    manifest = _manifest()
    artifact = _artifact(manifest, "he")
    archive_buffer = io.BytesIO()
    with ZipFile(archive_buffer, "w", compression=ZIP_STORED) as archive:
        archive.writestr("HE/Cancer/HE__A001-4.jpg", b"j" * (8 * 1024 * 1024))
        archive.writestr("HE/Cancer/HE__A001-4.png", b"mask")
    payload = archive_buffer.getvalue()
    range_response_finished = threading.Event()
    ignored_headers_sent = threading.Event()
    allow_ignored_body = threading.Event()
    ignored_response_finished = threading.Event()
    state: dict[str, object] = {
        "ignore_ranges": False,
        "requested_ranges": [],
        "transferred_bytes": [],
    }

    class ArchiveHandler(BaseHTTPRequestHandler):
        protocol_version = "HTTP/1.0"

        def do_GET(self) -> None:
            range_header = self.headers.get("Range")
            requested_ranges = cast(list[str | None], state["requested_ranges"])
            transferred_bytes = cast(list[int], state["transferred_bytes"])
            requested_ranges.append(range_header)
            if state["ignore_ranges"]:
                self.send_response(200)
                self.send_header("Content-Length", str(len(payload)))
                self.end_headers()
                ignored_headers_sent.set()
                allow_ignored_body.wait(timeout=2)
                transferred = 0
                try:
                    for offset in range(0, len(payload), 16 * 1024):
                        chunk = payload[offset : offset + 16 * 1024]
                        self.wfile.write(chunk)
                        self.wfile.flush()
                        transferred += len(chunk)
                except (BrokenPipeError, ConnectionResetError):
                    pass
                finally:
                    transferred_bytes.append(transferred)
                    ignored_response_finished.set()
                return
            assert range_header is not None
            range_spec = range_header.removeprefix("bytes=")
            start_text, end_text = range_spec.split("-", maxsplit=1)
            if not start_text:
                start = max(0, len(payload) - int(end_text))
                end = len(payload) - 1
            else:
                start = int(start_text)
                end = int(end_text) if end_text else len(payload) - 1
            body = payload[start : end + 1]
            self.send_response(206)
            self.send_header("Content-Length", str(len(body)))
            self.send_header("Content-Range", f"bytes {start}-{end}/{len(payload)}")
            self.end_headers()
            self.wfile.write(body)
            transferred_bytes.append(len(body))
            range_response_finished.set()

        def log_message(self, format: str, *_args: object) -> None:  # noqa: A002
            del format
            return None

    server = ThreadingHTTPServer(("127.0.0.1", 0), ArchiveHandler)
    thread = threading.Thread(target=server.serve_forever, daemon=True)
    thread.start()
    try:
        url = f"http://127.0.0.1:{server.server_port}/archive.zip"
        monkeypatch.setattr(
            "colorectal_multistain_source.source._artifact_url", lambda _artifact: url
        )

        assert _remote_zip_names(artifact) == [
            "HE/Cancer/HE__A001-4.jpg",
            "HE/Cancer/HE__A001-4.png",
        ]
        assert range_response_finished.wait(timeout=2)
        requested_ranges = cast(list[str | None], state["requested_ranges"])
        transferred_bytes = cast(list[int], state["transferred_bytes"])
        assert requested_ranges == ["bytes=-65536"]
        assert sum(transferred_bytes) == 65536

        state["ignore_ranges"] = True
        requested_ranges.clear()
        transferred_bytes.clear()
        with pytest.raises(RangeNotSupported, match="doesn't support range requests"):
            _remote_zip_names(artifact)
        assert ignored_headers_sent.wait(timeout=2)
        allow_ignored_body.set()
        assert ignored_response_finished.wait(timeout=2)
        assert requested_ranges == ["bytes=-65536"]
        assert sum(transferred_bytes) <= 65536
    finally:
        allow_ignored_body.set()
        server.shutdown()
        server.server_close()
        thread.join()


def test_acquire_streams_one_explicit_artifact_and_verifies_it(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    manifest = _manifest()
    payload = b"publisher artifact"
    digest = hashlib.md5(payload, usedforsecurity=False).hexdigest()
    source_artifact = _artifact(manifest, "readme")
    artifact = source_artifact.model_copy(update={"bytes": len(payload), "md5": digest})
    patched_manifest = manifest.model_copy(
        update={
            "artifacts": [
                artifact if item.artifact_id == artifact.artifact_id else item
                for item in manifest.artifacts
            ]
        }
    )
    monkeypatch.setattr(
        "colorectal_multistain_source.source.load_manifest", lambda _root: patched_manifest
    )

    class FakeResponse:
        def __enter__(self) -> "FakeResponse":
            return self

        def __exit__(self, *_args: object) -> None:
            return None

        def raise_for_status(self) -> None:
            return None

        def iter_content(self, *, chunk_size: int) -> list[bytes]:
            assert chunk_size == 1024 * 1024
            return [payload]

    def fake_get(url: str, *, stream: bool, timeout: tuple[int, int]) -> FakeResponse:
        assert str(artifact.datafile_id) in url
        assert stream is True
        assert timeout == (10, 120)
        return FakeResponse()

    monkeypatch.setattr("colorectal_multistain_source.source.requests.get", fake_get)

    acquired = acquire_artifact("readme", tmp_path)

    assert acquired.read_bytes() == payload
    assert not list(acquired.parent.glob(f".{acquired.name}.*.part"))
    verify_local_artifact(acquired, artifact)


def test_acquire_rejects_oversized_response_and_removes_temporary_file(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    manifest = _manifest()
    source_artifact = _artifact(manifest, "readme")
    artifact = source_artifact.model_copy(update={"bytes": 4})
    patched_manifest = manifest.model_copy(
        update={
            "artifacts": [
                artifact if item.artifact_id == artifact.artifact_id else item
                for item in manifest.artifacts
            ]
        }
    )
    monkeypatch.setattr(
        "colorectal_multistain_source.source.load_manifest", lambda _root: patched_manifest
    )

    class FakeResponse:
        def __enter__(self) -> "FakeResponse":
            return self

        def __exit__(self, *_args: object) -> None:
            return None

        def raise_for_status(self) -> None:
            return None

        def iter_content(self, *, chunk_size: int) -> list[bytes]:
            assert chunk_size == 1024 * 1024
            return [b"1234", b"5"]

    monkeypatch.setattr(
        "colorectal_multistain_source.source.requests.get",
        lambda *_args, **_kwargs: FakeResponse(),
    )

    with pytest.raises(SourceDataError, match="exceeds declared byte count"):
        acquire_artifact("readme", tmp_path)

    destination = tmp_path / "data/raw" / artifact.label
    assert not destination.exists()
    assert not list(destination.parent.glob(f".{destination.name}.*.part"))


def test_cli_validates_root_and_artifact_id_before_use(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    with pytest.raises(ValidationError):
        Application(root=cast(str, []))

    application = Application()
    called = False

    def fake_acquire(_artifact_id: str, _root: Path) -> Path:
        nonlocal called
        called = True
        return Path("unused")

    monkeypatch.setattr("colorectal_multistain_source.cli.acquire_artifact", fake_acquire)

    with pytest.raises(ValidationError):
        application.acquire("INVALID ID")
    assert called is False


def test_local_verification_rejects_changed_artifact(tmp_path: Path) -> None:
    manifest = _manifest()
    artifact = _artifact(manifest, "readme")
    path = tmp_path / artifact.label
    path.write_bytes(b"changed")

    with pytest.raises(SourceDataError, match="byte count differs"):
        verify_local_artifact(path, artifact)


def test_local_verification_rejects_same_size_wrong_content(tmp_path: Path) -> None:
    manifest = _manifest()
    artifact = _artifact(manifest, "readme")
    path = tmp_path / artifact.label
    path.write_bytes(b"x" * artifact.bytes)

    with pytest.raises(SourceDataError, match="MD5 differs"):
        verify_local_artifact(path, artifact)
