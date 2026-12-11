"""App-level wiring between job events and the oRPC subscription protocol.

This module knows the application's domain (jobs, events) but nothing about
the transport: all protocol mechanics live in orpc_bridge.SubscriptionHub.

Mapping:
    JobEvent.job_id becomes the subscription topic.
    Each event dict is published as a "message" frame on that topic.
    Terminal events (finished / failed / cancelled) close the topic so the
    JS iterator ends naturally.
    Drag-and-drop file/error pushes go through raw state keys (vtt_file /
    vtt_error); the app UI subscribes to those keys itself.
"""

from __future__ import annotations

import logging
from typing import Any

from video_to_text.application.models import EventKind, JobEvent
from video_to_text.application.ports import JobListener
from video_to_text.domain.models import Segment

from .orpc_bridge import SubscriptionHub, push_state

logger = logging.getLogger(__name__)

#: State keys for non-subscription pushes (drag-and-drop results).
STATE_FILE_KEY = "vtt_file"
STATE_ERROR_KEY = "vtt_error"


class WebviewEventSink(JobListener):
    """Publishes job events through the subscription hub."""

    def __init__(self, hub: SubscriptionHub) -> None:
        self._hub = hub

    # ── drag-and-drop pushes ──────────────────────────────────────────────────

    def push_file(self, info: dict[str, Any]) -> None:
        """Pushes a validated FileInfo dict to the UI via state."""
        push_state(self._hub.window, STATE_FILE_KEY, info)

    def push_error(self, message: str) -> None:
        """Pushes a validation error message to the UI via state."""
        push_state(self._hub.window, STATE_ERROR_KEY, message)

    # ── job events ────────────────────────────────────────────────────────────

    def on_event(self, event: JobEvent) -> None:
        topic = event.job_id
        self._hub.publish(topic, _to_dict(event))

        terminal = event.kind in (
            EventKind.FINISHED,
            EventKind.FAILED,
            EventKind.CANCELLED,
        )
        if terminal:
            self._hub.close(topic)


# ── Event serialisation ───────────────────────────────────────────────────────


def _to_dict(event: JobEvent) -> dict[str, Any]:
    data: dict[str, Any] = {
        "kind": str(event.kind),
        "jobId": event.job_id,
        "percent": round(event.percent, 1),
        "message": event.message,
    }
    if event.stage is not None:
        data["stage"] = str(event.stage)
    if event.segment is not None:
        data["segment"] = _segment(event.segment)
    if event.transcript is not None:
        data["transcript"] = {
            "text": event.transcript.as_text(),
            "language": event.transcript.language,
            "duration": round(event.transcript.duration, 1),
            "segments": [_segment(s) for s in event.transcript.segments],
        }
    if event.output_path:
        data["outputPath"] = event.output_path
    if event.error:
        data["error"] = event.error
    return data


def _segment(segment: Segment) -> dict[str, Any]:
    return {
        "index": segment.index,
        "start": round(segment.start, 2),
        "end": round(segment.end, 2),
        "text": segment.text,
        "timestamp": segment.timestamp,
    }
