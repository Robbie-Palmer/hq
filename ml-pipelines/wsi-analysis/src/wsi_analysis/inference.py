from typing import Any

from wsi_analysis.models import InferenceDevice


def select_device(torch: Any, requested: str) -> InferenceDevice:
    if requested == "cpu":
        return "cpu"
    if torch.cuda.is_available():
        return "cuda"
    if requested == "cuda":
        raise ValueError("a CUDA model device was requested but is unavailable")
    return "cpu"


def model_score(torch: Any, model: Any, pixels: Any) -> Any:
    inputs = pixels.permute(0, 3, 1, 2).to(dtype=torch.float32).div_(255)
    return model(inputs).sum()
