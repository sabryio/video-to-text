"""App-level wiring between job events and the oRPC subscription protocol.

This module knows the application's domain (jobs, events) but nothing about
the transport: all protocol mechanics live in ``orpc_bridge.SubscriptionHub``,
and all wire serialisation lives in schemas.py.

Mapping:
    JobEvent.job_id becomes the subscription topic.
    Each event serialises to a schemas payload published as a "message"
    frame on that topic. Terminal events (finished / failed / cancelled)
    close the topic so the JS iterator ends naturally.
    Drag-and-drop file/error pushes go through raw state keys (vtt_file /
    vtt_error); the app UI subscribes to those keys itself.
"""

from __future__ import annotations

import logging

from pydantic import BaseModel

from orpc_bridge import SubscriptionHub
from video_to_text.application.models import EventKind, JobEvent
from video_to_text.application.ports import JobListener
from video_to_text.domain.models import Segment as DomainSegment
from video_to_text.domain.models import Transcript as DomainTranscript

from .schemas import (
    CancelledEvent,
    FailedEvent,
    FileInfo,
    FinishedEvent,
    JobEventPayload,
    Segment,
    SegmentEvent,
    StageEvent,
    Transcript,
)

logger = logging.getLogger(__name__)

#: State keys for non-subscription pushes (drag-and-drop results).
STATE_FILE_KEY = "vtt_file"
STATE_ERROR_KEY = "vtt_error"


class WebviewEventSink(JobListener):
    """Publishes job events through the subscription hub."""

    def __init__(self, hub: SubscriptionHub) -> None:
        self._hub = hub

    # ── drag-and-drop pushes ──────────────────────────────────────────────────

    def push_file(self, info: FileInfo) -> None:
        """Pushes a validated FileInfo model to the UI via state."""
        self._hub.push(STATE_FILE_KEY, _dump(info))

    def push_error(self, message: str) -> None:
        """Pushes a validation error message to the UI via state."""
        self._hub.push(STATE_ERROR_KEY, message)

    # ── job events ────────────────────────────────────────────────────────────

    def on_event(self, event: JobEvent) -> None:
        topic = event.job_id
        self._hub.publish(topic, _dump(_to_payload(event)))

        terminal = event.kind in (
            EventKind.FINISHED,
            EventKind.FAILED,
            EventKind.CANCELLED,
        )
        if terminal:
            self._hub.close(topic)


# ── Event → wire payload ───────────────────────────────────────────────────────


def _to_payload(event: JobEvent) -> JobEventPayload:
    if event.kind is EventKind.SEGMENT and event.segment is not None:
        return SegmentEvent(
            job_id=event.job_id,
            segment=_segment(event.segment),
        )
    if event.kind is EventKind.FINISHED:
        return FinishedEvent(
            job_id=event.job_id,
            output_path=event.output_path or None,
            transcript=_transcript(event.transcript) if event.transcript else None,
        )
    if event.kind is EventKind.FAILED:
        return FailedEvent(job_id=event.job_id, error=event.error or event.message)
    if event.kind is EventKind.CANCELLED:
        return CancelledEvent(job_id=event.job_id)
    return StageEvent(
        job_id=event.job_id,
        stage=str(event.stage or ""),
        percent=round(event.percent, 1),
        message=event.message,
    )


def _segment(segment: DomainSegment) -> Segment:
    return Segment(
        index=segment.index,
        start=round(segment.start, 2),
        end=round(segment.end, 2),
        text=segment.text,
        timestamp=segment.timestamp,
    )


def _transcript(transcript: DomainTranscript) -> Transcript:
    return Transcript(
        text=transcript.as_text(),
        language=transcript.language or "",
        duration=round(transcript.duration, 1),
        segments=[_segment(s) for s in transcript.segments],
    )


def _dump(model: BaseModel) -> dict[str, object]:
    """Serialises a schema model with camelCase aliases, omitting absent fields."""
    return model.model_dump(by_alias=True, exclude_none=True)
