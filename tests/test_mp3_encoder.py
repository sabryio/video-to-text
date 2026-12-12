"""Quality level → ffmpeg argument mapping for the MP3 encoder."""

from __future__ import annotations

import wave
from pathlib import Path

from video_to_text.domain.models import AudioQuality
from video_to_text.infrastructure.audio import mp3_encoder
from video_to_text.infrastructure.audio.mp3_encoder import FfmpegMp3Encoder


class RecordingRunner:
    def __init__(self) -> None:
        self.calls: list[list[str]] = []

    def __call__(self, args, duration, on_progress, label) -> None:
        self.calls.append(list(args))


def _wire(monkeypatch, tmp_path: Path) -> tuple[RecordingRunner, FfmpegMp3Encoder, Path, Path]:
    runner = RecordingRunner()
    monkeypatch.setattr(mp3_encoder, "run_ffmpeg", runner)
    monkeypatch.setattr(mp3_encoder.shutil, "which", lambda _: "ffmpeg")
    wav = tmp_path / "in.wav"
    with wave.open(str(wav), "wb") as handle:
        handle.setnchannels(1)
        handle.setsampwidth(2)
        handle.setframerate(16_000)
        handle.writeframes(b"\x00\x00" * 16_000)
    target = tmp_path / "out.mp3"
    target.write_bytes(b"ID3")
    return runner, FfmpegMp3Encoder(), wav, target


def test_bitrate_qualities_become_b_a_arguments(monkeypatch, tmp_path: Path) -> None:
    runner, encoder, wav, target = _wire(monkeypatch, tmp_path)

    for quality in (AudioQuality.STANDARD, AudioQuality.COMPACT, AudioQuality.TINY):
        encoder.encode(wav, target, quality=quality)
        args = runner.calls[-1]
        i = args.index("-codec:a")
        assert args[i + 2 : i + 4] == ["-b:a", f"{quality.bitrate_kbps}k"]


def test_best_quality_keeps_vbr(monkeypatch, tmp_path: Path) -> None:
    runner, encoder, wav, target = _wire(monkeypatch, tmp_path)

    encoder.encode(wav, target, quality=AudioQuality.BEST)

    args = runner.calls[0]
    i = args.index("-q:a")
    assert args[i + 1] == "2"
    assert not any(a.startswith("-b:a") for a in args)
