"""Application-layer ports."""

from __future__ import annotations

from typing import Any, Protocol, runtime_checkable

from .cancellation import CancellationToken
from .models import JobEvent


@runtime_checkable
class JobListener(Protocol):
    """Receives job events (progress, new segment, completion)."""

    def on_event(self, event: JobEvent) -> None: ...


@runtime_checkable
class SettingsStore(Protocol):
    """Reads and writes UI settings."""

    def load(self) -> dict[str, Any]: ...

    def save(self, values: dict[str, Any]) -> None: ...


@runtime_checkable
class JobRunner(Protocol):
    """A background-runnable job, regardless of its type."""

    def __call__(self, token: CancellationToken, listener: JobListener, job_id: str, /) -> None: ...
