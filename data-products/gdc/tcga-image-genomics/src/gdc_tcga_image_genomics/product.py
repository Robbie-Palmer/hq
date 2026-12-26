from __future__ import annotations

import json
import shutil
import tempfile
from collections import Counter, defaultdict
from dataclasses import dataclass
from pathlib import Path
from typing import Any, cast

from data_artifacts import files as artifact_files

from gdc_tcga_image_genomics.models import (
    ApiPage,
    ArtifactReference,
    AssociatedEntity,
    BiospecimenChain,
    GdcFile,
    GenerationManifest,
    NativeRecord,
    PartitionAssignment,
    QueryContract,
    QuerySpec,
    ReleaseContract,
)

PROJECT_DIR = Path(__file__).resolve().parents[2]
_SLIDE_IMAGE_DATA_TYPE = "Slide Image"
_PRODUCT_FILENAMES = (
    "annotations.jsonl",
    "artifacts.jsonl",
    "case-links.jsonl",
    "leakage-groups.jsonl",
    "lineage.json",
    "metrics.json",
    "missingness.json",
    "native-records.jsonl",
    "source-semantics.json",
)


class ProductError(RuntimeError):
    pass


@dataclass(frozen=True)
class PublishedGeneration:
    generation_id: str
    files: dict[str, bytes]


def _read_object(path: Path) -> dict[str, Any]:
    payload = json.loads(path.read_text(encoding="utf-8"))
    if not isinstance(payload, dict):
        raise ProductError(f"{path} must contain a JSON object")
    return cast(dict[str, Any], payload)


def _output_path(output_root: Path, filename: str) -> Path:
    if Path(filename).name != filename:
        raise ProductError(f"output filename must not contain directories: {filename}")
    try:
        return artifact_files.resolve_under(output_root, filename)
    except ValueError as error:
        raise ProductError(f"output path escapes its root: {filename}") from error


def _write_json(output_root: Path, filename: str, value: object) -> None:
    artifact_files.write_json(_output_path(output_root, filename), value)


def _write_jsonl(output_root: Path, filename: str, values: list[dict[str, Any]]) -> None:
    artifact_files.write_jsonl(_output_path(output_root, filename), values)


def load_contracts(root: Path = PROJECT_DIR) -> tuple[ReleaseContract, QueryContract]:
    release = ReleaseContract.model_validate(_read_object(root / "contracts/release.json"))
    queries = QueryContract.model_validate(_read_object(root / "contracts/queries.json"))
    if queries.dataset_id != release.dataset_id:
        raise ProductError("release and query contracts have different dataset IDs")
    return release, queries


def validate_status(status: dict[str, Any], release: ReleaseContract) -> None:
    version = status.get("data_release_version")
    if not isinstance(version, dict):
        raise ProductError("GDC status has no data_release_version object")
    actual = f"{version.get('major')}.{version.get('minor')}"
    if actual != release.data_release or version.get("release_date") != release.release_date:
        raise ProductError(
            f"GDC status reports release {actual} on {version.get('release_date')}, "
            f"expected {release.data_release} on {release.release_date}"
        )
    if status.get("status") != "OK":
        raise ProductError("GDC status is not OK")


def _as_dict(value: object, description: str) -> dict[str, Any]:
    if not isinstance(value, dict):
        raise ProductError(f"{description} must be an object")
    return cast(dict[str, Any], value)


def _items(value: object) -> list[dict[str, Any]]:
    if not isinstance(value, list):
        return []
    return [cast(dict[str, Any], item) for item in value if isinstance(item, dict)]


def _value(value: object) -> str | None:
    return value if isinstance(value, str) and value else None


def _find(items: list[dict[str, Any]], key: str, expected: str) -> dict[str, Any] | None:
    return next((item for item in items if item.get(key) == expected), None)


def _case_for(file: GdcFile, case_id: str) -> dict[str, Any]:
    case = _find(file.cases, "case_id", case_id)
    if case is None:
        raise ProductError(f"{file.file_id}: associated case {case_id} is absent")
    return case


@dataclass(frozen=True)
class _LocatedBiospecimen:
    sample: dict[str, Any] | None = None
    portion: dict[str, Any] | None = None
    slide: dict[str, Any] | None = None
    analyte: dict[str, Any] | None = None
    aliquot: dict[str, Any] | None = None


def _locate_in_analytes(
    sample: dict[str, Any],
    portion: dict[str, Any],
    entity: AssociatedEntity,
) -> _LocatedBiospecimen | None:
    for analyte in _items(portion.get("analytes")):
        if entity.entity_type == "analyte" and analyte.get("analyte_id") == entity.entity_id:
            return _LocatedBiospecimen(sample=sample, portion=portion, analyte=analyte)
        aliquot = _find(_items(analyte.get("aliquots")), "aliquot_id", entity.entity_id)
        if entity.entity_type == "aliquot" and aliquot is not None:
            return _LocatedBiospecimen(
                sample=sample,
                portion=portion,
                analyte=analyte,
                aliquot=aliquot,
            )
    return None


def _locate_in_portion(
    sample: dict[str, Any],
    portion: dict[str, Any],
    entity: AssociatedEntity,
) -> _LocatedBiospecimen | None:
    if entity.entity_type == "portion" and portion.get("portion_id") == entity.entity_id:
        return _LocatedBiospecimen(sample=sample, portion=portion)
    slide = _find(_items(portion.get("slides")), "slide_id", entity.entity_id)
    if entity.entity_type == "slide" and slide is not None:
        return _LocatedBiospecimen(sample=sample, portion=portion, slide=slide)
    return _locate_in_analytes(sample, portion, entity)


def _locate_biospecimen(case: dict[str, Any], entity: AssociatedEntity) -> _LocatedBiospecimen:
    if entity.entity_type == "case":
        return _LocatedBiospecimen()
    for sample in _items(case.get("samples")):
        if entity.entity_type == "sample" and sample.get("sample_id") == entity.entity_id:
            return _LocatedBiospecimen(sample=sample)
        for portion in _items(sample.get("portions")):
            located = _locate_in_portion(sample, portion, entity)
            if located is not None:
                return located
    raise ProductError(
        f"associated {entity.entity_type} {entity.entity_id} "
        "is absent from the expanded biospecimen tree"
    )


def _locate_chain(file: GdcFile, entity: AssociatedEntity) -> BiospecimenChain:
    case = _case_for(file, entity.case_id)
    case_submitter_id = _value(case.get("submitter_id"))
    project_id = _value(_as_dict(case.get("project"), "case project").get("project_id"))
    if case_submitter_id is None or project_id is None:
        raise ProductError(f"{file.file_id}: case identity is incomplete")
    try:
        located = _locate_biospecimen(case, entity)
    except ProductError as error:
        raise ProductError(f"{file.file_id}: {error}") from error
    sample = located.sample or {}
    portion = located.portion or {}
    slide = located.slide or {}
    analyte = located.analyte or {}
    aliquot = located.aliquot or {}

    return BiospecimenChain(
        case_id=entity.case_id,
        case_submitter_id=case_submitter_id,
        participant_submitter_id=case_submitter_id,
        project_id=project_id,
        associated_entity_type=entity.entity_type,
        associated_entity_id=entity.entity_id,
        associated_entity_submitter_id=entity.entity_submitter_id,
        sample_id=_value(sample.get("sample_id")),
        sample_submitter_id=_value(sample.get("submitter_id")),
        sample_type=_value(sample.get("sample_type")),
        specimen_type=_value(sample.get("specimen_type")),
        tissue_type=_value(sample.get("tissue_type")),
        tumor_descriptor=_value(sample.get("tumor_descriptor")),
        portion_id=_value(portion.get("portion_id")),
        portion_submitter_id=_value(portion.get("submitter_id")),
        portion_number=_value(portion.get("portion_number")),
        portion_is_ffpe=portion.get("is_ffpe"),
        slide_id=_value(slide.get("slide_id")),
        slide_submitter_id=_value(slide.get("submitter_id")),
        slide_section_location=_value(slide.get("section_location")),
        analyte_id=_value(analyte.get("analyte_id")),
        analyte_submitter_id=_value(analyte.get("submitter_id")),
        analyte_type=_value(analyte.get("analyte_type")),
        analyte_experimental_protocol_type=_value(analyte.get("experimental_protocol_type")),
        aliquot_id=_value(aliquot.get("aliquot_id")),
        aliquot_submitter_id=_value(aliquot.get("submitter_id")),
    )


def _read_query_files(source_root: Path, query: QuerySpec) -> list[GdcFile]:
    pages = sorted((source_root / query.query_id).glob("page-*.json"))
    if not pages:
        raise ProductError(f"no metadata pages found for {query.query_id}")
    files: list[GdcFile] = []
    expected_from = 0
    reported_total: int | None = None
    for path in pages:
        page = ApiPage.model_validate(_read_object(path))
        pagination = page.data.pagination
        if pagination.from_ != expected_from or pagination.count != len(page.data.hits):
            raise ProductError(f"{path}: pagination is not contiguous")
        if reported_total is None:
            reported_total = pagination.total
        elif reported_total != pagination.total:
            raise ProductError(f"{path}: query total changed between pages")
        expected_from += pagination.count
        files.extend(page.data.hits)
    if expected_from != reported_total:
        raise ProductError(
            f"{query.query_id}: pages contain {expected_from} of {reported_total} records"
        )
    return files


def _validate_source_file(file: GdcFile, query: QuerySpec) -> None:
    if file.access != "open":
        raise ProductError(f"{file.file_id}: controlled file entered the open product")
    if query.record_kind == "diagnostic_slide":
        if (
            file.data_type != _SLIDE_IMAGE_DATA_TYPE
            or file.experimental_strategy != "Diagnostic Slide"
        ):
            raise ProductError(f"{file.file_id}: record is not a GDC diagnostic slide")
    elif file.data_type not in _query_filter_values(query, "data_type"):
        raise ProductError(f"{file.file_id}: unsupported molecular data type {file.data_type!r}")


def _query_filter_values(query: QuerySpec, field: str) -> set[str]:
    for clause in _items(query.filters.get("content")):
        content = clause.get("content")
        if not isinstance(content, dict) or content.get("field") != field:
            continue
        values = content.get("value")
        if isinstance(values, list) and values and all(isinstance(value, str) for value in values):
            return set(values)
    raise ProductError(f"{query.query_id}: query contract has no {field} filter")


def _artifact(file: GdcFile, release: ReleaseContract) -> ArtifactReference:
    analysis = file.analysis or {}
    return ArtifactReference(
        dataset_id=release.dataset_id,
        artifact_id=file.file_id,
        native_record_id=f"gdc:file:{file.file_id}",
        file_name=file.file_name,
        source_url=f"{str(release.api_base_url).rstrip('/')}/data/{file.file_id}",
        bytes=file.file_size,
        md5=file.md5sum,
        access=file.access,
        data_category=file.data_category,
        data_type=file.data_type,
        data_format=file.data_format,
        experimental_strategy=file.experimental_strategy,
        workflow_type=_value(analysis.get("workflow_type")),
    )


def _add_annotation(annotation: dict[str, Any], found: dict[str, dict[str, Any]]) -> None:
    annotation_id = _value(annotation.get("annotation_id"))
    if annotation_id is None:
        raise ProductError("GDC annotation has no annotation_id")
    previous = found.setdefault(annotation_id, annotation)
    if previous != annotation:
        raise ProductError(f"GDC annotation {annotation_id} differs between records")


def _annotations(value: object, found: dict[str, dict[str, Any]]) -> None:
    if isinstance(value, dict):
        for key, child in value.items():
            if key == "annotations":
                for annotation in _items(child):
                    _add_annotation(annotation, found)
            _annotations(child, found)
        return
    if isinstance(value, list):
        for child in value:
            _annotations(child, found)


def _new_case_entry(record: NativeRecord, chain: BiospecimenChain) -> dict[str, Any]:
    return {
        "schema_version": "1.0.0",
        "dataset_id": record.dataset_id,
        "case_id": chain.case_id,
        "case_submitter_id": chain.case_submitter_id,
        "participant_submitter_id": chain.participant_submitter_id,
        "project_ids": set(),
        "diagnostic_slide_record_ids": set(),
        "molecular_evidence_record_ids": set(),
        "sample_ids": set(),
        "portion_ids": set(),
        "slide_ids": set(),
        "analyte_ids": set(),
        "aliquot_ids": set(),
    }


def _update_case_entry(
    entry: dict[str, Any], record: NativeRecord, chain: BiospecimenChain
) -> None:
    if entry["case_submitter_id"] != chain.case_submitter_id:
        raise ProductError(f"case {chain.case_id} has inconsistent submitter IDs")
    entry["project_ids"].add(chain.project_id)
    entry[f"{record.record_kind}_record_ids"].add(record.record_id)
    for key, value in (
        ("sample_ids", chain.sample_id),
        ("portion_ids", chain.portion_id),
        ("slide_ids", chain.slide_id),
        ("analyte_ids", chain.analyte_id),
        ("aliquot_ids", chain.aliquot_id),
    ):
        if value is not None:
            entry[key].add(value)


def _case_output_records(
    case_records: dict[str, dict[str, Any]],
) -> tuple[list[dict[str, Any]], list[dict[str, Any]]]:
    links = []
    groups = []
    for case_id, entry in sorted(case_records.items()):
        links.append(
            {
                key: sorted(value) if isinstance(value, set) else value
                for key, value in entry.items()
            }
        )
        groups.append(
            {
                "schema_version": "1.0.0",
                "dataset_id": entry["dataset_id"],
                "leakage_unit": "gdc_case",
                "leakage_group_id": case_id,
                "case_id": case_id,
                "case_submitter_id": entry["case_submitter_id"],
                "participant_submitter_id": entry["participant_submitter_id"],
                "record_ids": sorted(
                    entry["diagnostic_slide_record_ids"] | entry["molecular_evidence_record_ids"]
                ),
            }
        )
    return links, groups


def _case_outputs(records: list[NativeRecord]) -> tuple[list[dict[str, Any]], list[dict[str, Any]]]:
    case_records: dict[str, dict[str, Any]] = {}
    for record in records:
        for chain in record.biospecimen_chains:
            entry = case_records.setdefault(
                chain.case_id,
                _new_case_entry(record, chain),
            )
            _update_case_entry(entry, record, chain)
    return _case_output_records(case_records)


def _observe_source_fields(
    record: NativeRecord, observed: dict[tuple[str, str], list[bool]]
) -> None:
    source = record.source
    if record.record_kind == "diagnostic_slide":
        observed[(record.record_kind, "file.stain_type")].append(
            _value(source.get("stain_type")) is not None
        )
        return
    analysis = source.get("analysis")
    analysis_dict = analysis if isinstance(analysis, dict) else {}
    for field in ("workflow_type", "workflow_link", "workflow_version"):
        observed[(record.record_kind, f"analysis.{field}")].append(
            _value(analysis_dict.get(field)) is not None
        )


def _chain_field_names(chain: BiospecimenChain) -> list[str]:
    field_names = ["case_id", "case_submitter_id", "participant_submitter_id", "project_id"]
    if chain.associated_entity_type != "case":
        field_names.extend(["sample_id", "sample_submitter_id", "sample_type", "specimen_type"])
    if chain.associated_entity_type in {"portion", "slide", "analyte", "aliquot"}:
        field_names.extend(
            ["portion_id", "portion_submitter_id", "portion_number", "portion_is_ffpe"]
        )
    if chain.associated_entity_type == "slide":
        field_names.extend(["slide_id", "slide_submitter_id", "slide_section_location"])
    if chain.associated_entity_type in {"analyte", "aliquot"}:
        field_names.extend(
            [
                "analyte_id",
                "analyte_submitter_id",
                "analyte_type",
                "analyte_experimental_protocol_type",
            ]
        )
    if chain.associated_entity_type == "aliquot":
        field_names.extend(["aliquot_id", "aliquot_submitter_id"])
    return field_names


def _observe_chain_fields(
    record: NativeRecord, observed: dict[tuple[str, str], list[bool]]
) -> None:
    for chain in record.biospecimen_chains:
        values = chain.model_dump(mode="python")
        for field in _chain_field_names(chain):
            observed[(record.record_kind, f"biospecimen_chain.{field}")].append(
                values[field] is not None
            )


def _missingness(records: list[NativeRecord]) -> list[dict[str, Any]]:
    observed: dict[tuple[str, str], list[bool]] = defaultdict(list)
    for record in records:
        _observe_source_fields(record, observed)
        _observe_chain_fields(record, observed)
    return [
        {
            "record_kind": kind,
            "field": field,
            "applicable_count": len(values),
            "present_count": sum(values),
            "missing_count": len(values) - sum(values),
            "missing_semantics": "absent_or_null_in_gdc_api",
        }
        for (kind, field), values in sorted(observed.items())
    ]


def validate_partitions(
    records: list[NativeRecord], assignments: list[PartitionAssignment]
) -> None:
    record_groups = {
        record.record_id: (
            {chain.case_id for chain in record.biospecimen_chains},
            {chain.participant_submitter_id for chain in record.biospecimen_chains},
        )
        for record in records
    }
    assigned: dict[str, str] = {}
    case_partitions: dict[str, set[str]] = defaultdict(set)
    participant_partitions: dict[str, set[str]] = defaultdict(set)
    for assignment in assignments:
        if assignment.record_id not in record_groups:
            raise ProductError(f"unknown record in partition assignment: {assignment.record_id}")
        previous = assigned.setdefault(assignment.record_id, assignment.partition)
        if previous != assignment.partition:
            raise ProductError(f"record has multiple partitions: {assignment.record_id}")
        cases, participants = record_groups[assignment.record_id]
        for case_id in cases:
            case_partitions[case_id].add(assignment.partition)
        for participant_id in participants:
            participant_partitions[participant_id].add(assignment.partition)
    leaked_cases = sorted(
        case_id for case_id, partitions in case_partitions.items() if len(partitions) > 1
    )
    leaked_participants = sorted(
        participant_id
        for participant_id, partitions in participant_partitions.items()
        if len(partitions) > 1
    )
    if leaked_cases or leaked_participants:
        raise ProductError(
            "patient-level leakage across partitions: "
            f"cases={leaked_cases}, participants={leaked_participants}"
        )


def load_native_records(path: Path) -> list[NativeRecord]:
    return [
        NativeRecord.model_validate_json(line)
        for line in path.read_text(encoding="utf-8").splitlines()
        if line
    ]


def load_published_generation(output_root: Path, *, attempts: int = 3) -> PublishedGeneration:
    if attempts < 1:
        raise ValueError("publication read attempts must be positive")
    manifest_path = output_root / "generation.json"
    for _attempt in range(attempts):
        try:
            manifest_bytes = manifest_path.read_bytes()
            manifest = GenerationManifest.model_validate_json(manifest_bytes)
            if set(manifest.files) != set(_PRODUCT_FILENAMES):
                raise ProductError("publication manifest has an unexpected file set")
            manifest_files = {
                filename: details.model_dump(mode="json")
                for filename, details in manifest.files.items()
            }
            if manifest.generation_id != artifact_files.sha256_bytes(
                artifact_files.canonical_bytes(manifest_files)
            ):
                raise ProductError("publication manifest has an invalid generation ID")
            files = {
                filename: (output_root / filename).read_bytes() for filename in _PRODUCT_FILENAMES
            }
            if manifest_path.read_bytes() != manifest_bytes:
                continue
        except FileNotFoundError:
            continue
        if any(
            artifact_files.sha256_bytes(files[filename]) != manifest.files[filename].sha256
            or len(files[filename]) != manifest.files[filename].bytes
            for filename in _PRODUCT_FILENAMES
        ):
            continue
        return PublishedGeneration(generation_id=manifest.generation_id, files=files)
    raise ProductError("could not read one complete published generation")


def _remove_directory(path: Path) -> None:
    if path.is_symlink():
        path.unlink()
    elif path.exists():
        shutil.rmtree(path)


def _replace_output_directory(staging_root: Path, output_root: Path) -> None:
    output_root.parent.mkdir(parents=True, exist_ok=True)
    backup_root = Path(
        tempfile.mkdtemp(prefix=f".{output_root.name}.backup-", dir=output_root.parent)
    )
    backup_root.rmdir()
    had_previous = output_root.exists() or output_root.is_symlink()
    if had_previous:
        output_root.replace(backup_root)
    try:
        staging_root.replace(output_root)
    except BaseException:
        if had_previous:
            backup_root.replace(output_root)
        raise
    if had_previous:
        _remove_directory(backup_root)


def _write_product_outputs(
    output_root: Path,
    release: ReleaseContract,
    records: list[NativeRecord],
    artifacts: list[ArtifactReference],
    annotations: dict[str, dict[str, Any]],
    links: list[dict[str, Any]],
    groups: list[dict[str, Any]],
    missingness: list[dict[str, Any]],
    metrics: dict[str, object],
) -> None:
    _write_jsonl(
        output_root,
        "native-records.jsonl",
        [record.model_dump(mode="json") for record in records],
    )
    _write_jsonl(
        output_root,
        "artifacts.jsonl",
        [artifact.model_dump(mode="json") for artifact in artifacts],
    )
    _write_jsonl(
        output_root,
        "annotations.jsonl",
        [annotations[key] for key in sorted(annotations)],
    )
    _write_jsonl(output_root, "case-links.jsonl", links)
    _write_jsonl(output_root, "leakage-groups.jsonl", groups)
    _write_json(output_root, "missingness.json", {"fields": missingness})
    _write_json(output_root, "metrics.json", metrics)
    _write_json(
        output_root,
        "lineage.json",
        {
            "dataset_id": release.dataset_id,
            "data_release": release.data_release,
            "release_date": release.release_date,
            "official_active_manifest": release.official_active_manifest.model_dump(mode="json"),
            "query_contract": "contracts/queries.json",
            "rights_contract": "contracts/rights.json",
            "native_record_id_format": "gdc:file:<file_id>",
            "artifact_id_format": "<GDC file_id>",
        },
    )
    _write_json(
        output_root,
        "source-semantics.json",
        {
            "dataset_id": release.dataset_id,
            "publisher": "NCI Genomic Data Commons",
            "program": "TCGA",
            "publisher_roles": [],
            "publisher_role_status": (
                "GDC publishes no train, validation, or test roles for these records."
            ),
            "participant_identity": (
                "The GDC case submitter ID is retained as the TCGA participant barcode."
            ),
            "leakage_unit": "GDC case UUID",
            "stain_policy": (
                "Preserve GDC stain_type. Do not infer a stain when the field is absent."
            ),
            "downstream_boundary": (
                "No Pathologize cohort, tissue, stain, molecular-status, ontology, "
                "or split semantics."
            ),
        },
    )
    files = {
        filename: {
            "bytes": (output_root / filename).stat().st_size,
            "sha256": artifact_files.sha256_file(output_root / filename),
        }
        for filename in _PRODUCT_FILENAMES
    }
    _write_json(
        output_root,
        "generation.json",
        GenerationManifest(
            generation_id=artifact_files.sha256_bytes(artifact_files.canonical_bytes(files)),
            files=files,
        ),
    )


def publish_product(
    source_root: Path,
    output_root: Path,
    *,
    root: Path = PROJECT_DIR,
) -> dict[str, object]:
    release, query_contract = load_contracts(root)
    validate_status(_read_object(source_root / "status.json"), release)
    records: list[NativeRecord] = []
    artifacts: list[ArtifactReference] = []
    annotations: dict[str, dict[str, Any]] = {}
    seen_files: set[str] = set()
    for query in query_contract.queries:
        for file in _read_query_files(source_root, query):
            if file.file_id in seen_files:
                raise ProductError(f"duplicate GDC file across queries: {file.file_id}")
            seen_files.add(file.file_id)
            _validate_source_file(file, query)
            chains = [_locate_chain(file, entity) for entity in file.associated_entities]
            source = file.model_dump(mode="json", exclude_none=False)
            records.append(
                NativeRecord(
                    dataset_id=release.dataset_id,
                    record_id=f"gdc:file:{file.file_id}",
                    record_kind=query.record_kind,
                    biospecimen_chains=chains,
                    source=source,
                )
            )
            artifacts.append(_artifact(file, release))
            _annotations(source, annotations)

    records.sort(key=lambda item: item.record_id)
    artifacts.sort(key=lambda item: item.artifact_id)
    links, groups = _case_outputs(records)
    missingness = _missingness(records)
    validate_partitions(
        records,
        [PartitionAssignment(record_id=record.record_id, partition="source") for record in records],
    )
    record_counts = Counter(record.record_kind for record in records)
    workflow_counts = Counter(
        artifact.workflow_type or "missing"
        for artifact in artifacts
        if artifact.data_type != _SLIDE_IMAGE_DATA_TYPE
    )
    metrics: dict[str, object] = {
        "dataset_id": release.dataset_id,
        "record_count": len(records),
        "records_by_kind": dict(sorted(record_counts.items())),
        "artifact_count": len(artifacts),
        "annotation_count": len(annotations),
        "case_count": len(groups),
        "participant_count": len({group["participant_submitter_id"] for group in groups}),
        "open_artifact_count": sum(artifact.access == "open" for artifact in artifacts),
        "controlled_artifact_count": sum(artifact.access == "controlled" for artifact in artifacts),
        "molecular_workflows": dict(sorted(workflow_counts.items())),
        "patient_leakage_count": 0,
    }
    if not output_root.name:
        raise ProductError("output root must name a product directory")
    output_root = output_root.parent.resolve() / output_root.name
    if output_root.is_symlink() or (output_root.exists() and not output_root.is_dir()):
        raise ProductError("output root must be an owned product directory")
    output_root.parent.mkdir(parents=True, exist_ok=True)
    staging_root = Path(
        tempfile.mkdtemp(prefix=f".{output_root.name}.staging-", dir=output_root.parent)
    )
    try:
        _write_product_outputs(
            staging_root,
            release,
            records,
            artifacts,
            annotations,
            links,
            groups,
            missingness,
            metrics,
        )
        _replace_output_directory(staging_root, output_root)
    finally:
        _remove_directory(staging_root)
    return metrics
