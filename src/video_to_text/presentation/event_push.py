"""Pushes job events to the UI during execution (Python → JS).

Two delivery channels:

1. __vttEvent  (legacy global callback)
   Still fired for drag-and-drop file acceptance (__vttFile / __vttError)
   and as a fallback for components that have not migrated to watch_job.

2. __orpc_frame__  (subscription protocol used by PywebviewLink)
   Called with (sub_id, json_frame) for every active watch_job subscription.
   Frame shapes:
     {"event": "message", "data": <event_dict>}
     {"event": "close"}
     {"event": "error",   "data": "<message>"}
"""

from __future__ import annotations

import contextlib
import json
import logging
from typing import Any

from video_to_text.application.models import EventKind, JobEvent
from video_to_text.application.ports import JobListener
from video_to_text.domain.models import Segment

logger = logging.getLogger(__name__)


class WebviewEventSink(JobListener):
    """Calls a JS function in the window for each event. Safe if the window is closed."""

    def __init__(self) -> None:
        self._window: Any = None
        # sub_id → job_id mapping for active watch_job subscriptions
        self._subscriptions: dict[str, str] = {}

    def attach(self, window: Any) -> None:
        self._window = window

    def register_subscription(self, sub_id: str, job_id: str) -> None:
        """Called by Bridge.watch_job() to associate a subscription with a job."""
        self._subscriptions[sub_id] = job_id

    def cancel_subscription(self, sub_id: str) -> None:
        """Called by Bridge.__sub_cancel__() when the JS iterator is closed."""
        self._subscriptions.pop(sub_id, None)

    def on_event(self, event: JobEvent) -> None:
        window = self._window
        if window is None:
            return
        payload = _to_js(event)

        # Legacy global — kept for __vttFile / __vttError and any direct users.
        self._eval(f"window.__vttEvent && window.__vttEvent({payload});")

        # Subscription frames — push to every sub_id watching this job.
        for sub_id, job_id in list(self._subscriptions.items()):
            if job_id != event.job_id:
                continue

            terminal = event.kind in (
                EventKind.FINISHED,
                EventKind.FAILED,
                EventKind.CANCELLED,
            )
            frame = json.dumps({"event": "message", "data": json.loads(payload)})
            sub_id_js = json.dumps(sub_id)
            frame_js = json.dumps(frame)
            self._eval(f"window.__orpc_frame__ && window.__orpc_frame__({sub_id_js}, {frame_js});")
            if terminal:
                close_frame = json.dumps(json.dumps({"event": "close"}))
                self._eval(
                    f"window.__orpc_frame__ && window.__orpc_frame__({sub_id_js}, {close_frame});"
                )
                self._subscriptions.pop(sub_id, None)

    def _eval(self, script: str) -> None:
        window = self._window
        if window is None:
            return
        # The window may have closed or the page may still be loading
        with contextlib.suppress(Exception):
            window.evaluate_js(script)


def _to_js(event: JobEvent) -> str:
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
    return _js_safe(json.dumps(data, ensure_ascii=False))


def _segment(segment: Segment) -> dict[str, Any]:
    return {
        "index": segment.index,
        "start": round(segment.start, 2),
        "end": round(segment.end, 2),
        "text": segment.text,
        "timestamp": segment.timestamp,
    }


def _js_safe(payload: str) -> str:
    """Valid JSON as JS, with line-separator escaping that breaks strings in some engines."""
    return payload.replace("\u2028", "\\u2028").replace("\u2029", "\\u2029")
