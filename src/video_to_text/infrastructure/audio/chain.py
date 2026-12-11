"""Extraction chain: ffmpeg first, PyAV as fallback."""

from __future__ import annotations

from collections.abc import Sequence
from pathlib import Path

from video_to_text.domain.errors import AudioExtractionError, NoAudioTrackError
from video_to_text.domain.ports import AudioExtractor, ProgressSink


class FallbackAudioExtractor:
    """Tries each extractor in order; stops at the first success."""

    def __init__(self, extractors: Sequence[AudioExtractor]) -> None:
        if not extractors:
            raise ValueError("At least one extractor is required")
        self._extractors = tuple(extractors)

    def extract(self, source: Path, target: Path, on_progress: ProgressSink | None = None) -> Path:
        failures: list[str] = []
        for extractor in self._extractors:
            try:
                return extractor.extract(source, target, on_progress=on_progress)
            except NoAudioTrackError:
                raise
            except AudioExtractionError as error:
                failures.append(f"{type(extractor).__name__}: {error}")
        raise AudioExtractionError("Audio extraction failed. " + " | ".join(failures))
