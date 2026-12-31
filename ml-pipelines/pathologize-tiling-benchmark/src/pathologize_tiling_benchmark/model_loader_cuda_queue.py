from __future__ import annotations

from collections import deque
from collections.abc import Callable, Generator
from contextlib import contextmanager
from dataclasses import dataclass
from typing import Protocol


class CompletionEvent(Protocol):
    def synchronize(self) -> None: ...


@dataclass(frozen=True, slots=True)
class _InFlightBatch[Batch]:
    buffers: Batch
    completion: CompletionEvent


class ModelLoaderCudaQueue[Batch]:
    def __init__(
        self,
        *,
        record_completion: Callable[[], CompletionEvent],
        synchronize: Callable[[], None],
    ) -> None:
        self._record_completion = record_completion
        self._synchronize = synchronize
        self._in_flight: deque[_InFlightBatch[Batch]] = deque()
        self._submitting: Batch | None = None

    @contextmanager
    def submit(self, buffers: Batch) -> Generator[None]:
        if self._submitting is not None:
            raise RuntimeError("a CUDA batch submission is already active or failed")
        # Own the buffers before any work is enqueued. An exception can leave
        # device work running even if the completion event was never recorded.
        self._submitting = buffers
        try:
            yield
            self._in_flight.append(_InFlightBatch(buffers, self._record_completion()))
        except BaseException as error:
            self._drain(error)
            raise
        else:
            self._submitting = None
            if len(self._in_flight) > 2:
                self._in_flight[0].completion.synchronize()
                self._in_flight.popleft()

    def __enter__(self) -> ModelLoaderCudaQueue[Batch]:
        return self

    def __exit__(self, _exc_type: object, error: BaseException | None, _traceback: object) -> None:
        self._drain(error)

    def _drain(self, error: BaseException | None) -> None:
        if self._submitting is None and not self._in_flight:
            return
        try:
            self._synchronize()
        except RuntimeError as sync_error:
            if error is None:
                raise
            note = f"CUDA synchronization during cleanup failed: {sync_error}"
            if note not in getattr(error, "__notes__", ()):
                error.add_note(note)
        else:
            self._in_flight.clear()
            self._submitting = None
