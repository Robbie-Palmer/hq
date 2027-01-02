from pathlib import Path

import pytest
from pydantic import BaseModel, ConfigDict

from data_artifacts.files import (
    canonical_bytes,
    content_address,
    load_model,
    md5_file,
    read_json,
    read_json_object,
    read_jsonl,
    read_yaml,
    resolve_under,
    sha256_file,
    sha256_tree,
    source_fingerprint,
    write_bytes,
    write_json,
    write_jsonl,
    write_stream,
)


class ExampleRecord(BaseModel):
    model_config = ConfigDict(strict=True)

    name: str
    version: int


def test_json_artifacts_are_canonical_and_typed(tmp_path: Path) -> None:
    record = ExampleRecord(name="example", version=1)
    path = tmp_path / "nested/record.json"
    write_json(path, record)
    assert read_json(path) == {"name": "example", "version": 1}
    assert load_model(path, ExampleRecord) == record
    assert canonical_bytes({"b": 2, "a": 1}) == b'{"a":1,"b":2}\n'
    assert content_address("artifact", {"a": 1}).startswith("artifact:sha256:")
    assert md5_file(path) == "77a50623fecf529de87538b0e01aaed7"
    assert len(sha256_file(path)) == 64


def test_object_reader_preserves_domain_errors_and_escaped_output(tmp_path: Path) -> None:
    path = tmp_path / "metadata.json"
    write_json(path, {"label": "µm"}, ensure_ascii=True)
    assert path.read_bytes().isascii()
    assert read_json_object(path) == {"label": "µm"}
    write_json(path, [])
    with pytest.raises(RuntimeError, match=r"metadata\.json must contain a JSON object"):
        read_json_object(path, RuntimeError)


def test_json_lines_report_written_bytes(tmp_path: Path) -> None:
    path = tmp_path / "records.jsonl"
    size = write_jsonl(path, [{"id": 1}, {"id": 2}])
    assert size == path.stat().st_size
    assert read_jsonl(path) == [{"id": 1}, {"id": 2}]


def test_artifact_writes_replace_existing_files_without_partial_outputs(tmp_path: Path) -> None:
    path = tmp_path / "nested/artifact.bin"
    write_bytes(path, b"first")
    write_bytes(path, b"second")
    assert path.read_bytes() == b"second"
    assert not list(path.parent.glob(".artifact-*.tmp"))


def test_stream_writes_use_bounded_reads_and_short_temporary_names(tmp_path: Path) -> None:
    class Stream:
        remaining = 2 * 1024 * 1024 + 3

        def read(self, size: int = -1) -> bytes:
            assert size == 1024 * 1024
            chunk_size = min(size, self.remaining)
            self.remaining -= chunk_size
            return b"x" * chunk_size

    path = tmp_path / ("x" * 250)
    write_stream(path, Stream())

    assert path.stat().st_size == 2 * 1024 * 1024 + 3
    assert not list(tmp_path.glob(".artifact-*.tmp"))


def test_yaml_reader_accepts_yaml_comments(tmp_path: Path) -> None:
    path = tmp_path / "params.yaml"
    path.write_text("# benchmark parameters\nname: example\nversion: 1\n", encoding="utf-8")
    assert read_yaml(path) == {"name": "example", "version": 1}


def test_tree_digest_includes_relative_paths(tmp_path: Path) -> None:
    first = tmp_path / "a.txt"
    second = tmp_path / "nested/b.txt"
    first.write_text("same", encoding="utf-8")
    second.parent.mkdir()
    second.write_text("same", encoding="utf-8")
    digest = sha256_tree([second, first], root=tmp_path)
    assert digest == sha256_tree([first, second], root=tmp_path)
    second.write_text("changed", encoding="utf-8")
    assert digest != sha256_tree([first, second], root=tmp_path)


def test_source_fingerprint_uses_python_files_only(tmp_path: Path) -> None:
    (tmp_path / "module.py").write_text("VALUE = 1\n", encoding="utf-8")
    before = source_fingerprint(tmp_path)
    (tmp_path / "ignored.txt").write_text("ignored\n", encoding="utf-8")
    assert source_fingerprint(tmp_path) == before
    (tmp_path / "module.py").write_text("VALUE = 2\n", encoding="utf-8")
    assert source_fingerprint(tmp_path) != before


def test_source_fingerprint_requires_python_files(tmp_path: Path) -> None:
    with pytest.raises(ValueError, match="Python file"):
        source_fingerprint(tmp_path)


def test_resolve_under_rejects_absolute_and_parent_paths(tmp_path: Path) -> None:
    assert resolve_under(tmp_path, "inside.json") == tmp_path / "inside.json"
    with pytest.raises(ValueError, match="relative"):
        resolve_under(tmp_path, tmp_path / "absolute.json")
    with pytest.raises(ValueError, match="escapes"):
        resolve_under(tmp_path, "../outside.json")
