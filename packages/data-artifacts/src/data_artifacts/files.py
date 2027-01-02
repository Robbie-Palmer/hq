from __future__ import annotations

import hashlib
import json
import os
import tempfile
from collections.abc import Iterable
from io import BytesIO
from pathlib import Path
from typing import Any, Protocol

import yaml
from pydantic import BaseModel


def canonical_bytes(value: Any) -> bytes:
    if isinstance(value, BaseModel):
        value = value.model_dump(mode="json")
    return (
        json.dumps(value, ensure_ascii=False, sort_keys=True, separators=(",", ":")) + "\n"
    ).encode()


def pretty_bytes(value: Any, *, ensure_ascii: bool = False) -> bytes:
    if isinstance(value, BaseModel):
        value = value.model_dump(mode="json")
    return (json.dumps(value, ensure_ascii=ensure_ascii, sort_keys=True, indent=2) + "\n").encode()


class ReadableStream(Protocol):
    def read(self, size: int = -1, /) -> bytes: ...


def write_stream(path: Path, source: ReadableStream) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    descriptor, temporary_name = tempfile.mkstemp(
        prefix=".artifact-", suffix=".tmp", dir=path.parent
    )
    temporary = Path(temporary_name)
    try:
        destination = os.fdopen(descriptor, "wb")
        descriptor = -1
        with destination:
            while chunk := source.read(1024 * 1024):
                destination.write(chunk)
            destination.flush()
            os.fsync(destination.fileno())
        temporary.replace(path)
    except BaseException:
        if descriptor >= 0:
            os.close(descriptor)
        temporary.unlink(missing_ok=True)
        raise


def write_bytes(path: Path, content: bytes) -> None:
    write_stream(path, BytesIO(content))


def write_json(path: Path, value: Any, *, ensure_ascii: bool = False) -> None:
    write_bytes(path, pretty_bytes(value, ensure_ascii=ensure_ascii))


def write_jsonl(path: Path, values: Iterable[Any]) -> int:
    content = b"".join(canonical_bytes(value) for value in values)
    write_bytes(path, content)
    return len(content)


def read_json(path: Path) -> Any:
    return json.loads(path.read_text(encoding="utf-8"))


def read_json_object(path: Path, error: type[Exception] = ValueError) -> dict[str, Any]:
    value = read_json(path)
    if not isinstance(value, dict):
        raise error(f"{path} must contain a JSON object")
    return value


def read_yaml(path: Path) -> Any:
    return yaml.safe_load(path.read_text(encoding="utf-8"))


def read_jsonl(path: Path) -> list[dict[str, Any]]:
    return [json.loads(line) for line in path.read_text(encoding="utf-8").splitlines() if line]


def load_model[ModelT: BaseModel](path: Path, model_type: type[ModelT]) -> ModelT:
    return model_type.model_validate(read_json(path))


def sha256_bytes(content: bytes) -> str:
    return hashlib.sha256(content).hexdigest()


def file_digest(path: Path, algorithm: str = "sha256") -> str:
    with path.open("rb") as source:
        digest = hashlib.file_digest(source, lambda: hashlib.new(algorithm, usedforsecurity=False))
        return digest.hexdigest()


def md5_file(path: Path) -> str:
    return file_digest(path, "md5")


def sha256_file(path: Path) -> str:
    return file_digest(path)


def content_address(prefix: str, value: Any) -> str:
    return f"{prefix}:sha256:{sha256_bytes(canonical_bytes(value))}"


def sha256_tree(paths: Iterable[Path], *, root: Path) -> str:
    digest = hashlib.sha256()
    for path in sorted(paths, key=lambda item: item.as_posix()):
        relative = path.relative_to(root).as_posix()
        digest.update(relative.encode())
        digest.update(b"\0")
        digest.update(path.read_bytes())
        digest.update(b"\0")
    return digest.hexdigest()


def source_fingerprint(source: Path) -> str:
    source = source.resolve()
    paths = sorted(source.rglob("*.py"))
    if not paths:
        raise ValueError("source fingerprint requires at least one Python file")
    return sha256_tree(paths, root=source)


def resolve_under(root: Path, relative: str | Path) -> Path:
    root = root.resolve()
    relative = Path(relative)
    if relative.is_absolute():
        raise ValueError("artifact path must be relative")
    candidate = (root / relative).resolve()
    try:
        candidate.relative_to(root)
    except ValueError as error:
        raise ValueError("artifact path escapes its declared root") from error
    return candidate
