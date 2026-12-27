from __future__ import annotations

import ftplib
import json
import shutil
import tarfile
import urllib.request
import zipfile
from dataclasses import dataclass
from html.parser import HTMLParser
from pathlib import Path
from typing import Any, cast, override
from urllib.parse import urlsplit
from urllib.request import HTTPRedirectHandler, Request, build_opener

from pydantic import BaseModel, ConfigDict, Field

from .files import resolve_under, sha256_file, write_bytes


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


def download_verified_https_file(
    url: str,
    destination: Path,
    *,
    expected_bytes: int,
    expected_sha256: str,
    timeout_seconds: float = 120,
) -> None:
    if urlsplit(url).scheme != "https":
        raise AcquisitionError(f"download URL must use HTTPS: {url}")
    destination.parent.mkdir(parents=True, exist_ok=True)
    temporary = destination.with_suffix(destination.suffix + ".partial")
    temporary.unlink(missing_ok=True)
    try:
        with (
            urllib.request.urlopen(  # noqa: S310 - HTTPS is required and content is verified.
                url, timeout=timeout_seconds
            ) as response,
            temporary.open("wb") as output,
        ):
            shutil.copyfileobj(response, output, length=1024 * 1024)
        verify_file_integrity(
            temporary,
            expected_bytes=expected_bytes,
            expected_sha256=expected_sha256,
        )
        temporary.replace(destination)
    except BaseException:
        temporary.unlink(missing_ok=True)
        raise


def extract_tar_members(archive: Path, destination: Path, members: tuple[str, ...]) -> None:
    if not members or len(members) != len(set(members)):
        raise AcquisitionError("tar members must be non-empty and unique")
    destination.mkdir(parents=True, exist_ok=True)
    with tarfile.open(archive) as source:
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
            extracted = source.extractfile(member)
            if extracted is None:
                raise AcquisitionError(f"tar member could not be read: {member_name}")
            with extracted:
                write_bytes(target, extracted.read())


def extract_zip_archive(archive: Path, destination: Path) -> None:
    destination.mkdir(parents=True, exist_ok=True)
    with zipfile.ZipFile(archive) as source:
        for member in source.infolist():
            try:
                target = resolve_under(destination, member.filename)
            except ValueError as error:
                raise AcquisitionError(
                    f"zip member escapes destination: {member.filename}"
                ) from error
            if member.is_dir():
                target.mkdir(parents=True, exist_ok=True)
                continue
            with source.open(member) as extracted:
                write_bytes(target, extracted.read())


class _RejectRedirects(HTTPRedirectHandler):
    @override
    def redirect_request(self, *_args: object, **_kwargs: object) -> Request | None:
        raise AcquisitionError("metadata URL redirects are not allowed")


def _open_without_redirects(request: Request, timeout: float) -> Any:
    opener = build_opener(_RejectRedirects())
    return opener.open(request, timeout=timeout)


@dataclass(frozen=True, slots=True)
class HttpsMetadataClient:
    allowed_hosts: frozenset[str]
    user_agent: str
    timeout_seconds: float = 120
    accept: str = "application/json, application/xml, text/plain, text/html"

    def _request_bytes(self, url: str, *, payload: dict[str, Any] | None = None) -> bytes:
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
        request = Request(  # noqa: S310 - exact HTTPS hosts are allowlisted above.
            url,
            data=body,
            headers=headers,
            method="POST" if body is not None else "GET",
        )
        with _open_without_redirects(request, self.timeout_seconds) as response:
            return cast(bytes, response.read())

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
