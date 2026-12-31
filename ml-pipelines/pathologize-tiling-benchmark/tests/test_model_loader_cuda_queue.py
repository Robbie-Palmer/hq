from __future__ import annotations

from dataclasses import dataclass
from typing import Never
from weakref import ReferenceType, ref

import pytest

from pathologize_tiling_benchmark.model_loader_cuda_queue import ModelLoaderCudaQueue


class _Buffer:
    pass


@dataclass
class _Completion:
    buffer: ReferenceType[_Buffer]
    waited: bool = False

    def synchronize(self) -> None:
        assert self.buffer() is not None
        self.waited = True


def test_queue_retains_buffers_until_completion() -> None:
    references: list[ReferenceType[_Buffer]] = []
    events: list[_Completion] = []

    def record() -> _Completion:
        event = _Completion(references[-1])
        events.append(event)
        return event

    def drain() -> None:
        assert references[0]() is None
        assert all(reference() is not None for reference in references[1:])

    with ModelLoaderCudaQueue[_Buffer](record_completion=record, synchronize=drain) as queue:
        for index in range(3):
            buffer = _Buffer()
            references.append(ref(buffer))
            with queue.submit(buffer):
                del buffer
                assert len(events) == index
                assert references[-1]() is not None
            assert references[-1]() is not None
        assert [event.waited for event in events] == [True, False, False]
        assert references[0]() is None

    assert all(reference() is None for reference in references)


@pytest.mark.parametrize("failure_point", ["work", "event"])
def test_queue_keeps_partial_submission_alive_during_cleanup(failure_point: str) -> None:
    buffer = _Buffer()
    reference = ref(buffer)
    drained = False

    def record() -> _Completion:
        raise RuntimeError("event")

    def drain() -> None:
        nonlocal drained
        assert reference() is not None
        drained = True

    with (
        pytest.raises(RuntimeError, match=failure_point),
        ModelLoaderCudaQueue[_Buffer](record_completion=record, synchronize=drain) as queue,
        queue.submit(buffer),
    ):
        del buffer
        if failure_point == "work":
            raise RuntimeError("work")

    assert drained
    assert reference() is None


def test_queue_preserves_submission_error_when_cleanup_fails() -> None:
    def fail() -> Never:
        raise RuntimeError("CUDA failure")

    with (
        pytest.raises(ValueError, match="submission") as raised,
        ModelLoaderCudaQueue[_Buffer](record_completion=fail, synchronize=fail) as queue,
        queue.submit(_Buffer()),
    ):
        raise ValueError("submission")

    assert raised.value.__notes__ == ["CUDA synchronization during cleanup failed: CUDA failure"]
