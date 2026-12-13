from __future__ import annotations

import time

from video_to_text.application.cancellation import CancellationToken
from video_to_text.application.job_manager import JobManager
from video_to_text.application.models import EventKind, JobEvent
from video_to_text.application.ports import JobListener
from video_to_text.domain.models import Segment, Stage, Transcript


class Collector(JobListener):
    def __init__(self) -> None:
        self.events: list[JobEvent] = []

    def on_event(self, event: JobEvent) -> None:
        self.events.append(event)


def slow_job(segments: int = 3):
    """Fake job that pushes segments slowly and sets an output path."""

    def runner(token: CancellationToken, listener: JobListener, job_id: str) -> None:
        collected = []
        for index in range(segments):
            time.sleep(0.05)
            segment = Segment(index, index * 1.0, index * 1.0 + 1.0, f"segment {index}")
            collected.append(segment)
            listener.on_event(JobEvent(kind=EventKind.SEGMENT, job_id=job_id, segment=segment))
        listener.on_event(
            JobEvent(
                kind=EventKind.FINISHED,
                job_id=job_id,
                stage=Stage.FINISHED,
                percent=100.0,
                transcript=Transcript(segments=tuple(collected), language="ar", duration=3.0),
                output_path="/tmp/out.txt",
            )
        )

    return runner


def wait_until_done(manager: JobManager, timeout: float = 10.0) -> None:
    deadline = time.time() + timeout
    while manager.is_running and time.time() < deadline:
        time.sleep(0.02)


def test_manager_runs_in_background_and_snapshots() -> None:
    collector = Collector()
    manager = JobManager(collector)

    job_id = manager.start(slow_job())
    assert job_id.startswith("job-")
    assert manager.is_running is True

    wait_until_done(manager)

    snapshot = manager.snapshot()
    assert snapshot.stage is Stage.FINISHED
    assert snapshot.percent == 100.0
    assert snapshot.segment_count == 3
    assert snapshot.output_path == "/tmp/out.txt"
    assert manager.transcript.text.count("segment") == 3
    assert EventKind.SEGMENT in [event.kind for event in collector.events]


def test_manager_cancel_sets_the_token() -> None:
    collector = Collector()
    manager = JobManager(collector)
    manager.start(slow_job())
    manager.cancel()
    assert isinstance(manager._token, CancellationToken)
    assert manager._token.cancelled is True
    wait_until_done(manager)
    assert manager.is_running is False


def test_second_job_is_refused_while_running() -> None:
    manager = JobManager(Collector())
    manager.start(slow_job())
    try:
        manager.start(slow_job())
    except RuntimeError as error:
        assert "running" in str(error).lower()
    else:  # pragma: no cover - should have raised
        raise AssertionError("Expected a second job to be refused")
    wait_until_done(manager)
