"""Use case: save transcript text to a txt file."""

from __future__ import annotations

from pathlib import Path

from video_to_text.domain.errors import DomainError
from video_to_text.domain.models import Transcript
from video_to_text.domain.ports import TextWriter


class SaveTextUseCase:
    def __init__(self, writer: TextWriter) -> None:
        self._writer = writer

    def save(self, transcript: Transcript, target: Path, *, timestamps: bool = False) -> Path:
        text = transcript.as_text(timestamps=timestamps)
        if not text.strip():
            raise DomainError("Nothing to save — transcript is empty")
        self._writer.write(target, text)
        return target
