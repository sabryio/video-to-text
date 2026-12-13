"""Transcription entities and segments. The domain layer imports no third-party libraries."""

from __future__ import annotations

from dataclasses import dataclass, replace
from enum import StrEnum

VIDEO_EXTENSIONS = frozenset(
    {
        ".mp4",
        ".mkv",
        ".mov",
        ".avi",
        ".webm",
        ".m4v",
        ".wmv",
        ".flv",
        ".mpeg",
        ".mpg",
        ".ts",
        ".3gp",
        ".ogv",
    }
)
AUDIO_EXTENSIONS = frozenset(
    {
        ".mp3",
        ".wav",
        ".m4a",
        ".aac",
        ".flac",
        ".ogg",
        ".opus",
        ".wma",
        ".amr",
        ".aiff",
        ".aif",
    }
)
SUPPORTED_EXTENSIONS = VIDEO_EXTENSIONS | AUDIO_EXTENSIONS


class AudioFormat(StrEnum):
    """Output audio file formats that can be saved."""

    WAV = "wav"
    MP3 = "mp3"

    @property
    def extension(self) -> str:
        return f".{self.value}"

    @property
    def label(self) -> str:
        return "WAV (16 kHz mono)" if self is AudioFormat.WAV else "MP3"


class AudioQuality(StrEnum):
    """Compression level for saved audio — lower quality means smaller files."""

    BEST = "best"
    STANDARD = "standard"
    COMPACT = "compact"
    TINY = "tiny"

    @property
    def bitrate_kbps(self) -> int | None:
        """Target MP3 bitrate in kbps; None means near-transparent VBR."""
        return {
            AudioQuality.BEST: None,
            AudioQuality.STANDARD: 128,
            AudioQuality.COMPACT: 64,
            AudioQuality.TINY: 32,
        }[self]

    @property
    def label(self) -> str:
        bitrate = self.bitrate_kbps
        return "~190 kbps VBR" if bitrate is None else f"{bitrate} kbps"


class Stage(StrEnum):
    """Job stages as seen by the UI."""

    QUEUED = "queued"
    EXTRACTING = "extracting"
    LOADING_MODEL = "loading_model"
    TRANSCRIBING = "transcribing"
    FINISHED = "finished"
    FAILED = "failed"
    CANCELLED = "cancelled"


def format_clock(seconds: float) -> str:
    """Converts seconds to mm:ss or hh:mm:ss."""
    total = int(max(seconds, 0.0))
    hours, rest = divmod(total, 3600)
    minutes, secs = divmod(rest, 60)
    if hours:
        return f"{hours:02d}:{minutes:02d}:{secs:02d}"
    return f"{minutes:02d}:{secs:02d}"


@dataclass(frozen=True, slots=True)
class Segment:
    """A single transcription segment."""

    index: int
    start: float
    end: float
    text: str

    def __post_init__(self) -> None:
        if self.end < self.start:
            raise ValueError("Segment end is before its start")

    @property
    def timestamp(self) -> str:
        return f"{format_clock(self.start)} - {format_clock(self.end)}"


@dataclass(frozen=True, slots=True)
class Transcript:
    """Full transcript: segments, detected language, and duration."""

    segments: tuple[Segment, ...] = ()
    language: str | None = None
    duration: float = 0.0

    def append(self, segment: Segment) -> Transcript:
        return replace(self, segments=(*self.segments, segment))

    @property
    def text(self) -> str:
        return "\n".join(s.text.strip() for s in self.segments if s.text.strip())

    @property
    def is_empty(self) -> bool:
        return not any(s.text.strip() for s in self.segments)

    def as_text(self, *, timestamps: bool = False) -> str:
        if timestamps:
            return "\n".join(
                f"[{s.timestamp}] {s.text.strip()}" for s in self.segments if s.text.strip()
            )
        return self.text


@dataclass(frozen=True, slots=True)
class Progress:
    """A single progress update pushed to the UI."""

    stage: Stage
    percent: float
    message: str = ""

    def __post_init__(self) -> None:
        object.__setattr__(self, "percent", min(max(self.percent, 0.0), 100.0))
