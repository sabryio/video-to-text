"""Runs a job on a worker thread and maintains a state snapshot the UI can read at any time."""

from __future__ import annotations

import threading
import time

from video_to_text.domain.errors import DomainError, JobCancelled
from video_to_text.domain.models import Segment, Stage, Transcript

from .cancellation import CancellationToken
from .models import EventKind, JobEvent, JobSnapshot
from .ports import JobListener, JobRunner


class _StateRelay(JobListener):
    """Updates internal state then forwards the event to the UI."""

    def __init__(self, manager: JobManager, job_id: str) -> None:
        self._manager = manager
        self._job_id = job_id

    def on_event(self, event: JobEvent) -> None:
        self._manager._apply(event)
        self._manager._forward(event)


class JobManager:
    """Runs one job at a time."""

    def __init__(self, listener: JobListener) -> None:
        self._listener = listener
        self._lock = threading.Lock()
        self._counter = 0
        self._job_id = ""
        self._token: CancellationToken | None = None
        self._thread: threading.Thread | None = None
        self._running = False
        self._stage = Stage.QUEUED
        self._percent = 0.0
        self._message = ""
        self._error = ""
        self._language: str | None = None
        self._segments: list[Segment] = []
        self._transcript = Transcript()
        self._duration = 0.0
        self._output_path = ""
        self._started_at = 0.0
        self._finished_at = 0.0

    # ---------- الواجهة العامة ----------

    def start(self, runner: JobRunner) -> str:
        with self._lock:
            if self._running:
                raise RuntimeError("A job is already running")
            self._counter += 1
            self._job_id = f"job-{self._counter}"
            self._token = CancellationToken()
            self._running = True
            self._stage = Stage.QUEUED
            self._percent = 0.0
            self._message = "Queued"
            self._error = ""
            self._language = None
            self._segments = []
            self._transcript = Transcript()
            self._duration = 0.0
            self._output_path = ""
            self._started_at = time.monotonic()
            self._finished_at = 0.0
            job_id = self._job_id
            token = self._token
            thread = threading.Thread(
                target=self._run,
                args=(job_id, runner, token),
                name="transcribe-job",
                daemon=True,
            )
            self._thread = thread
        thread.start()
        return job_id

    def cancel(self) -> None:
        with self._lock:
            token = self._token
        if token is not None:
            token.cancel()

    @property
    def is_running(self) -> bool:
        with self._lock:
            return self._running

    @property
    def transcript(self) -> Transcript:
        with self._lock:
            return self._transcript

    def snapshot(self) -> JobSnapshot:
        with self._lock:
            end = self._finished_at or time.monotonic()
            return JobSnapshot(
                job_id=self._job_id,
                running=self._running,
                stage=self._stage,
                percent=self._percent,
                message=self._message,
                language=self._language,
                segment_count=len(self._segments),
                duration=self._duration,
                elapsed=round(end - self._started_at, 1) if self._started_at else 0.0,
                error=self._error,
                output_path=self._output_path,
            )

    # ---------- داخلي ----------

    def _forward(self, event: JobEvent) -> None:
        self._listener.on_event(event)

    def _apply(self, event: JobEvent) -> None:
        with self._lock:
            if event.stage:
                self._stage = event.stage
            self._percent = max(self._percent, event.percent)
            if event.message:
                self._message = event.message
            if event.kind is EventKind.SEGMENT and event.segment is not None:
                self._segments.append(event.segment)
            if event.kind is EventKind.FINISHED:
                if event.transcript is not None:
                    self._transcript = event.transcript
                    self._language = event.transcript.language
                    self._duration = event.transcript.duration
                self._output_path = event.output_path
                self._percent = 100.0
            if event.kind is EventKind.FAILED:
                self._error = event.error or event.message
                self._running = False
                self._finished_at = time.monotonic()
            if event.kind is EventKind.CANCELLED:
                self._running = False
                self._finished_at = time.monotonic()

    def _run(self, job_id: str, runner: JobRunner, token: CancellationToken) -> None:
        relay = _StateRelay(self, job_id)
        try:
            runner(token, relay, job_id)
        except (JobCancelled, DomainError):
            pass
        finally:
            with self._lock:
                self._running = False
                self._finished_at = time.monotonic()
