from __future__ import annotations

import hashlib
import io
import tarfile
import zipfile
from collections.abc import Callable
from http.client import HTTPMessage
from pathlib import Path
from typing import IO, cast
from urllib.request import Request

import pytest

from data_artifacts import acquisition
from data_artifacts.acquisition import (
    AcquisitionError,
    HttpsMetadataClient,
    extract_tar_members,
    extract_zip_archive,
    html_directory_basenames,
    install_https_artifact,
    list_anonymous_ftp_files,
    normalize_line_endings,
    verify_file_integrity,
)


def _client() -> HttpsMetadataClient:
    return HttpsMetadataClient(
        allowed_hosts=frozenset({"metadata.example"}),
        user_agent="data-artifacts-test/1.0",
    )


def test_https_metadata_client_reads_allowlisted_objects(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    class Response:
        def __enter__(self) -> Response:
            return self

        def __exit__(self, *_args: object) -> None:
            return None

        def read(self) -> bytes:
            return b'{"accession":"example"}'

    def fake_open(request: Request, timeout: float) -> Response:
        assert request.full_url == "https://metadata.example/record"
        assert request.get_header("User-agent") == "data-artifacts-test/1.0"
        assert timeout == 120
        return Response()

    monkeypatch.setattr(acquisition, "_open_without_redirects", fake_open)

    assert _client().get_json_object("https://metadata.example/record") == {"accession": "example"}


def test_https_metadata_client_posts_json_without_following_redirects(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    class Response:
        def __enter__(self) -> Response:
            return self

        def __exit__(self, *_args: object) -> None:
            return None

        def read(self) -> bytes:
            return b'{"data":{"release":46}}'

    def fake_open(request: Request, timeout: float) -> Response:
        assert request.full_url == "https://metadata.example/query"
        assert request.method == "POST"
        assert request.data == b'{"query":"status"}'
        assert request.get_header("Content-type") == "application/json"
        assert timeout == 120
        return Response()

    monkeypatch.setattr(acquisition, "_open_without_redirects", fake_open)

    assert _client().post_json_object("https://metadata.example/query", {"query": "status"}) == {
        "data": {"release": 46}
    }


@pytest.mark.parametrize(
    "url",
    ["http://metadata.example/record", "https://untrusted.example/record"],
)
def test_https_metadata_client_rejects_unallowlisted_urls(url: str) -> None:
    client = _client()

    with pytest.raises(AcquisitionError, match="not allowlisted"):
        client.get_bytes(url)


def test_https_metadata_client_rejects_redirects() -> None:
    handler = acquisition._RejectRedirects()
    request = Request("https://metadata.example/record")

    with pytest.raises(AcquisitionError, match="redirects are not allowed"):
        handler.redirect_request(
            request,
            object(),
            302,
            "Found",
            {},
            "https://untrusted.example/record",
        )


def test_artifact_redirects_are_bounded_and_allowlisted() -> None:
    handler = acquisition._BoundedHttpsRedirects(
        frozenset({"objects.example"}), (".storage.example",)
    )
    request = Request("https://metadata.example/artifact")

    redirected = handler.redirect_request(
        request,
        cast(IO[bytes], io.BytesIO()),
        302,
        "Found",
        HTTPMessage(),
        "https://bucket.storage.example/object?signature=example",
    )

    assert redirected is not None
    assert redirected.full_url == "https://bucket.storage.example/object?signature=example"
    assert handler.max_redirections == 3


@pytest.mark.parametrize(
    "url",
    [
        "http://objects.example/object",
        "https://untrusted.example/object",
        "https://user@objects.example/object",
        "https://objects.example:8443/object",
    ],
)
def test_artifact_redirects_reject_unsafe_destinations(url: str) -> None:
    handler = acquisition._BoundedHttpsRedirects(frozenset({"objects.example"}), ())

    with pytest.raises(AcquisitionError, match="redirect is not allowlisted"):
        handler.redirect_request(
            Request("https://metadata.example/artifact"),
            cast(IO[bytes], io.BytesIO()),
            302,
            "Found",
            HTTPMessage(),
            url,
        )


def test_https_metadata_client_requires_json_objects(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(HttpsMetadataClient, "get_bytes", lambda _self, _url: b"[]")
    client = _client()

    with pytest.raises(AcquisitionError, match="did not return an object"):
        client.get_json_object("https://metadata.example/record")


def test_https_artifact_install_is_bounded_atomic_and_reusable(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    payload = b"verified artifact"

    monkeypatch.setattr(
        acquisition,
        "_open_with_bounded_https_redirects",
        lambda *_args, **_kwargs: io.BytesIO(payload),
    )
    destination = tmp_path / "artifact.bin"
    legacy_partial = tmp_path / ".artifact.bin.part"
    legacy_partial.write_bytes(b"another download")

    installed = install_https_artifact(
        _client(),
        "https://metadata.example/artifact.bin",
        destination,
        expected_bytes=len(payload),
        expected_md5=hashlib.md5(payload, usedforsecurity=False).hexdigest(),
        expected_sha256=hashlib.sha256(payload).hexdigest(),
    )

    assert installed is True
    assert destination.read_bytes() == payload
    assert legacy_partial.read_bytes() == b"another download"
    assert (
        install_https_artifact(
            _client(),
            "https://metadata.example/artifact.bin",
            destination,
            expected_bytes=len(payload),
            expected_sha256=hashlib.sha256(payload).hexdigest(),
        )
        is False
    )


def test_https_artifact_install_removes_only_its_failed_temporary_file(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(
        acquisition,
        "_open_with_bounded_https_redirects",
        lambda *_args, **_kwargs: io.BytesIO(b"too many bytes"),
    )
    destination = tmp_path / "artifact.bin"

    with pytest.raises(AcquisitionError, match="exceeds pinned byte count"):
        install_https_artifact(
            _client(),
            "https://metadata.example/artifact.bin",
            destination,
            expected_bytes=3,
            expected_sha256="0" * 64,
        )

    assert not destination.exists()
    assert list(tmp_path.glob(".artifact-*.part")) == []


def test_https_artifact_install_supports_long_destination_names(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    payload = b"data"
    monkeypatch.setattr(
        acquisition,
        "_open_with_bounded_https_redirects",
        lambda *_args, **_kwargs: io.BytesIO(payload),
    )
    destination = tmp_path / ("x" * 250)

    assert install_https_artifact(
        _client(),
        "https://metadata.example/artifact.bin",
        destination,
        expected_bytes=len(payload),
        expected_sha256=hashlib.sha256(payload).hexdigest(),
    )

    assert destination.read_bytes() == payload
    assert list(tmp_path.glob(".artifact-*.part")) == []


def test_anonymous_ftp_listing_is_sorted_and_retains_locators(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    class FtpClient:
        def __init__(self, host: str, timeout: float) -> None:
            assert host == "ftp.example"
            assert timeout == 30

        def __enter__(self) -> FtpClient:
            return self

        def __exit__(self, *_args: object) -> None:
            return None

        def login(self) -> None:
            return None

        def cwd(self, directory: str) -> None:
            assert directory == "/archive/example/"

        def retrlines(self, command: str, callback: Callable[[str], object]) -> None:
            assert command == "LIST"
            callback("-rw-r--r-- 1 ftp ftp 20 Jan 01 00:00 b.raw")
            callback("-rw-r--r-- 1 ftp ftp 10 Jan 01 00:00 a.raw")

    monkeypatch.setattr(acquisition.ftplib, "FTP", FtpClient)

    entries = list_anonymous_ftp_files("ftp.example", "/archive/example/", timeout_seconds=30)

    assert [(entry.file_name, entry.bytes) for entry in entries] == [
        ("a.raw", 10),
        ("b.raw", 20),
    ]
    assert entries[0].locator == "ftp://ftp.example/archive/example/a.raw"


@pytest.mark.parametrize(
    ("rows", "message"),
    [
        (["drwxr-xr-x 1 ftp ftp 10 Jan 01 00:00 nested"], "unexpected FTP listing row"),
        (
            [
                "-rw-r--r-- 1 ftp ftp 10 Jan 01 00:00 repeated.raw",
                "-rw-r--r-- 1 ftp ftp 10 Jan 01 00:00 repeated.raw",
            ],
            "duplicate basenames",
        ),
    ],
)
def test_anonymous_ftp_listing_rejects_ambiguous_rows(
    monkeypatch: pytest.MonkeyPatch, rows: list[str], message: str
) -> None:
    class FtpClient:
        def __init__(self, _host: str, timeout: float) -> None:
            assert timeout == 120

        def __enter__(self) -> FtpClient:
            return self

        def __exit__(self, *_args: object) -> None:
            return None

        def login(self) -> None:
            return None

        def cwd(self, _directory: str) -> None:
            return None

        def retrlines(self, _command: str, callback: Callable[[str], object]) -> None:
            for row in rows:
                callback(row)

    monkeypatch.setattr(acquisition.ftplib, "FTP", FtpClient)

    with pytest.raises(AcquisitionError, match=message):
        list_anonymous_ftp_files("ftp.example", "/archive/example")


def test_directory_links_and_line_endings_are_normalized() -> None:
    payload = (
        b'<a href="?sort=name">sort</a><a href="/archive">parent</a>'
        b'<a href="a.raw">a</a><span>ignored</span><a>b</a>'
    )

    assert html_directory_basenames(payload) == {"a.raw"}
    assert normalize_line_endings(b"first\r\nsecond\r\n\r\n") == b"first\nsecond\n"


def test_file_integrity_checks_bytes_and_sha256(tmp_path: Path) -> None:
    content = b"public fixture"
    destination = tmp_path / "fixture.bin"
    destination.write_bytes(content)
    content_size = len(content)
    content_sha256 = hashlib.sha256(content).hexdigest()
    invalid_sha256 = "0" * 64

    verify_file_integrity(
        destination,
        expected_bytes=content_size,
        expected_sha256=content_sha256,
    )

    with pytest.raises(AcquisitionError, match="SHA-256 differs"):
        verify_file_integrity(
            destination,
            expected_bytes=content_size,
            expected_sha256=invalid_sha256,
        )

    with pytest.raises(AcquisitionError, match="size differs"):
        verify_file_integrity(
            destination,
            expected_bytes=content_size + 1,
            expected_sha256=content_sha256,
        )


def test_archive_extractors_reject_escaping_paths(tmp_path: Path) -> None:
    tar_path = tmp_path / "fixtures.tar"
    with tarfile.open(tar_path, "w") as archive:
        member = tarfile.TarInfo("fixture.bin")
        member.size = 4
        archive.addfile(member, io.BytesIO(b"data"))

    extract_tar_members(tar_path, tmp_path / "tar-output", ("fixture.bin",))
    assert (tmp_path / "tar-output" / "fixture.bin").read_bytes() == b"data"
    with pytest.raises(AcquisitionError, match="escapes"):
        extract_tar_members(tar_path, tmp_path / "tar-output", ("../escape.bin",))

    zip_path = tmp_path / "fixtures.zip"
    with zipfile.ZipFile(zip_path, "w") as archive:
        archive.writestr("../escape.bin", b"data")
    with pytest.raises(AcquisitionError, match="escapes"):
        extract_zip_archive(zip_path, tmp_path / "zip-output")


def test_archive_extractors_validate_every_member_before_writing(tmp_path: Path) -> None:
    tar_path = tmp_path / "fixtures.tar"
    with tarfile.open(tar_path, "w") as archive:
        member = tarfile.TarInfo("fixture.bin")
        member.size = 3
        archive.addfile(member, io.BytesIO(b"new"))
    tar_output = tmp_path / "tar-output"
    tar_output.mkdir()
    (tar_output / "fixture.bin").write_bytes(b"previous")

    with pytest.raises(AcquisitionError, match="escapes"):
        extract_tar_members(tar_path, tar_output, ("fixture.bin", "../escape.bin"))
    assert (tar_output / "fixture.bin").read_bytes() == b"previous"

    zip_path = tmp_path / "fixtures.zip"
    with zipfile.ZipFile(zip_path, "w") as archive:
        archive.writestr("fixture.bin", b"new")
        archive.writestr("../escape.bin", b"unsafe")
    zip_output = tmp_path / "zip-output"
    zip_output.mkdir()
    (zip_output / "fixture.bin").write_bytes(b"previous")

    with pytest.raises(AcquisitionError, match="escapes"):
        extract_zip_archive(zip_path, zip_output)
    assert (zip_output / "fixture.bin").read_bytes() == b"previous"


def test_archive_extractors_support_long_member_names(tmp_path: Path) -> None:
    member_name = "x" * 250
    tar_path = tmp_path / "fixtures.tar"
    with tarfile.open(tar_path, "w") as archive:
        member = tarfile.TarInfo(member_name)
        member.size = 4
        archive.addfile(member, io.BytesIO(b"data"))
    extract_tar_members(tar_path, tmp_path / "tar-output", (member_name,))
    assert (tmp_path / "tar-output" / member_name).read_bytes() == b"data"

    zip_path = tmp_path / "fixtures.zip"
    with zipfile.ZipFile(zip_path, "w") as archive:
        archive.writestr(member_name, b"data")
    extract_zip_archive(zip_path, tmp_path / "zip-output")
    assert (tmp_path / "zip-output" / member_name).read_bytes() == b"data"
