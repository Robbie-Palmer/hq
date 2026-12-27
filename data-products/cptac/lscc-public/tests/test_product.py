import json
from pathlib import Path

import pytest
from data_artifacts.files import sha256_file, write_json, write_jsonl
from pydantic import ValidationError

from cptac_lscc_source.acquisition import CLIENT, AcquisitionError, verify_live_releases
from cptac_lscc_source.models import SnapshotManifest, SourceContract
from cptac_lscc_source.product import ProductError, publish_product

PROJECT_DIR = Path(__file__).resolve().parents[1]
COMPLETE_CASE = "CPTAC-000"
COMPLETE_SPECIMEN = f"{COMPLETE_CASE}-01"


def _native(repository: str, native_id: str, native: dict[str, object]) -> dict[str, object]:
    return {"repository": repository, "native_id": native_id, "native": native}


def _write_synthetic_snapshots(root: Path) -> None:
    snapshots = root / "snapshots"
    slides = [
        _native(
            "TCIA",
            f"slide-{index:04d}",
            {
                "Case_ID": f"CPTAC-{index % 212:03d}",
                "Disease_Type": "LSCC",
                "Pathology": f"node-{index:04d}",
                "Slide_ID": f"slide-{index:04d}",
                "Specimen_ID": f"CPTAC-{index % 212:03d}-01",
            },
        )
        for index in range(1081)
    ]
    studies = [
        _native(
            "PDC",
            "study-uuid",
            {
                "analytical_fraction": "Proteome",
                "experiment_type": "Label Free",
                "pdc_study_id": "PDC000232",
                "study_id": "study-uuid",
            },
        )
    ]
    biospecimens = [
        _native(
            "PDC",
            "PDC000232:aliquot-1",
            {
                "aliquot_id": "aliquot-1",
                "case_id": "case-uuid",
                "case_submitter_id": COMPLETE_CASE,
                "externalReferences": [
                    {
                        "reference_entity_location": "https://example.test/evidence",
                        "reference_resource_shortname": "TCIA",
                    }
                ],
                "pdc_study_id": "PDC000232",
                "sample_submitter_id": COMPLETE_SPECIMEN,
                "study_id": "study-uuid",
            },
        )
    ]
    clinical = [
        _native(
            "PDC",
            "PDC000232:case-uuid",
            {
                "case_id": "case-uuid",
                "case_submitter_id": COMPLETE_CASE,
                "pdc_study_id": "PDC000232",
                "study_id": "study-uuid",
            },
        )
    ]
    pdc_files = [
        _native(
            "PDC",
            "pdc-file-1",
            {
                "file_format": "TSV",
                "file_id": "pdc-file-1",
                "file_location": "open/pdc-file-1.tsv",
                "file_name": "pdc-file-1.tsv",
                "file_size": "100",
                "md5sum": "a" * 32,
                "pdc_study_id": "PDC000232",
                "study_id": "study-uuid",
            },
        )
    ]
    gdc_cases = [
        _native(
            "GDC",
            "gdc-case-1",
            {
                "case_id": "gdc-case-1",
                "samples": [{"submitter_id": COMPLETE_SPECIMEN}],
                "submitter_id": COMPLETE_CASE,
            },
        )
    ]
    gdc_files = [
        _native(
            "GDC",
            f"gdc-file-{index}",
            {
                "access": access,
                "cases": [
                    {
                        "samples": [{"submitter_id": COMPLETE_SPECIMEN}],
                        "submitter_id": COMPLETE_CASE,
                    }
                ],
                "data_format": "BAM",
                "data_type": "Aligned Reads",
                "experimental_strategy": strategy,
                "file_id": f"gdc-file-{index}",
                "file_name": f"gdc-file-{index}.bam",
                "file_size": 200,
                "md5sum": str(index) * 32,
            },
        )
        for index, (access, strategy) in enumerate(
            (("open", "RNA-Seq"), ("controlled", "WGS")), start=1
        )
    ]
    values = {
        "tcia-collection.json": {"collection": {"version_number": 15}},
        "gdc-status.json": {"data_release": "Data Release 46.0"},
        "tcia-slides.jsonl": slides,
        "pdc-studies.jsonl": studies,
        "pdc-biospecimens.jsonl": biospecimens,
        "pdc-clinical.jsonl": clinical,
        "pdc-files.jsonl": pdc_files,
        "gdc-cases.jsonl": gdc_cases,
        "gdc-files.jsonl": gdc_files,
    }
    manifest_files: list[dict[str, object]] = []
    for name, value in values.items():
        path = snapshots / name
        if name.endswith(".jsonl"):
            assert isinstance(value, list)
            write_jsonl(path, value)
            records = len(value)
        else:
            write_json(path, value)
            records = 1
        manifest_files.append(
            {
                "path": f"snapshots/{name}",
                "records": records,
                "sha256": sha256_file(path),
            }
        )
    write_json(
        snapshots / "snapshot-manifest.json",
        {
            "excluded_pdc_clinical_rows": {"PDC000233": 377, "PDC000237": 145},
            "files": manifest_files,
            "gdc_data_release": "Data Release 46.0",
            "gdc_data_release_version": "46.0",
            "pdc_versions": [],
            "product_id": "cptac-lscc-public-v1",
            "retrieved_at": "2026-11-11T08:36:11+00:00",
            "schema_version": "1.0.0",
            "tcia_collection_modified_gmt": "2026-11-03T14:36:04",
            "tcia_collection_version": "15",
        },
    )


@pytest.fixture(scope="module")
def published_root(tmp_path_factory: pytest.TempPathFactory) -> Path:
    root = tmp_path_factory.mktemp("published")
    (root / "contracts").symlink_to(PROJECT_DIR / "contracts", target_is_directory=True)
    _write_synthetic_snapshots(root)
    publish_product(root)
    return root


def _jsonl(path: Path) -> list[dict[str, object]]:
    return [json.loads(line) for line in path.read_text(encoding="utf-8").splitlines()]


def test_publish_preserves_repository_native_linkage(published_root: Path) -> None:
    metrics = json.loads((published_root / "outputs/metrics.json").read_text(encoding="utf-8"))
    participants = _jsonl(published_root / "outputs/native-index.jsonl")

    assert metrics["participant_count"] == 212
    assert metrics["tcia_slide_count"] == 1081
    assert metrics["pdc_study_count"] == 1
    assert metrics["pdc_clinical_record_count"] == 1
    assert metrics["excluded_pdc_clinical_rows"] == {
        "PDC000233": 377,
        "PDC000237": 145,
    }
    assert metrics["pdc_artifact_count"] == 1
    assert metrics["gdc_case_count"] == 1
    assert metrics["gdc_file_count"] == 2
    assert metrics["gdc_files_by_access"] == {"controlled": 1, "open": 1}
    assert metrics["gdc_files_by_experimental_strategy"] == {"RNA-Seq": 1, "WGS": 1}
    assert len(participants) == 212
    assert {item["publisher_participant_id"] for item in participants} == {
        f"CPTAC-{index:03d}" for index in range(212)
    }


def test_artifact_index_is_metadata_only_and_keeps_access_and_checksums(
    published_root: Path,
) -> None:
    artifacts = _jsonl(published_root / "outputs/artifact-index.jsonl")
    tcia = [item for item in artifacts if item["repository"] == "TCIA"]
    pdc = [item for item in artifacts if item["repository"] == "PDC"]
    gdc = [item for item in artifacts if item["repository"] == "GDC"]

    assert len(tcia) == 1081
    assert len(pdc) == 1
    assert len(gdc) == 2
    assert {item["availability"] for item in artifacts} == {"metadata_only"}
    assert {item["assay"] for item in tcia} == {"H&E whole slide image"}
    assert all(item["checksum"] is None for item in tcia)
    assert all(item["missing_checksum_reason"] for item in tcia)
    assert pdc[0]["checksum_algorithm"] == "md5"
    assert {item["access_tier"] for item in gdc} == {"open", "controlled"}
    assert all(item["checksum_algorithm"] == "md5" for item in gdc)


def test_missingness_and_exact_specimen_links_are_explicit(published_root: Path) -> None:
    missingness = json.loads(
        (published_root / "outputs/missingness.json").read_text(encoding="utf-8")
    )
    participants = _jsonl(published_root / "outputs/native-index.jsonl")
    complete = next(
        item for item in participants if item["publisher_participant_id"] == COMPLETE_CASE
    )

    assert missingness["missing_participant_counts"] == {
        "gdc_case": 211,
        "gdc_genomic_file": 211,
        "pdc_proteomic_study": 211,
        "tcia_slide": 0,
    }
    assert complete["missingness"] == {
        "gdc_case": False,
        "gdc_genomic_file": False,
        "pdc_proteomic_study": False,
        "tcia_slide": False,
    }
    assert complete["pdc_clinical_refs"] == ["pdc:clinical:PDC000232:case-uuid"]
    assert complete["specimen_links"] == [
        {
            "gdc_sample_refs": [f"gdc:sample:{COMPLETE_SPECIMEN}"],
            "match_method": "exact_submitter_id",
            "pdc_sample_refs": [f"pdc:sample:{COMPLETE_SPECIMEN}"],
            "tcia_specimen_id": COMPLETE_SPECIMEN,
        }
    ]


def test_source_product_has_no_downstream_pathologize_semantics(published_root: Path) -> None:
    serialized = (published_root / "outputs/native-index.jsonl").read_text(encoding="utf-8")
    forbidden = (
        '"biomarker_status"',
        '"partition"',
        '"pathologize"',
        '"source_role"',
        '"split"',
        '"target_label"',
    )
    assert not any(value in serialized.lower() for value in forbidden)


def test_publish_rejects_changed_snapshot(tmp_path: Path, published_root: Path) -> None:
    (tmp_path / "contracts").symlink_to(PROJECT_DIR / "contracts", target_is_directory=True)
    snapshots = tmp_path / "snapshots"
    snapshots.mkdir()
    for source in (published_root / "snapshots").iterdir():
        if source.name == "gdc-status.json":
            (snapshots / source.name).write_text(
                source.read_text(encoding="utf-8") + "\n", encoding="utf-8"
            )
        else:
            (snapshots / source.name).symlink_to(source)

    with pytest.raises(ProductError, match="checksum differs"):
        publish_product(tmp_path)


def test_publish_rejects_gdc_release_mismatch(tmp_path: Path, published_root: Path) -> None:
    contracts = tmp_path / "contracts"
    contracts.mkdir()
    contract = json.loads((PROJECT_DIR / "contracts/sources.json").read_text(encoding="utf-8"))
    contract["gdc_data_release_version"] = "47.0"
    write_json(contracts / "sources.json", contract)
    (tmp_path / "snapshots").symlink_to(published_root / "snapshots", target_is_directory=True)

    with pytest.raises(ProductError, match="GDC release differs"):
        publish_product(tmp_path)


def test_contract_forbids_artifact_bytes() -> None:
    payload = json.loads((PROJECT_DIR / "contracts/sources.json").read_text(encoding="utf-8"))
    payload["artifact_policy"]["commit_artifact_bytes"] = True

    with pytest.raises(ValidationError):
        SourceContract.model_validate(payload)


def test_metadata_client_rejects_non_official_host() -> None:
    with pytest.raises(AcquisitionError, match="not allowlisted"):
        CLIENT.get_bytes("https://example.test/cptac")


def test_live_verification_detects_release_drift(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(
        "cptac_lscc_source.acquisition._json_request",
        lambda url: (
            {"version_number": "16"}
            if "cancerimagingarchive" in url
            else {"data_release_version": {"major": 46, "minor": 0}}
        ),
    )
    monkeypatch.setattr(
        "cptac_lscc_source.acquisition._pdc_catalog",
        lambda _study_ids: (
            SnapshotManifest.model_validate_json(
                (PROJECT_DIR / "snapshots/snapshot-manifest.json").read_text(encoding="utf-8")
            ).pdc_versions,
            {},
        ),
    )

    with pytest.raises(AcquisitionError, match="TCIA collection version"):
        verify_live_releases(PROJECT_DIR)
