"""Standalone use case: extract audio and save it as a file, with no transcription."""

from __future__ import annotations

from collections.abc import Callable
from pathlib import Path

from video_to_text.domain.errors import DomainError, JobCancelled, TranscriptionError
from video_to_text.domain.models import AudioFormat, AudioQuality, Stage
from video_to_text.domain.ports import AudioExtractor, FileCopier, Mp3Encoder, TempWorkspace

from .cancellation import CancellationToken
from .events import EventEmitter
from .models import ExportAudioRequest
from .ports import JobListener
from .validation import validate_source

EXTRACT_LOW, EXTRACT_HIGH = 2.0, 90.0
ENCODE_LOW, ENCODE_HIGH = 90.0, 99.0


class ExtractAudioUseCase:
    """Video/audio → mono 16 kHz WAV, or MP3 when ffmpeg is available."""

    def __init__(
        self,
        extractor: AudioExtractor,
        encoder: Mp3Encoder,
        copier: FileCopier,
        workspace_factory: Callable[[], TempWorkspace],
    ) -> None:
        self._extractor = extractor
        self._encoder = encoder
        self._copier = copier
        self._workspace_factory = workspace_factory

    def run(
        self,
        request: ExportAudioRequest,
        token: CancellationToken,
        listener: JobListener,
        job_id: str = "",
    ) -> Path:
        emit = EventEmitter(listener, job_id)
        source = request.source
        validate_source(source)
        target = request.target
        workspace = self._workspace_factory()
        temp_wav = workspace.audio_path(source.stem)

        try:
            emit.stage(Stage.EXTRACTING, EXTRACT_LOW, "Extracting audio from file...")
            self._extractor.extract(
                source,
                temp_wav,
                on_progress=emit.scaled(Stage.EXTRACTING, EXTRACT_LOW, EXTRACT_HIGH),
            )
            token.raise_if_cancelled()

            if request.audio_format is AudioFormat.MP3:
                emit.stage(
                    Stage.EXTRACTING,
                    ENCODE_LOW,
                    f"Converting audio to MP3 ({request.quality.label})...",
                )
                self._encoder.encode(
                    temp_wav,
                    target,
                    quality=request.quality,
                    on_progress=emit.scaled(Stage.EXTRACTING, ENCODE_LOW, ENCODE_HIGH),
                )
            else:
                emit.stage(Stage.EXTRACTING, ENCODE_LOW, "Saving audio file...")
                self._copier.copy(temp_wav, target)

            token.raise_if_cancelled()
            emit.finished(output_path=str(target))
            return target
        except JobCancelled:
            emit.cancelled()
            raise
        except DomainError as error:
            emit.failed(str(error))
            raise
        except Exception as error:
            emit.failed(f"Unexpected error: {error}")
            raise TranscriptionError(str(error)) from error
        finally:
            workspace.cleanup()
