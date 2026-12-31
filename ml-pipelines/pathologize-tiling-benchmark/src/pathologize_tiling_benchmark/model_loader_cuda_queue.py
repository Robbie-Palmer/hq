from __future__ import annotations

from collections import deque
from collections.abc import Callable, Generator
from contextlib import contextmanager
from dataclasses import dataclass
from typing import Protocol


class CompletionEvent(Protocol):
    def synchronize(self) -> None: ...


@dataclass(frozen=True, slots=True)
class _InFlightBatch[Buffers]:
    buffers: Buffers
    completion: CompletionEvent


class ModelLoaderCudaQueue[Buffers]:
    def __init__(
        self,
        *,
        record_completion: Callable[[], CompletionEvent],
        synchronize: Callable[[], None],
    ) -> None:
        self._record_completion = record_completion
        self._synchronize = synchronize
        self._in_flight: deque[_InFlightBatch[Buffers]] = deque()
        self._submitting: Buffers | None = None

    @contextmanager
    def submit(self, buffers: Buffers) -> Generator[None]:
        if self._submitting is not None:
            raise RuntimeError("a CUDA batch submission is already active or failed")
        # Own the buffers before any work is enqueued. An exception can leave
        # device work running even if the completion event was never recorded.
        self._submitting = buffers
        yield
        self._in_flight.append(_InFlightBatch(buffers, self._record_completion()))
        self._submitting = None
        if len(self._in_flight) > 2:
            self._in_flight[0].completion.synchronize()
            self._in_flight.popleft()

    def __enter__(self) -> ModelLoaderCudaQueue[Buffers]:
        return self

    def __exit__(self, _exc_type: object, error: BaseException | None, _traceback: object) -> None:
        try:
            self._synchronize()
        except RuntimeError as sync_error:
            if error is None:
                raise
            error.add_note(f"CUDA synchronization during cleanup failed: {sync_error}")
        else:
            self._in_flight.clear()
            self._submitting = None
