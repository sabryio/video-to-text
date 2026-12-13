"""Use-case contracts: request, progress event, and state snapshot."""

from __future__ import annotations

from dataclasses import dataclass
from enum import StrEnum
from pathlib import Path

from video_to_text.domain.models import AudioFormat, AudioQuality, Segment, Stage, Transcript


@dataclass(frozen=True, slots=True)
class TranscribeRequest:
    """A single transcription request."""

    source: Path
    model_size: str = "small"
    language: str | None = None


@dataclass(frozen=True, slots=True)
class ExportAudioRequest:
    """Request to extract audio and save it as a file, without transcription."""

    source: Path
    target: Path
    audio_format: AudioFormat = AudioFormat.WAV
    quality: AudioQuality = AudioQuality.STANDARD


class EventKind(StrEnum):
    STAGE = "stage"
    SEGMENT = "segment"
    FINISHED = "finished"
    FAILED = "failed"
    CANCELLED = "cancelled"


@dataclass(frozen=True, slots=True)
class JobEvent:
    """What is pushed to the UI during job execution."""

    kind: EventKind
    job_id: str = ""
    stage: Stage | None = None
    percent: float = 0.0
    message: str = ""
    segment: Segment | None = None
    transcript: Transcript | None = None
    output_path: str = ""
    error: str = ""


@dataclass(frozen=True, slots=True)
class JobSnapshot:
    """Job state as read by the UI at any point in time."""

    job_id: str
    running: bool
    stage: Stage
    percent: float
    message: str
    language: str | None
    segment_count: int
    duration: float
    elapsed: float
    error: str
    output_path: str = ""
