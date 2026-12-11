"""Job event construction: a single source shared by all use cases."""

from __future__ import annotations

from collections.abc import Callable

from video_to_text.domain.models import Segment, Stage, Transcript

from .models import EventKind, JobEvent
from .ports import JobListener


class EventEmitter:
    """Wraps a listener and builds uniformly shaped events."""

    def __init__(self, listener: JobListener, job_id: str) -> None:
        self._listener = listener
        self._job_id = job_id
        self._last_message = ""

    def _send(self, event: JobEvent) -> None:
        self._listener.on_event(event)

    def stage(self, stage: Stage, percent: float, message: str = "") -> None:
        if message:
            self._last_message = message
        self._send(
            JobEvent(
                kind=EventKind.STAGE,
                job_id=self._job_id,
                stage=stage,
                percent=percent,
                message=self._last_message,
            )
        )

    def scaled(self, stage: Stage, low: float, high: float) -> Callable[[float], None]:
        span = high - low

        def report(fraction: float) -> None:
            clamped = min(max(fraction, 0.0), 1.0)
            self.stage(stage, low + span * clamped)

        return report

    def segment(self, segment: Segment) -> None:
        # No stage: this event does not update the progress bar
        self._send(JobEvent(kind=EventKind.SEGMENT, job_id=self._job_id, segment=segment))

    def finished(self, *, transcript: Transcript | None = None, output_path: str = "") -> None:
        self._send(
            JobEvent(
                kind=EventKind.FINISHED,
                job_id=self._job_id,
                stage=Stage.FINISHED,
                percent=100.0,
                message="Done",
                transcript=transcript,
                output_path=output_path,
            )
        )

    def failed(self, message: str) -> None:
        self._send(
            JobEvent(
                kind=EventKind.FAILED,
                job_id=self._job_id,
                stage=Stage.FAILED,
                message=message,
                error=message,
            )
        )

    def cancelled(self) -> None:
        self._send(
            JobEvent(
                kind=EventKind.CANCELLED,
                job_id=self._job_id,
                stage=Stage.CANCELLED,
                message="Cancelled",
            )
        )
