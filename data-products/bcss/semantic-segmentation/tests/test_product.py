import hashlib
import io
from pathlib import Path
from typing import Any

import pytest
from data_artifacts import acquisition as artifact_acquisition
from data_artifacts.files import read_json, write_json
from pydantic import ValidationError

from bcss_source_data.acquisition import (
    HISTOMICSTK_ANNOTATION_PREFIX,
    _source_allowed,
    acquire_annotations,
    acquire_masks,
)
from bcss_source_data.models import NativeCorpus
from bcss_source_data.product import ProductError, publish_product

PROJECT_DIR = Path(__file__).resolve().parents[1]
MASK_BYTES = 28_404_662
ANNOTATION_BYTES = 3_287_512_044


def _synthetic_corpus(record_count: int = 151) -> dict[str, Any]:
    records: list[dict[str, Any]] = []
    unresolved_name = "synthetic-unresolved.svs"
    for index in range(record_count):
        number = index + 1
        patient_id = f"TCGA-ZZ-{number:04X}"
        slide_barcode = f"{patient_id}-DX1"
        item_id = f"{number:024x}"
        publisher_file_name = (
            unresolved_name if index == record_count - 1 else f"{slide_barcode}.svs"
        )
        resolved = index != record_count - 1
        gdc_id = f"00000000-0000-0000-0000-{number:012x}"
        records.append(
            {
                "record_id": f"bcss:{slide_barcode}",
                "roi_id": slide_barcode,
                "patient_id": patient_id,
                "slide_barcode": slide_barcode,
                "publisher_roles": [],
                "wsi": {
                    "publisher_file_name": publisher_file_name,
                    "dsa_item_id": item_id,
                    "scan_magnification": 20.0 if index < 14 else 40.0,
                    "gdc_resolution": "resolved" if resolved else "not_found_at_snapshot",
                    "gdc": (
                        {
                            "file_id": gdc_id,
                            "file_name": publisher_file_name,
                            "download_url": f"https://api.gdc.cancer.gov/data/{gdc_id}",
                            "bytes": 1,
                            "md5": "0" * 32,
                            "access": "open",
                            "case_id": f"10000000-0000-0000-0000-{number:012x}",
                            "project_id": "TCGA-BRCA",
                        }
                        if resolved
                        else None
                    ),
                },
                "roi": {
                    "xmin": index,
                    "ymin": index,
                    "xmax": index + 1,
                    "ymax": index + 1,
                    "coordinate_space": "wsi_base_pixels",
                },
                "image_extraction": {
                    "microns_per_pixel": 0.25,
                    "source": "publisher_wsi_region_recipe",
                },
                "mask": {
                    "file_id": number,
                    "name": f"fixture-{number}.png",
                    "url": f"https://ndownloader.figshare.com/files/{number}",
                    "bytes": MASK_BYTES - record_count + 1 if index == 0 else 1,
                    "digests": {"md5": "0" * 32, "sha256": "0" * 64},
                    "media_type": "image/png",
                },
                "annotations": {
                    "name": f"{item_id}.json",
                    "url": f"{HISTOMICSTK_ANNOTATION_PREFIX}{item_id}",
                    "bytes": ANNOTATION_BYTES - record_count + 1 if index == 0 else 1,
                    "digests": {"md5": "0" * 32, "sha256": "0" * 64},
                    "media_type": "application/json",
                    "coordinate_space": "wsi_base_pixels",
                },
            }
        )
    return {
        "schema_version": "1.0.0",
        "dataset_id": "bcss-figshare-7193138-v2",
        "provenance": {
            "repository_revision": "3c49d554497dd896cd02ffe382503ef4ce28b1c1",
            "figshare_doi": "10.6084/m9.figshare.7193138.v2",
            "gdc_api_url": "https://api.gdc.cancer.gov/",
            "gdc_snapshot_date": "2026-11-11",
            "dsa_api_url": "https://demo.kitware.com/histomicstk/api/v1/",
            "dsa_snapshot_date": "2026-11-11",
            "unresolved_gdc_wsi_names": [unresolved_name],
        },
        "records": records,
    }


def _copy_contracts(root: Path) -> None:
    contracts = root / "contracts"
    contracts.mkdir()
    for name in ("ontology.json", "source.json"):
        (contracts / name).write_text(
            (PROJECT_DIR / "contracts" / name).read_text(encoding="utf-8"), encoding="utf-8"
        )


def _write_records(root: Path, corpus: dict[str, Any] | None = None) -> dict[str, Any]:
    payload = _synthetic_corpus() if corpus is None else corpus
    write_json(root / "records/native-corpus.json", payload)
    return payload


def _write_single_mask_corpus(root: Path, payload: bytes) -> Path:
    corpus = _synthetic_corpus(1)
    corpus["records"][0]["mask"].update(
        {
            "file_id": 1,
            "name": "fixture.png",
            "url": "https://ndownloader.figshare.com/files/1",
            "bytes": len(payload),
            "digests": {
                "md5": hashlib.md5(payload, usedforsecurity=False).hexdigest(),
                "sha256": hashlib.sha256(payload).hexdigest(),
            },
        }
    )
    _write_records(root, corpus)
    return root / "data/raw/masks/fixture.png"


def _write_single_annotation_corpus(root: Path, payload: bytes) -> Path:
    corpus = _synthetic_corpus(1)
    record = corpus["records"][0]
    item_id = record["wsi"]["dsa_item_id"]
    record["annotations"].update(
        {
            "name": f"{item_id}.json",
            "url": f"{HISTOMICSTK_ANNOTATION_PREFIX}{item_id}",
            "bytes": len(payload),
            "digests": {
                "md5": hashlib.md5(payload, usedforsecurity=False).hexdigest(),
                "sha256": hashlib.sha256(payload).hexdigest(),
            },
        }
    )
    _write_records(root, corpus)
    return root / f"data/raw/annotations/{item_id}.json"


def _response(payload: bytes) -> io.BytesIO:
    return io.BytesIO(payload)


def test_publish_preserves_native_records_ontology_and_lineage(tmp_path: Path) -> None:
    _copy_contracts(tmp_path)
    _write_records(tmp_path)

    metrics = publish_product(tmp_path)

    assert metrics == {
        "annotation_artifact_count": 151,
        "annotation_bytes": ANNOTATION_BYTES,
        "dataset_id": "bcss-figshare-7193138-v2",
        "gdc_resolved_wsi_count": 150,
        "gdc_unresolved_wsi_count": 1,
        "mask_bytes": MASK_BYTES,
        "mask_count": 151,
        "native_code_count": 22,
        "native_ignore_codes": [0, 7],
        "patient_count": 151,
        "published_microns_per_pixel": 0.25,
        "record_count": 151,
        "record_level_publisher_role_count": 0,
        "scan_magnification_counts": {"20.0": 14, "40.0": 137},
        "slide_count": 151,
    }
    published = read_json(tmp_path / "outputs/native-corpus.json")
    first = published["records"][0]
    assert first["patient_id"] == "TCGA-ZZ-0001"
    assert first["roi"]["coordinate_space"] == "wsi_base_pixels"
    assert first["image_extraction"]["microns_per_pixel"] == 0.25
    assert first["publisher_roles"] == []
    assert published["provenance"]["dsa_snapshot_date"] == "2026-11-11"
    source = read_json(PROJECT_DIR / "contracts/source.json")
    assert source["source_image_semantics"]["stain"] == "hematoxylin_and_eosin"
    ontology = read_json(tmp_path / "outputs/native-ontology.json")
    assert [item["code"] for item in ontology["codes"]] == list(range(22))


def test_publish_rejects_changed_native_ontology(tmp_path: Path) -> None:
    _copy_contracts(tmp_path)
    _write_records(tmp_path)
    ontology_path = tmp_path / "contracts/ontology.json"
    ontology = read_json(ontology_path)
    ontology["codes"][7]["source_use"] = "class"
    write_json(ontology_path, ontology)

    with pytest.raises(ProductError, match="native ignore codes"):
        publish_product(tmp_path)


def test_publish_rejects_invented_record_role(tmp_path: Path) -> None:
    _copy_contracts(tmp_path)
    corpus = _write_records(tmp_path)
    corpus["records"][0]["publisher_roles"] = ["core_train"]
    write_json(tmp_path / "records/native-corpus.json", corpus)

    with pytest.raises(ProductError, match="role assignments were not released"):
        publish_product(tmp_path)


def test_publish_rejects_duplicate_patient_identity(tmp_path: Path) -> None:
    _copy_contracts(tmp_path)
    corpus = _write_records(tmp_path)
    corpus["records"][1]["patient_id"] = corpus["records"][0]["patient_id"]
    write_json(tmp_path / "records/native-corpus.json", corpus)

    with pytest.raises(ProductError, match="patient identities must be unique"):
        publish_product(tmp_path)


def test_publish_rejects_duplicate_mask_destination(tmp_path: Path) -> None:
    _copy_contracts(tmp_path)
    corpus = _write_records(tmp_path)
    corpus["records"][1]["mask"]["name"] = corpus["records"][0]["mask"]["name"]
    write_json(tmp_path / "records/native-corpus.json", corpus)

    with pytest.raises(ProductError, match="mask filename identities must be unique"):
        publish_product(tmp_path)


def test_publish_rejects_untracked_gdc_gap(tmp_path: Path) -> None:
    _copy_contracts(tmp_path)
    corpus = _write_records(tmp_path)
    corpus["provenance"]["unresolved_gdc_wsi_names"] = []
    write_json(tmp_path / "records/native-corpus.json", corpus)

    with pytest.raises(ProductError, match="unresolved GDC identities"):
        publish_product(tmp_path)


def test_mask_artifact_name_must_be_a_basename() -> None:
    corpus = _synthetic_corpus(1)
    corpus["records"][0]["mask"]["name"] = "../escaped.png"

    with pytest.raises(ValidationError, match="single basename"):
        NativeCorpus.model_validate(corpus)


@pytest.mark.parametrize(
    ("artifact_name", "digest_name"),
    [("mask", "md5"), ("annotations", "sha256")],
)
def test_publish_requires_both_artifact_digests(
    tmp_path: Path, artifact_name: str, digest_name: str
) -> None:
    _copy_contracts(tmp_path)
    corpus = _synthetic_corpus()
    corpus["records"][0][artifact_name]["digests"].pop(digest_name)
    _write_records(tmp_path, corpus)

    with pytest.raises(ValidationError, match=digest_name):
        publish_product(tmp_path)


def test_source_allowlist_requires_exact_publisher_https_path() -> None:
    assert _source_allowed("https://ndownloader.figshare.com/files/13243676")
    assert not _source_allowed("http://ndownloader.figshare.com/files/13243676")
    assert not _source_allowed("https://ndownloader.figshare.com/other/13243676")
    assert not _source_allowed("https://attacker.example/files/13243676")
    assert _source_allowed(
        f"{HISTOMICSTK_ANNOTATION_PREFIX}000000000000000000000001",
        HISTOMICSTK_ANNOTATION_PREFIX,
    )


def test_acquisition_refuses_smaller_byte_budget(tmp_path: Path) -> None:
    _write_records(tmp_path)
    with pytest.raises(ProductError, match="limit"):
        acquire_masks(tmp_path, max_bytes=1)
    with pytest.raises(ProductError, match="limit"):
        acquire_annotations(tmp_path, max_bytes=1)


def test_acquisition_downloads_verifies_and_reuses_mask(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    payload = b"indexed PNG fixture"
    destination = _write_single_mask_corpus(tmp_path, payload)
    monkeypatch.setattr(
        artifact_acquisition,
        "_open_with_bounded_https_redirects",
        lambda *_args, **_kwargs: _response(payload),
    )

    assert acquire_masks(tmp_path, max_bytes=len(payload)) == 1
    assert destination.read_bytes() == payload

    monkeypatch.setattr(
        artifact_acquisition,
        "_open_with_bounded_https_redirects",
        lambda *_args, **_kwargs: pytest.fail("verified mask should be reused"),
    )
    assert acquire_masks(tmp_path, max_bytes=len(payload)) == 0


@pytest.mark.parametrize(
    ("downloaded", "message"),
    [(b"corrupt!", "downloaded mask differs"), (b"too many bytes", "exceeds pinned byte count")],
)
def test_acquisition_removes_only_its_corrupt_partial(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
    downloaded: bytes,
    message: str,
) -> None:
    expected = b"expected"
    destination = _write_single_mask_corpus(tmp_path, expected)
    legacy_partial = destination.with_name(f".{destination.name}.part")
    legacy_partial.parent.mkdir(parents=True, exist_ok=True)
    legacy_partial.write_bytes(b"concurrent transfer")
    monkeypatch.setattr(
        artifact_acquisition,
        "_open_with_bounded_https_redirects",
        lambda *_args, **_kwargs: _response(downloaded),
    )

    with pytest.raises(ProductError, match=message):
        acquire_masks(tmp_path, max_bytes=len(expected))

    assert not destination.exists()
    assert legacy_partial.read_bytes() == b"concurrent transfer"
    assert list(destination.parent.glob(f".{destination.name}.*.part")) == []


def test_acquisition_rejects_non_allowlisted_record(tmp_path: Path) -> None:
    payload = b"fixture"
    _write_single_mask_corpus(tmp_path, payload)
    path = tmp_path / "records/native-corpus.json"
    corpus = read_json(path)
    corpus["records"][0]["mask"]["url"] = "https://attacker.example/files/1"
    write_json(path, corpus)

    with pytest.raises(ProductError, match="does not match its Figshare identity"):
        acquire_masks(tmp_path, max_bytes=len(payload))


def test_acquisition_downloads_verifies_and_reuses_annotation(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    payload = b'[{"annotation":{"name":"native fixture"}}]'
    destination = _write_single_annotation_corpus(tmp_path, payload)
    monkeypatch.setattr(
        artifact_acquisition,
        "_open_with_bounded_https_redirects",
        lambda *_args, **_kwargs: _response(payload),
    )

    assert acquire_annotations(tmp_path, max_bytes=len(payload)) == 1
    assert destination.read_bytes() == payload

    monkeypatch.setattr(
        artifact_acquisition,
        "_open_with_bounded_https_redirects",
        lambda *_args, **_kwargs: pytest.fail("verified annotation should be reused"),
    )
    assert acquire_annotations(tmp_path, max_bytes=len(payload)) == 0


def test_acquisition_rejects_non_allowlisted_annotation(tmp_path: Path) -> None:
    payload = b"[]"
    _write_single_annotation_corpus(tmp_path, payload)
    path = tmp_path / "records/native-corpus.json"
    corpus = read_json(path)
    corpus["records"][0]["annotations"]["url"] = "https://attacker.example/annotations/1"
    write_json(path, corpus)

    with pytest.raises(ProductError, match="does not match its DSA identity"):
        acquire_annotations(tmp_path, max_bytes=len(payload))
