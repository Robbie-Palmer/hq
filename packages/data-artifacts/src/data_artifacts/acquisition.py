from __future__ import annotations

import ftplib
import json
import os
import tarfile
import tempfile
import zipfile
from collections.abc import Callable
from dataclasses import dataclass
from html.parser import HTMLParser
from http.client import HTTPMessage
from pathlib import Path
from typing import IO, Any, BinaryIO, cast, override
from urllib.parse import urlsplit
from urllib.request import HTTPRedirectHandler, Request, build_opener

from pydantic import BaseModel, ConfigDict, Field

from data_artifacts.files import (
    ReadableStream,
    md5_file,
    resolve_under,
    sha256_file,
    write_stream,
)


class AcquisitionError(RuntimeError):
    pass


class RemoteFile(BaseModel):
    model_config = ConfigDict(extra="forbid", frozen=True)

    file_name: str = Field(min_length=1)
    bytes: int = Field(ge=1)
    locator: str = Field(min_length=1)


def verify_file_integrity(
    path: Path,
    *,
    expected_bytes: int,
    expected_sha256: str,
) -> None:
    if path.stat().st_size != expected_bytes:
        raise AcquisitionError(f"file size differs for {path}")
    if sha256_file(path) != expected_sha256:
        raise AcquisitionError(f"file SHA-256 differs for {path}")


def extract_tar_members(archive: Path, destination: Path, members: tuple[str, ...]) -> None:
    if not members or len(members) != len(set(members)):
        raise AcquisitionError("tar members must be non-empty and unique")
    with tarfile.open(archive) as source:
        validated_members: list[tuple[str, Path, tarfile.TarInfo]] = []
        for member_name in members:
            try:
                target = resolve_under(destination, member_name)
            except ValueError as error:
                raise AcquisitionError(f"tar member escapes destination: {member_name}") from error
            try:
                member = source.getmember(member_name)
            except KeyError as error:
                raise AcquisitionError(f"tar member is missing: {member_name}") from error
            if not member.isfile():
                raise AcquisitionError(f"tar member is not a regular file: {member_name}")
            validated_members.append((member_name, target, member))

        for member_name, target, member in validated_members:
            extracted = source.extractfile(member)
            if extracted is None:
                raise AcquisitionError(f"tar member could not be read: {member_name}")
            with extracted:
                write_stream(target, extracted)


def extract_zip_archive(archive: Path, destination: Path) -> None:
    with zipfile.ZipFile(archive) as source:
        validated_members: list[tuple[zipfile.ZipInfo, Path]] = []
        for member in source.infolist():
            try:
                target = resolve_under(destination, member.filename)
            except ValueError as error:
                raise AcquisitionError(
                    f"zip member escapes destination: {member.filename}"
                ) from error
            validated_members.append((member, target))

        for member, target in validated_members:
            if member.is_dir():
                target.mkdir(parents=True, exist_ok=True)
                continue
            with source.open(member) as extracted:
                write_stream(target, extracted)


class _RejectRedirects(HTTPRedirectHandler):
    @override
    def redirect_request(self, *_args: object, **_kwargs: object) -> Request | None:
        raise AcquisitionError("metadata URL redirects are not allowed")


def _open_without_redirects(request: Request, timeout: float) -> Any:
    opener = build_opener(_RejectRedirects())
    return opener.open(request, timeout=timeout)


class _BoundedHttpsRedirects(HTTPRedirectHandler):
    max_redirections = 3

    def __init__(
        self,
        allowed_hosts: frozenset[str],
        allowed_host_suffixes: tuple[str, ...],
    ) -> None:
        super().__init__()
        self.allowed_hosts = allowed_hosts
        self.allowed_host_suffixes = allowed_host_suffixes

    @override
    def redirect_request(
        self,
        req: Request,
        fp: IO[bytes],
        code: int,
        msg: str,
        headers: HTTPMessage,
        newurl: str,
    ) -> Request | None:
        parsed = urlsplit(newurl)
        host = parsed.hostname
        host_allowed = host in self.allowed_hosts or (
            host is not None and any(host.endswith(suffix) for suffix in self.allowed_host_suffixes)
        )
        if (
            parsed.scheme != "https"
            or parsed.port not in {None, 443}
            or parsed.username is not None
            or parsed.password is not None
            or not host_allowed
        ):
            raise AcquisitionError(f"artifact redirect is not allowlisted: {newurl}")
        return super().redirect_request(
            req,
            fp,
            code,
            msg,
            headers,
            newurl,
        )


def _open_with_bounded_https_redirects(
    request: Request,
    timeout: float,
    *,
    allowed_redirect_hosts: frozenset[str],
    allowed_redirect_host_suffixes: tuple[str, ...],
) -> Any:
    opener = build_opener(
        _BoundedHttpsRedirects(allowed_redirect_hosts, allowed_redirect_host_suffixes)
    )
    return opener.open(request, timeout=timeout)


@dataclass(frozen=True, slots=True)
class HttpsMetadataClient:
    allowed_hosts: frozenset[str]
    user_agent: str
    timeout_seconds: float = 120
    accept: str = "application/json, application/xml, text/plain, text/html"

    def _request_bytes(self, url: str, *, payload: dict[str, Any] | None = None) -> bytes:
        request = self._request(url, payload=payload)
        with _open_without_redirects(request, self.timeout_seconds) as response:
            return cast(bytes, response.read())

    def _request(self, url: str, *, payload: dict[str, Any] | None = None) -> Request:
        parsed = urlsplit(url)
        if parsed.scheme != "https" or parsed.hostname not in self.allowed_hosts:
            raise AcquisitionError(f"metadata URL is not allowlisted: {url}")
        body = (
            json.dumps(payload, sort_keys=True, separators=(",", ":")).encode()
            if payload is not None
            else None
        )
        headers = {"Accept": self.accept, "User-Agent": self.user_agent}
        if body is not None:
            headers["Content-Type"] = "application/json"
        return Request(  # noqa: S310 - exact HTTPS hosts are allowlisted above.
            url,
            data=body,
            headers=headers,
            method="POST" if body is not None else "GET",
        )

    def get_bytes(self, url: str) -> bytes:
        return self._request_bytes(url)

    def get_json_object(self, url: str) -> dict[str, Any]:
        return self._json_object(url, self.get_bytes(url))

    def post_json_object(self, url: str, payload: dict[str, Any]) -> dict[str, Any]:
        return self._json_object(url, self._request_bytes(url, payload=payload))

    @staticmethod
    def _json_object(url: str, content: bytes) -> dict[str, Any]:
        value = json.loads(content)
        if not isinstance(value, dict):
            raise AcquisitionError(f"metadata endpoint did not return an object: {url}")
        return cast(dict[str, Any], value)


def install_https_artifact(
    client: HttpsMetadataClient,
    url: str,
    destination: Path,
    *,
    expected_bytes: int,
    expected_md5: str | None = None,
    expected_sha256: str | None = None,
    artifact_kind: str = "artifact",
    allowed_redirect_hosts: frozenset[str] = frozenset(),
    allowed_redirect_host_suffixes: tuple[str, ...] = (),
) -> bool:
    if expected_bytes < 1:
        raise AcquisitionError("artifact byte count must be positive")
    if expected_md5 is None and expected_sha256 is None:
        raise AcquisitionError("artifact installation requires at least one digest")

    def matches(path: Path) -> bool:
        return (
            path.stat().st_size == expected_bytes
            and (expected_md5 is None or md5_file(path) == expected_md5)
            and (expected_sha256 is None or sha256_file(path) == expected_sha256)
        )

    if destination.is_file() and not destination.is_symlink() and matches(destination):
        return False
    destination.parent.mkdir(parents=True, exist_ok=True)
    descriptor, temporary_name = tempfile.mkstemp(
        prefix=f".{destination.name}.", suffix=".part", dir=destination.parent
    )
    temporary = Path(temporary_name)
    try:
        with (
            _open_with_bounded_https_redirects(
                client._request(url),
                client.timeout_seconds,
                allowed_redirect_hosts=allowed_redirect_hosts,
                allowed_redirect_host_suffixes=allowed_redirect_host_suffixes,
            ) as response,
            os.fdopen(descriptor, "wb") as target,
        ):
            descriptor = -1
            _copy_bounded_artifact(
                response,
                target,
                expected_bytes=expected_bytes,
                artifact_kind=artifact_kind,
                destination_name=destination.name,
            )
            target.flush()
            os.fsync(target.fileno())
        _require_matching_artifact(
            temporary,
            matches=matches,
            artifact_kind=artifact_kind,
            destination_name=destination.name,
        )
        temporary.replace(destination)
    except BaseException:
        if descriptor >= 0:
            os.close(descriptor)
        temporary.unlink(missing_ok=True)
        raise
    return True


def _copy_bounded_artifact(
    response: ReadableStream,
    target: BinaryIO,
    *,
    expected_bytes: int,
    artifact_kind: str,
    destination_name: str,
) -> None:
    downloaded = 0
    while chunk := response.read(1024 * 1024):
        downloaded += len(chunk)
        if downloaded > expected_bytes:
            raise AcquisitionError(
                f"downloaded {artifact_kind} exceeds pinned byte count: {destination_name}"
            )
        target.write(chunk)


def _require_matching_artifact(
    path: Path,
    *,
    matches: Callable[[Path], bool],
    artifact_kind: str,
    destination_name: str,
) -> None:
    if not matches(path):
        raise AcquisitionError(f"downloaded {artifact_kind} differs: {destination_name}")


def list_anonymous_ftp_files(
    host: str,
    directory: str,
    *,
    timeout_seconds: float = 120,
) -> list[RemoteFile]:
    lines: list[str] = []
    # Use anonymous FTP only to retain publisher byte sizes when HTTPS has no equivalent listing.
    with ftplib.FTP(host, timeout=timeout_seconds) as client:  # noqa: S321  # NOSONAR
        client.login()
        client.cwd(directory)
        client.retrlines("LIST", lines.append)

    entries: list[RemoteFile] = []
    for line in lines:
        fields = line.split(maxsplit=8)
        if len(fields) != 9 or not fields[0].startswith("-"):
            raise AcquisitionError(f"unexpected FTP listing row: {line}")
        file_name = fields[8]
        entries.append(
            RemoteFile(
                file_name=file_name,
                bytes=int(fields[4]),
                # Preserve the publisher locator as metadata; this function never opens it.
                locator=f"ftp://{host}{directory.rstrip('/')}/{file_name}",  # NOSONAR
            )
        )
    if len({item.file_name for item in entries}) != len(entries):
        raise AcquisitionError("FTP listing contains duplicate basenames")
    return sorted(entries, key=lambda item: item.file_name)


class _DirectoryLinkParser(HTMLParser):
    def __init__(self) -> None:
        super().__init__()
        self.basenames: set[str] = set()

    @override
    def handle_starttag(self, tag: str, attrs: list[tuple[str, str | None]]) -> None:
        if tag != "a":
            return
        href = next((value for name, value in attrs if name == "href"), None)
        if href is not None and href != "" and not href.startswith(("?", "/")):
            self.basenames.add(href)


def html_directory_basenames(payload: bytes) -> set[str]:
    parser = _DirectoryLinkParser()
    parser.feed(payload.decode("utf-8"))
    return parser.basenames


def normalize_line_endings(payload: bytes) -> bytes:
    return payload.replace(b"\r\n", b"\n").rstrip(b"\n") + b"\n"
