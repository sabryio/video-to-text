"""WAV to MP3 conversion — requires ffmpeg on the system."""

from __future__ import annotations

import shutil
import wave
from pathlib import Path

from video_to_text.domain.errors import AudioExtractionError
from video_to_text.domain.models import AudioQuality
from video_to_text.domain.ports import ProgressSink

from .ffmpeg import run_ffmpeg

NO_FFMPEG_MESSAGE = (
    "MP3 conversion requires ffmpeg. Choose WAV instead, "
    "or install ffmpeg (winget install Gyan.FFmpeg)."
)


class FfmpegMp3Encoder:
    def __init__(self, executable: str | None = None) -> None:
        self._executable = executable or "ffmpeg"

    @property
    def available(self) -> bool:
        return shutil.which(self._executable) is not None

    def encode(
        self,
        wav: Path,
        target: Path,
        quality: AudioQuality = AudioQuality.STANDARD,
        on_progress: ProgressSink | None = None,
    ) -> Path:
        if not self.available:
            raise AudioExtractionError(NO_FFMPEG_MESSAGE)
        bitrate = quality.bitrate_kbps
        rate_args = ["-q:a", "2"] if bitrate is None else ["-b:a", f"{bitrate}k"]
        target.parent.mkdir(parents=True, exist_ok=True)
        run_ffmpeg(
            [
                self._executable,
                "-hide_banner",
                "-nostdin",
                "-y",
                "-i",
                str(wav),
                "-codec:a",
                "libmp3lame",
                *rate_args,
                "-progress",
                "pipe:1",
                "-nostats",
                str(target),
            ],
            _wav_duration(wav),
            on_progress,
            "MP3 encoding",
        )
        if not target.exists() or target.stat().st_size == 0:
            raise AudioExtractionError("MP3 output is empty")
        if on_progress is not None:
            on_progress(1.0)
        return target


def _wav_duration(path: Path) -> float:
    try:
        with wave.open(str(path), "rb") as handle:
            rate = handle.getframerate() or 0
            return handle.getnframes() / rate if rate else 0.0
    except (OSError, wave.Error):
        return 0.0
