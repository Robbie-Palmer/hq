from __future__ import annotations

from pathlib import Path
from urllib.parse import urlsplit

from data_artifacts.acquisition import (
    AcquisitionError,
    HttpsMetadataClient,
    install_https_artifact,
)
from data_artifacts.files import load_model, resolve_under, write_json

from bcss_source_data.models import NativeCorpus
from bcss_source_data.product import PROJECT_DIR, ProductError

FIGSHARE_MASK_PREFIX = "https://ndownloader.figshare.com/files/"
HISTOMICSTK_ANNOTATION_PREFIX = "https://demo.kitware.com/histomicstk/api/v1/annotation/item/"


CLIENT = HttpsMetadataClient(
    allowed_hosts=frozenset({"demo.kitware.com", "ndownloader.figshare.com"}),
    user_agent="bcss-source-data/0.1 (+data-product)",
    timeout_seconds=60,
    accept="application/json, image/png",
)


def _source_allowed(source_url: str, allowed_prefix: str = FIGSHARE_MASK_PREFIX) -> bool:
    source = urlsplit(source_url)
    allowed = urlsplit(allowed_prefix)
    return (
        source.scheme == allowed.scheme == "https"
        and source.hostname == allowed.hostname
        and source.port == allowed.port
        and source.path.startswith(allowed.path)
        and source.query == ""
        and source.fragment == ""
    )


def _install_artifact(
    *,
    source_url: str,
    destination: Path,
    size: int,
    md5: str,
    sha256: str,
    allowed_prefix: str,
    artifact_kind: str,
) -> bool:
    if not _source_allowed(source_url, allowed_prefix):
        raise ProductError(f"source URL is not allowlisted: {source_url}")
    try:
        return install_https_artifact(
            CLIENT,
            source_url,
            destination,
            expected_bytes=size,
            expected_md5=md5,
            expected_sha256=sha256,
            artifact_kind=artifact_kind,
        )
    except AcquisitionError as error:
        raise ProductError(str(error)) from error


def acquire_masks(root: Path = PROJECT_DIR, max_bytes: int = 40_000_000) -> int:
    corpus = load_model(root / "records/native-corpus.json", NativeCorpus)
    total_bytes = sum(record.mask.bytes for record in corpus.records)
    if total_bytes > max_bytes:
        raise ProductError(f"BCSS masks require {total_bytes} bytes, limit is {max_bytes}")
    output = root / "data/raw/masks"
    installed = 0
    for record in corpus.records:
        artifact = record.mask
        try:
            destination = resolve_under(output, artifact.name)
        except ValueError as error:
            raise ProductError(str(error)) from error
        md5 = artifact.digests.md5
        sha256 = artifact.digests.sha256
        if md5 is None or sha256 is None:
            raise ProductError(f"mask lacks both required digests: {artifact.name}")
        source_url = str(artifact.url)
        if source_url != f"{FIGSHARE_MASK_PREFIX}{artifact.file_id}":
            raise ProductError(f"mask source does not match its Figshare identity: {artifact.name}")
        if _install_artifact(
            source_url=source_url,
            destination=destination,
            size=artifact.bytes,
            md5=md5,
            sha256=sha256,
            allowed_prefix=FIGSHARE_MASK_PREFIX,
            artifact_kind="mask",
        ):
            installed += 1
    evidence = {
        "dataset_id": corpus.dataset_id,
        "mask_count": len(corpus.records),
        "mask_bytes": total_bytes,
    }
    write_json(output / "acquisition.json", evidence)
    return installed


def acquire_annotations(root: Path = PROJECT_DIR, max_bytes: int = 4_000_000_000) -> int:
    corpus = load_model(root / "records/native-corpus.json", NativeCorpus)
    total_bytes = sum(record.annotations.bytes for record in corpus.records)
    if total_bytes > max_bytes:
        raise ProductError(f"BCSS annotations require {total_bytes} bytes, limit is {max_bytes}")
    output = root / "data/raw/annotations"
    installed = 0
    for record in corpus.records:
        artifact = record.annotations
        md5 = artifact.digests.md5
        sha256 = artifact.digests.sha256
        if md5 is None or sha256 is None:
            raise ProductError(f"annotation lacks both required digests: {artifact.name}")
        source_url = str(artifact.url)
        if source_url != f"{HISTOMICSTK_ANNOTATION_PREFIX}{record.wsi.dsa_item_id}":
            raise ProductError(
                f"annotation source does not match its DSA identity: {artifact.name}"
            )
        try:
            destination = resolve_under(output, artifact.name)
        except ValueError as error:
            raise ProductError(str(error)) from error
        if _install_artifact(
            source_url=source_url,
            destination=destination,
            size=artifact.bytes,
            md5=md5,
            sha256=sha256,
            allowed_prefix=HISTOMICSTK_ANNOTATION_PREFIX,
            artifact_kind="annotation",
        ):
            installed += 1
    evidence = {
        "annotation_artifact_count": len(corpus.records),
        "annotation_bytes": total_bytes,
        "dataset_id": corpus.dataset_id,
    }
    write_json(output / "acquisition.json", evidence)
    return installed
