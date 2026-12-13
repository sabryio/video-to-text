"""Cooperative cancellation between the UI and the worker running the transcription."""

from __future__ import annotations

import threading

from video_to_text.domain.errors import JobCancelled


class CancellationToken:
    """Cancellation flag read by the worker between steps."""

    def __init__(self) -> None:
        self._event = threading.Event()

    def cancel(self) -> None:
        self._event.set()

    @property
    def cancelled(self) -> bool:
        return self._event.is_set()

    def raise_if_cancelled(self) -> None:
        if self._event.is_set():
            raise JobCancelled
