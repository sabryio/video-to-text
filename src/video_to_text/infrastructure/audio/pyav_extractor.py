"""Audio extraction via PyAV, with no dependency on an installed ffmpeg."""

from __future__ import annotations

import wave
from pathlib import Path
from typing import Any

import numpy as np

from video_to_text.domain.errors import AudioExtractionError, NoAudioTrackError
from video_to_text.domain.ports import ProgressSink

SAMPLE_RATE = 16_000


class PyAvAudioExtractor:
    """Converts any container supported by PyAV to mono 16 kHz WAV."""

    def __init__(self, sample_rate: int = SAMPLE_RATE) -> None:
        self._sample_rate = sample_rate

    def extract(self, source: Path, target: Path, on_progress: ProgressSink | None = None) -> Path:
        import av  # heavy import, deferred until needed

        target.parent.mkdir(parents=True, exist_ok=True)
        try:
            container = av.open(str(source))
        except Exception as error:
            raise AudioExtractionError(f"Cannot open file: {error}") from error

        try:
            if not container.streams.audio:
                raise NoAudioTrackError("File has no audio track")
            stream = container.streams.audio[0]
            duration = float(container.duration) / 1_000_000 if container.duration else 0.0
            resampler = av.AudioResampler(format="s16", layout="mono", rate=self._sample_rate)
            with wave.open(str(target), "wb") as sink:
                sink.setnchannels(1)
                sink.setsampwidth(2)
                sink.setframerate(self._sample_rate)
                for frame in container.decode(stream):
                    for resampled in resampler.resample(frame):
                        sink.writeframes(_pcm(resampled))
                    if on_progress is not None and duration > 0 and frame.time:
                        on_progress(min(max(frame.time / duration, 0.0), 1.0))
                for resampled in resampler.resample(None):
                    sink.writeframes(_pcm(resampled))
        finally:
            container.close()

        if target.stat().st_size <= 44:
            raise AudioExtractionError("Extracted audio is empty")
        if on_progress is not None:
            on_progress(1.0)
        return target


def _pcm(frame: Any) -> bytes:
    """Converts a PyAV frame to 16-bit PCM bytes."""
    array = frame.to_ndarray()
    return np.ascontiguousarray(array).tobytes()
