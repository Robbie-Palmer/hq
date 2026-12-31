from __future__ import annotations

from collections.abc import Sequence
from pathlib import Path

from data_artifacts.cli import run_application

from panda_source_data.source import (
    PROJECT_DIR,
    SourceDataError,
    index_native_release,
    publish_contract,
)


class Application:
    def __init__(self, root: str | None = None) -> None:
        self.root = Path(root).resolve() if root is not None else PROJECT_DIR

    def publish(self) -> None:
        metrics = publish_contract(self.root)
        print(f"Published the {metrics['development_slide_count']}-slide PANDA source contract.")

    def index(
        self,
        metadata: str = "data/native/train.csv",
        output: str = "outputs/private",
    ) -> None:
        metrics = index_native_release(
            self.root,
            metadata_path=self.root / metadata,
            output_root=self.root / output,
        )
        print(f"Indexed {metrics['record_count']} source-native PANDA records.")


def main(command: Sequence[str] | None = None) -> int:
    return run_application(Application, command, SourceDataError)


if __name__ == "__main__":
    raise SystemExit(main())
