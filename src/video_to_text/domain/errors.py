"""Domain errors with Arabic messages ready for display."""

from __future__ import annotations


class DomainError(Exception):
    """Base class for all application errors shown to the user."""


class UnsupportedMediaError(DomainError):
    """File extension is not supported."""


class MediaNotFoundError(DomainError):
    """File does not exist on disk."""


class NoAudioTrackError(DomainError):
    """File contains no audio track."""


class AudioExtractionError(DomainError):
    """Audio extraction failed."""


class TranscriptionError(DomainError):
    """Transcription failed."""


class JobCancelled(DomainError):
    """Job was cancelled at the user's request."""

    def __init__(self) -> None:
        super().__init__("Transcription cancelled")
