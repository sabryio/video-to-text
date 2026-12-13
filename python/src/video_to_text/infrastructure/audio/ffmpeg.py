"""Audio extraction via ffmpeg (when installed on the system)."""

from __future__ import annotations

import json
import shutil
import subprocess
import tempfile
from collections.abc import Sequence
from pathlib import Path

from video_to_text.domain.errors import AudioExtractionError, NoAudioTrackError
from video_to_text.domain.ports import ProgressSink

SAMPLE_RATE = 16_000
_NO_WINDOW = getattr(subprocess, "CREATE_NO_WINDOW", 0)


def run_ffmpeg(
    args: Sequence[str],
    duration: float,
    on_progress: ProgressSink | None,
    label: str,
) -> None:
    """Runs ffmpeg, reads progress from -progress, and raises an error on failure."""
    with tempfile.TemporaryFile(mode="w+", encoding="utf-8", errors="replace") as errlog:
        process = subprocess.Popen(
            list(args),
            stdout=subprocess.PIPE,
            stderr=errlog,
            text=True,
            encoding="utf-8",
            errors="replace",
            creationflags=_NO_WINDOW,
        )
        assert process.stdout is not None
        for line in process.stdout:
            if on_progress is None or duration <= 0:
                continue
            key, _, value = line.strip().partition("=")
            if key in {"out_time_us", "out_time_ms"}:
                try:
                    seconds = int(value) / 1_000_000
                except ValueError:
                    continue
                on_progress(min(max(seconds / duration, 0.0), 1.0))
        process.stdout.close()
        code = process.wait()
        errlog.seek(0)
        tail = errlog.read()[-800:]

    if code != 0:
        raise AudioExtractionError(f"{label} failed: {tail.strip()}")


class FfmpegAudioExtractor:
    """Converts any file to mono 16 kHz WAV using ffmpeg."""

    def __init__(self, executable: str | None = None, sample_rate: int = SAMPLE_RATE) -> None:
        self._executable = executable or "ffmpeg"
        self._sample_rate = sample_rate

    @property
    def available(self) -> bool:
        return shutil.which(self._executable) is not None

    def extract(self, source: Path, target: Path, on_progress: ProgressSink | None = None) -> Path:
        if not self.available:
            raise AudioExtractionError("ffmpeg is not installed")
        duration, has_audio = self._probe(source)
        if not has_audio:
            raise NoAudioTrackError("File has no audio track")

        target.parent.mkdir(parents=True, exist_ok=True)
        run_ffmpeg(
            [
                self._executable,
                "-hide_banner",
                "-nostdin",
                "-y",
                "-i",
                str(source),
                "-vn",
                "-ac",
                "1",
                "-ar",
                str(self._sample_rate),
                "-c:a",
                "pcm_s16le",
                "-f",
                "wav",
                "-progress",
                "pipe:1",
                "-nostats",
                str(target),
            ],
            duration,
            on_progress,
            "Audio extraction",
        )
        if not target.exists() or target.stat().st_size <= 44:
            raise AudioExtractionError("Extracted audio is empty")
        if on_progress is not None:
            on_progress(1.0)
        return target

    def _probe(self, source: Path) -> tuple[float, bool]:
        """Returns (duration in seconds, whether the file has an audio track)."""
        ffprobe = shutil.which("ffprobe")
        if ffprobe is None:
            return 0.0, True
        try:
            result = subprocess.run(
                [
                    ffprobe,
                    "-v",
                    "error",
                    "-print_format",
                    "json",
                    "-show_format",
                    "-show_streams",
                    str(source),
                ],
                capture_output=True,
                text=True,
                encoding="utf-8",
                errors="replace",
                timeout=60,
                creationflags=_NO_WINDOW,
            )
            data = json.loads(result.stdout or "{}")
        except (OSError, ValueError, subprocess.SubprocessError):
            return 0.0, True
        streams = data.get("streams") or []
        audio = [s for s in streams if s.get("codec_type") == "audio"]
        duration = 0.0
        candidates = [data.get("format", {}).get("duration"), *(s.get("duration") for s in audio)]
        for candidate in candidates:
            try:
                duration = float(candidate)
            except (TypeError, ValueError):
                continue
            if duration > 0:
                break
        return duration, bool(audio)
