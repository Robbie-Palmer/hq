# /// script
# requires-python = ">=3.13"
# dependencies = [
#   "fire==0.7.1",
#   "pydantic==2.13.5",
# ]
# ///

from pathlib import Path

import fire
from pydantic import BaseModel, ConfigDict
from schedule import load_schedule


class ValidationRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    path: Path


def validate(path: str = "../kubernetes/apps/k3s/base/virgin-tv-remote/schedule.json") -> str:
    request = ValidationRequest(path=Path(path))
    config = load_schedule(request.path)
    return (
        f"Virgin TV schedule is valid: {len(config.entries)} entries "
        f"in {config.timezone_name}"
    )


if __name__ == "__main__":
    fire.Fire(validate)
