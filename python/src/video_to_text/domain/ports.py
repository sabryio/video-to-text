"""Ports implemented by the infrastructure layer."""

from __future__ import annotations

from collections.abc import Callable
from pathlib import Path
from typing import Protocol, runtime_checkable

from .models import AudioQuality, Segment, Transcript

# Fraction from 0 to 1
ProgressSink = Callable[[float], None]
SegmentSink = Callable[[Segment], None]


@runtime_checkable
class AudioExtractor(Protocol):
    """Converts any video/audio file to mono 16 kHz WAV."""

    def extract(
        self, source: Path, target: Path, on_progress: ProgressSink | None = None
    ) -> Path: ...


@runtime_checkable
class Transcriber(Protocol):
    """A single transcription engine. Pushes each segment as soon as it is ready."""

    def transcribe(
        self,
        audio: Path,
        *,
        language: str | None,
        on_segment: SegmentSink,
        on_progress: ProgressSink | None = None,
    ) -> Transcript: ...


@runtime_checkable
class TranscriberFactory(Protocol):
    """Produces a transcription engine for a given model size."""

    def __call__(self, model_size: str, /) -> Transcriber: ...


@runtime_checkable
class TextWriter(Protocol):
    """Saves text to a file on disk."""

    def write(self, target: Path, text: str) -> None: ...


@runtime_checkable
class TempWorkspace(Protocol):
    """Temporary workspace for the intermediate audio file."""

    def audio_path(self, stem: str) -> Path: ...

    def cleanup(self) -> None: ...


@runtime_checkable
class Mp3Encoder(Protocol):
    """Converts WAV to MP3 at the requested quality. Requires ffmpeg."""

    @property
    def available(self) -> bool: ...

    def encode(
        self,
        wav: Path,
        target: Path,
        quality: AudioQuality = AudioQuality.STANDARD,
        on_progress: ProgressSink | None = None,
    ) -> Path: ...


@runtime_checkable
class FileCopier(Protocol):
    """Copies a file from one location to another."""

    def copy(self, source: Path, target: Path) -> Path: ...
