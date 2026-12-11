"""Local transcription engine: faster-whisper on CPU or GPU."""

from __future__ import annotations

import threading
import wave
from pathlib import Path
from typing import Any, ClassVar

import numpy as np

from video_to_text.domain.errors import TranscriptionError
from video_to_text.domain.models import Segment, Transcript
from video_to_text.domain.ports import ProgressSink, SegmentSink


def _audio_input(audio: Path) -> Any:
    """Passes a float32 array instead of a path, avoiding a redundant decode via PyAV.

    The WAV files this app produces are always mono 16-bit at 16 kHz, so the
    conversion is straightforward.
    """
    try:
        with wave.open(str(audio), "rb") as handle:
            if (
                handle.getnchannels() != 1
                or handle.getsampwidth() != 2
                or handle.getframerate() != 16_000
            ):
                return str(audio)
            frames = handle.readframes(handle.getnframes())
    except (OSError, wave.Error):
        return str(audio)
    if not frames:
        return str(audio)
    return np.frombuffer(frames, dtype=np.int16).astype(np.float32) / 32768.0


def _pick_device() -> str:
    """Returns 'cuda' if available, otherwise 'cpu'."""
    try:
        import ctranslate2

        if ctranslate2.get_cuda_device_count() > 0:
            return "cuda"
    except Exception:
        pass
    return "cpu"


class FasterWhisperTranscriber:
    """Transcribes a WAV file, pushing each segment as soon as it is ready."""

    _models: ClassVar[dict[tuple[str, str, str], object]] = {}
    _models_lock: ClassVar[threading.Lock] = threading.Lock()

    def __init__(
        self,
        model_size: str,
        device: str | None = None,
        compute_type: str | None = None,
        download_root: Path | None = None,
    ) -> None:
        self._model_size = model_size
        self._device = device or _pick_device()
        self._compute_type = compute_type or ("float16" if self._device == "cuda" else "int8")
        self._download_root = download_root

    @property
    def model_size(self) -> str:
        return self._model_size

    def transcribe(
        self,
        audio: Path,
        *,
        language: str | None,
        on_segment: SegmentSink,
        on_progress: ProgressSink | None = None,
    ) -> Transcript:
        model = self._load_model()
        try:
            iterator, info = model.transcribe(
                _audio_input(audio),
                language=language,
                beam_size=5,
                vad_filter=True,
                vad_parameters={"min_silence_duration_ms": 500},
                condition_on_previous_text=False,
                word_timestamps=False,
            )
        except Exception as error:
            raise TranscriptionError(f"Failed to start transcription: {error}") from error

        duration = float(getattr(info, "duration", 0.0) or 0.0)
        detected = getattr(info, "language", None)
        segments: list[Segment] = []
        if on_progress is not None:
            on_progress(0.0)

        for raw in iterator:
            text = (raw.text or "").strip()
            if text:
                segment = Segment(
                    index=len(segments),
                    start=float(raw.start),
                    end=float(raw.end),
                    text=text,
                )
                segments.append(segment)
                on_segment(segment)
            if on_progress is not None and duration > 0:
                on_progress(min(float(raw.end) / duration, 1.0))

        return Transcript(segments=tuple(segments), language=detected, duration=duration)

    def _load_model(self):
        key = (self._model_size, self._device, self._compute_type)
        with self._models_lock:
            cached = self._models.get(key)
            if cached is not None:
                return cached
            model = self._create_model(self._device, self._compute_type)
            self._models[key] = model
            return model

    def _create_model(self, device: str, compute_type: str):
        from faster_whisper import WhisperModel

        try:
            return WhisperModel(
                self._model_size,
                device=device,
                compute_type=compute_type,
                download_root=str(self._download_root) if self._download_root else None,
            )
        except Exception as error:
            if device == "cuda":
                try:
                    return WhisperModel(
                        self._model_size,
                        device="cpu",
                        compute_type="int8",
                        download_root=str(self._download_root) if self._download_root else None,
                    )
                except Exception as retry_error:
                    raise TranscriptionError(
                        f"Failed to load model {self._model_size}: {retry_error}"
                    ) from retry_error
            raise TranscriptionError(f"Failed to load model {self._model_size}: {error}") from error


class FasterWhisperFactory:
    """Produces a transcriber for each model size, caching models in memory."""

    def __init__(self, download_root: Path | None = None, device: str | None = None) -> None:
        self._download_root = download_root
        self._device = device

    def __call__(self, model_size: str) -> FasterWhisperTranscriber:
        return FasterWhisperTranscriber(
            model_size, device=self._device, download_root=self._download_root
        )
