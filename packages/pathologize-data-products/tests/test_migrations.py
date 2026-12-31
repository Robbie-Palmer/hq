import json
from pathlib import Path

import pytest

from pathologize_data_products import (
    MigrationError,
    existing_product_migration_plans,
    migrate_existing_sources,
)

REPOSITORY_ROOT = Path(__file__).resolve().parents[3]


def test_existing_source_migrations_preserve_native_ownership(tmp_path: Path) -> None:
    sources = REPOSITORY_ROOT / "data-products"
    root = tmp_path / "data-products"
    root.mkdir()
    for provider in ("grandqc", "nucls"):
        (root / provider).symlink_to(sources / provider, target_is_directory=True)

    # Exercise the checked-in asset manifest without requiring a DVC checkout.
    pilot = Path("airaqc/tcga-public-pilot")
    project = root / pilot
    (project / "records").mkdir(parents=True)
    (project / "contracts").symlink_to(sources / pilot / "contracts", target_is_directory=True)
    assets = json.loads((project / "contracts/assets.json").read_text(encoding="utf-8"))["assets"]
    slides = [
        {
            "slide_id": f"fixture-{index}",
            "micrometres_per_pixel": 0.25,
            "source": source,
            "annotation": annotation,
            "annotation_counts": {"fold": 1, "penmark": 2},
        }
        for index, (source, annotation) in enumerate(zip(assets[::2], assets[1::2], strict=True))
    ]
    (project / "records/native-corpus.json").write_text(
        json.dumps({"slides": slides}), encoding="utf-8"
    )
    products = migrate_existing_sources(tmp_path)

    assert {product.identity.product for product in products} == {
        "airaqc/tcga-public-pilot",
        "grandqc/mpp20",
        "nucls/corrected-single-rater",
    }
    assert sum(len(product.original_artifacts) for product in products) == 52
    grandqc = next(product for product in products if product.identity.product == "grandqc/mpp20")
    assert grandqc.native_ontology.concepts[5].label == "edge_and_air_bubble"
    airaqc = next(
        product for product in products if product.identity.product == "airaqc/tcga-public-pilot"
    )
    assert all(reference.coordinate_frame is not None for reference in airaqc.original_artifacts)
    assert [concept.label for concept in airaqc.native_ontology.concepts] == ["fold", "penmark"]
    assert all(reference.physical_scale is not None for reference in airaqc.original_artifacts)
    assert all(
        reference.path is not None
        and reference.path.startswith("data/raw/airaqc-tcga/public-pilot-v1/")
        for reference in airaqc.original_artifacts
    )


def test_existing_product_migrations_are_bounded_and_reference_only() -> None:
    plans = existing_product_migration_plans(REPOSITORY_ROOT)

    assert len(plans) == 5
    assert all(plan.source_byte_policy == "reference_only" for plan in plans)
    assert {plan.product.product for plan in plans} == {
        "airaqc/tcga-public-pilot",
        "grandqc/mpp20",
        "nucls/corrected-single-rater",
        "pathologize/nucleus-analysis",
        "pathologize/slide-quality",
    }
    assert all(plan.preserved_paths for plan in plans)


def test_migration_plan_requires_the_expected_existing_products(tmp_path: Path) -> None:
    with pytest.raises(MigrationError, match="contracts are missing"):
        existing_product_migration_plans(tmp_path)
