from __future__ import annotations

from collections.abc import Sequence
from pathlib import Path

from data_artifacts.cli import run_application

from slide_quality_dataset.mesh import PROJECT_DIR, MeshError, build_product


class Application:
    def __init__(self, root: str | None = None) -> None:
        self.root = Path(root).resolve() if root is not None else PROJECT_DIR

    def build(self) -> None:
        metrics = build_product(self.root)
        print(
            f"Built {metrics['record_count']} harmonized records with "
            f"{metrics['training_record_count']} training records and "
            f"{metrics['external_test_record_count']} external-test records."
        )


def main(command: Sequence[str] | None = None) -> int:
    return run_application(Application, command, MeshError)


if __name__ == "__main__":
    raise SystemExit(main())
