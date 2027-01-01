from __future__ import annotations

from collections.abc import Sequence
from pathlib import Path

from data_artifacts.cli import run_application

from airaqc_tcga_product.acquisition import acquire_product
from airaqc_tcga_product.product import PROJECT_DIR, ProductError, publish_product


class Application:
    def __init__(self, root: str | None = None) -> None:
        self.root = Path(root).resolve() if root is not None else PROJECT_DIR

    def publish(self) -> None:
        metrics = publish_product(self.root)
        print(
            f"Published {metrics['slide_count']} AIRAQc slides from "
            f"{metrics['patient_count']} patients."
        )

    def acquire(self, max_bytes: int = 16_500_000_000) -> None:
        installed = acquire_product(self.root, max_bytes=max_bytes)
        print(f"Installed {installed} AIRAQc assets.")


def main(command: Sequence[str] | None = None) -> int:
    return run_application(Application, command, ProductError)


if __name__ == "__main__":
    raise SystemExit(main())
