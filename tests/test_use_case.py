from __future__ import annotations

from pathlib import Path

import pytest

from video_to_text.application.cancellation import CancellationToken
from video_to_text.application.models import EventKind, JobEvent, TranscribeRequest
from video_to_text.application.ports import JobListener
from video_to_text.application.use_case import TranscribeUseCase
from video_to_text.domain.errors import (
    JobCancelled,
    NoAudioTrackError,
    UnsupportedMediaError,
)
from video_to_text.domain.models import Segment, Stage, Transcript


class RecordingListener(JobListener):
    def __init__(self) -> None:
        self.events: list[JobEvent] = []

    def on_event(self, event: JobEvent) -> None:
        self.events.append(event)

    def kinds(self) -> list[EventKind]:
        return [event.kind for event in self.events]


class FakeExtractor:
    def __init__(self, fail: bool = False) -> None:
        self.calls: list[tuple[Path, Path]] = []
        self.fail = fail

    def extract(self, source: Path, target: Path, on_progress=None) -> Path:
        self.calls.append((source, target))
        if self.fail:
            raise NoAudioTrackError("File has no audio track")
        if on_progress is not None:
            on_progress(1.0)
        target.write_bytes(b"RIFF")
        return target


class FakeTranscriber:
    def __init__(self, segments: tuple[Segment, ...]) -> None:
        self._segments = segments

    def transcribe(self, audio: Path, *, language, on_segment, on_progress=None) -> Transcript:
        for segment in self._segments:
            on_segment(segment)
            if on_progress is not None:
                on_progress(0.5)
        return Transcript(segments=self._segments, language=language or "ar", duration=10.0)


class FakeWorkspace:
    def __init__(self, root: Path) -> None:
        self.root = root
        self.cleaned = False

    def audio_path(self, stem: str) -> Path:
        return self.root / f"{stem}.wav"

    def cleanup(self) -> None:
        self.cleaned = True


@pytest.fixture
def source(tmp_path: Path) -> Path:
    path = tmp_path / "clip.mp4"
    path.write_bytes(b"\x00" * 64)
    return path


DEFAULT_SEGMENTS = (Segment(0, 0.0, 3.0, "hello"),)


def build(source_root: Path, extractor=None, segments=DEFAULT_SEGMENTS):
    workspace = FakeWorkspace(source_root)
    transcriber = FakeTranscriber(segments)
    use_case = TranscribeUseCase(
        extractor=extractor or FakeExtractor(),
        transcriber_factory=lambda size: transcriber,
        workspace_factory=lambda: workspace,
    )
    return use_case, workspace


def test_streams_segments_before_finishing(source: Path, tmp_path: Path) -> None:
    use_case, workspace = build(tmp_path)
    listener = RecordingListener()

    transcript = use_case.run(TranscribeRequest(source=source), CancellationToken(), listener)

    kinds = listener.kinds()
    assert EventKind.SEGMENT in kinds
    assert kinds.index(EventKind.SEGMENT) < kinds.index(EventKind.FINISHED)
    assert transcript.text == "hello"
    assert workspace.cleaned is True
    assert listener.events[-1].percent == 100.0


def test_progress_only_moves_forward(source: Path, tmp_path: Path) -> None:
    use_case, _ = build(tmp_path)
    listener = RecordingListener()
    use_case.run(TranscribeRequest(source=source), CancellationToken(), listener)
    percentages = [
        event.percent for event in listener.events if event.kind is not EventKind.SEGMENT
    ]
    assert percentages == sorted(percentages)


def test_stages_are_reported_in_order(source: Path, tmp_path: Path) -> None:
    use_case, _ = build(tmp_path)
    listener = RecordingListener()
    use_case.run(TranscribeRequest(source=source), CancellationToken(), listener)
    stages = [event.stage for event in listener.events if event.kind is EventKind.STAGE]
    assert stages[0] is Stage.EXTRACTING
    assert Stage.LOADING_MODEL in stages
    assert Stage.TRANSCRIBING in stages


def test_missing_audio_track_fails_with_clear_message(source: Path, tmp_path: Path) -> None:
    use_case, workspace = build(tmp_path, extractor=FakeExtractor(fail=True))
    listener = RecordingListener()
    with pytest.raises(NoAudioTrackError):
        use_case.run(TranscribeRequest(source=source), CancellationToken(), listener)
    failed = [event for event in listener.events if event.kind is EventKind.FAILED]
    assert failed and "audio" in failed[0].error.lower()
    assert workspace.cleaned is True


def test_unsupported_extension_is_refused(tmp_path: Path) -> None:
    bad = tmp_path / "notes.txt"
    bad.write_text("x", encoding="utf-8")
    use_case, _ = build(tmp_path)
    listener = RecordingListener()
    with pytest.raises(UnsupportedMediaError):
        use_case.run(TranscribeRequest(source=bad), CancellationToken(), listener)


def test_cancellation_stops_the_job(source: Path, tmp_path: Path) -> None:
    token = CancellationToken()
    token.cancel()
    use_case, workspace = build(tmp_path)
    listener = RecordingListener()
    with pytest.raises(JobCancelled):
        use_case.run(TranscribeRequest(source=source), token, listener)
    assert EventKind.CANCELLED in listener.kinds()
    assert workspace.cleaned is True
