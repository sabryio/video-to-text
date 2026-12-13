from __future__ import annotations

from pathlib import Path

import pytest

from video_to_text.application.cancellation import CancellationToken
from video_to_text.application.extract_audio import ExtractAudioUseCase
from video_to_text.application.models import EventKind, ExportAudioRequest, JobEvent
from video_to_text.application.ports import JobListener
from video_to_text.domain.errors import AudioExtractionError, JobCancelled
from video_to_text.domain.models import AudioFormat, AudioQuality, Stage


class Collector(JobListener):
    def __init__(self) -> None:
        self.events: list[JobEvent] = []

    def on_event(self, event: JobEvent) -> None:
        self.events.append(event)


class FakeExtractor:
    def __init__(self) -> None:
        self.calls = 0

    def extract(self, source: Path, target: Path, on_progress=None) -> Path:
        self.calls += 1
        target.write_bytes(b"RIFF" + b"\x00" * 40)
        if on_progress is not None:
            on_progress(1.0)
        return target


class FakeCopier:
    def __init__(self) -> None:
        self.copied: list[tuple[Path, Path]] = []

    def copy(self, source: Path, target: Path) -> Path:
        self.copied.append((source, target))
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_bytes(source.read_bytes())
        return target


class FakeEncoder:
    def __init__(self, available: bool = True) -> None:
        self._available = available
        self.encoded: list[Path] = []
        self.qualities: list[object] = []

    @property
    def available(self) -> bool:
        return self._available

    def encode(self, wav: Path, target: Path, quality=None, on_progress=None) -> Path:
        if not self._available:
            raise AudioExtractionError("MP3 conversion requires ffmpeg")
        self.encoded.append(target)
        self.qualities.append(quality)
        target.write_bytes(b"ID3")
        return target


class FakeWorkspace:
    def __init__(self, root: Path) -> None:
        self.root = root
        self.cleaned = False

    def audio_path(self, stem: str) -> Path:
        return self.root / f"{stem}.wav"

    def cleanup(self) -> None:
        self.cleaned = True


def build(tmp_path: Path, available: bool = True):
    workspace = FakeWorkspace(tmp_path)
    copier = FakeCopier()
    encoder = FakeEncoder(available)
    use_case = ExtractAudioUseCase(
        extractor=FakeExtractor(),
        encoder=encoder,
        copier=copier,
        workspace_factory=lambda: workspace,
    )
    return use_case, copier, encoder, workspace


@pytest.fixture
def source(tmp_path: Path) -> Path:
    path = tmp_path / "movie.mp4"
    path.write_bytes(b"\x00" * 64)
    return path


def test_wav_mode_saves_a_file_and_reports_the_path(source: Path, tmp_path: Path) -> None:
    use_case, copier, encoder, workspace = build(tmp_path)
    target = tmp_path / "movie.wav"
    listener = Collector()

    result = use_case.run(
        ExportAudioRequest(source=source, target=target), CancellationToken(), listener
    )

    assert result == target
    assert target.exists()
    assert copier.copied and copier.copied[0][1] == target
    assert encoder.encoded == []
    assert workspace.cleaned is True
    finished = [event for event in listener.events if event.kind is EventKind.FINISHED]
    assert finished and finished[0].output_path == str(target)


def test_mp3_mode_uses_the_encoder(source: Path, tmp_path: Path) -> None:
    use_case, copier, encoder, _ = build(tmp_path)
    target = tmp_path / "movie.mp3"
    listener = Collector()

    result = use_case.run(
        ExportAudioRequest(source=source, target=target, audio_format=AudioFormat.MP3),
        CancellationToken(),
        listener,
    )

    assert result == target
    assert encoder.encoded == [target]
    assert encoder.qualities == [AudioQuality.STANDARD]
    assert copier.copied == []
    first_stage = next(e.stage for e in listener.events if e.kind is EventKind.STAGE)
    assert first_stage is Stage.EXTRACTING


def test_mp3_quality_reaches_the_encoder(source: Path, tmp_path: Path) -> None:
    use_case, _, encoder, _ = build(tmp_path)
    target = tmp_path / "movie.mp3"

    use_case.run(
        ExportAudioRequest(
            source=source,
            target=target,
            audio_format=AudioFormat.MP3,
            quality=AudioQuality.TINY,
        ),
        CancellationToken(),
        Collector(),
    )

    assert encoder.qualities == [AudioQuality.TINY]


def test_mp3_without_ffmpeg_fails_with_a_clear_message(source: Path, tmp_path: Path) -> None:
    use_case, _, _, workspace = build(tmp_path, available=False)
    listener = Collector()
    with pytest.raises(AudioExtractionError):
        use_case.run(
            ExportAudioRequest(
                source=source, target=tmp_path / "movie.mp3", audio_format=AudioFormat.MP3
            ),
            CancellationToken(),
            listener,
        )
    failed = [event for event in listener.events if event.kind is EventKind.FAILED]
    assert failed and "ffmpeg" in failed[0].error
    assert workspace.cleaned is True


def test_cancel_before_start_reports_cancelled(source: Path, tmp_path: Path) -> None:
    token = CancellationToken()
    token.cancel()
    use_case, _, _, workspace = build(tmp_path)
    listener = Collector()
    with pytest.raises(JobCancelled):
        use_case.run(
            ExportAudioRequest(source=source, target=tmp_path / "movie.wav"), token, listener
        )
    assert EventKind.CANCELLED in [event.kind for event in listener.events]
    assert workspace.cleaned is True
