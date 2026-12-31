from __future__ import annotations

from collections.abc import Sequence
from pathlib import Path

import fire
from fire.decorators import SetParseFn
from pydantic import BaseModel, ConfigDict, ValidationError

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
    try:
        fire.Fire(Application, command=list(command) if command is not None else None)
    except (OSError, ProductError, ValidationError, ValueError) as error:
        print(error)
        return 1
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
