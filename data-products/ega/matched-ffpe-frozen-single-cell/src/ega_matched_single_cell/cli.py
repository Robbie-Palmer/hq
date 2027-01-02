from __future__ import annotations

from collections.abc import Sequence
from pathlib import Path

from data_artifacts.cli import run_application
from fire.decorators import SetParseFn
from pydantic import BaseModel, ConfigDict

from ega_matched_single_cell.product import (
    PROJECT_DIR,
    ProductError,
    build_product,
    check_public_drift,
)


class ApplicationArguments(BaseModel):
    model_config = ConfigDict(extra="forbid", frozen=True)

    root: Path | None = None


@SetParseFn(str, "root")
class Application:
    def __init__(self, root: str | None = None) -> None:
        arguments = ApplicationArguments.model_validate({"root": root})
        self.root = arguments.root.resolve() if arguments.root is not None else PROJECT_DIR

    def build(self) -> None:
        metrics = build_product(self.root)
        print(f"Indexed {metrics['file_count']} controlled EGA file identities.")

    def drift(self) -> None:
        checked = check_public_drift(self.root)
        print(f"Checked {len(checked)} public EGA metadata endpoints.")


def main(command: Sequence[str] | None = None) -> int:
    return run_application(Application, command, ProductError)


if __name__ == "__main__":
    raise SystemExit(main())
