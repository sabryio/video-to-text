"""Transcription use case: video/audio file to text, streaming progress as it goes."""

from __future__ import annotations

from collections.abc import Callable

from video_to_text.domain.errors import DomainError, JobCancelled, TranscriptionError
from video_to_text.domain.models import Segment, Stage, Transcript
from video_to_text.domain.ports import AudioExtractor, TempWorkspace, TranscriberFactory

from .cancellation import CancellationToken
from .events import EventEmitter
from .models import TranscribeRequest
from .ports import JobListener
from .validation import validate_source

EXTRACT_LOW, EXTRACT_HIGH = 2.0, 15.0
TRANSCRIBE_LOW, TRANSCRIBE_HIGH = 25.0, 99.0


class TranscribeUseCase:
    """Orchestrates: validate → extract audio → transcribe → return transcript."""

    def __init__(
        self,
        extractor: AudioExtractor,
        transcriber_factory: TranscriberFactory,
        workspace_factory: Callable[[], TempWorkspace],
    ) -> None:
        self._extractor = extractor
        self._transcriber_factory = transcriber_factory
        self._workspace_factory = workspace_factory

    def run(
        self,
        request: TranscribeRequest,
        token: CancellationToken,
        listener: JobListener,
        job_id: str = "",
    ) -> Transcript:
        emit = EventEmitter(listener, job_id)
        source = request.source
        validate_source(source)
        workspace = self._workspace_factory()
        audio_path = workspace.audio_path(source.stem)

        try:
            emit.stage(Stage.EXTRACTING, EXTRACT_LOW, "Extracting audio from file...")
            self._extractor.extract(
                source,
                audio_path,
                on_progress=emit.scaled(Stage.EXTRACTING, EXTRACT_LOW, EXTRACT_HIGH),
            )
            token.raise_if_cancelled()

            emit.stage(
                Stage.LOADING_MODEL,
                EXTRACT_HIGH,
                f"Loading model {request.model_size} (downloaded once, then cached)",
            )
            transcriber = self._transcriber_factory(request.model_size)
            token.raise_if_cancelled()

            emit.stage(Stage.TRANSCRIBING, TRANSCRIBE_LOW, "Transcribing...")

            def on_segment(segment: Segment) -> None:
                token.raise_if_cancelled()
                emit.segment(segment)

            transcript = transcriber.transcribe(
                audio_path,
                language=request.language,
                on_segment=on_segment,
                on_progress=emit.scaled(Stage.TRANSCRIBING, TRANSCRIBE_LOW, TRANSCRIBE_HIGH),
            )
            token.raise_if_cancelled()
            emit.finished(transcript=transcript)
            return transcript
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
