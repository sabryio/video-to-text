"""JS bridge: all calls from the UI pass through here; business logic stays in the inner layers."""

from __future__ import annotations

import os
import subprocess
from pathlib import Path
from typing import Any

import webview

from video_to_text.application.extract_audio import ExtractAudioUseCase
from video_to_text.application.job_manager import JobManager
from video_to_text.application.models import ExportAudioRequest, TranscribeRequest
from video_to_text.application.naming import suggested_text_filename
from video_to_text.application.ports import JobListener, SettingsStore
from video_to_text.application.save_text import SaveTextUseCase
from video_to_text.application.use_case import TranscribeUseCase
from video_to_text.domain.models import SUPPORTED_EXTENSIONS, AudioFormat
from video_to_text.domain.ports import FileCopier, Mp3Encoder

from .orpc_bridge import SubscriptionHub

FILE_TYPES = (
    "Video and audio files (" + ";".join(f"*{ext}" for ext in sorted(SUPPORTED_EXTENSIONS)) + ")",
    "All files (*.*)",
)
TEXT_FILE_TYPES = ("Text files (*.txt)", "All files (*.*)")
MODE_TRANSCRIBE = "transcribe"
MODE_AUDIO = "audio"


class Bridge:
    """The public interface exposed to JS as pywebview.api."""

    def __init__(
        self,
        manager: JobManager,
        settings_store: SettingsStore,
        saver: SaveTextUseCase,
        transcribe_use_case: TranscribeUseCase,
        export_use_case: ExtractAudioUseCase,
        encoder: Mp3Encoder,
        copier: FileCopier,
        models: list[dict[str, Any]],
        default_model: str,
        hub: SubscriptionHub,
        sink: Any,
    ) -> None:
        self._manager = manager
        self._settings_store = settings_store
        self._saver = saver
        self._transcribe_use_case = transcribe_use_case
        self._export_use_case = export_use_case
        self._encoder = encoder
        self._copier = copier
        self._models = models
        self._default_model = default_model
        self._hub = hub  # protocol hub — powers watch_job / sub_cancel
        self._sink = sink  # app-level event sink — powers push_file / push_error
        self._hub = hub  # protocol hub — powers watch_job / sub_cancel
        self._sink = sink  # app-level event sink — powers push_file / push_error
        self._window: Any = None
        self._current: dict[str, Any] | None = None
        self._last_output = ""

    def attach_window(self, window: Any) -> None:
        self._window = window

    # ---------- public API ----------

    def bootstrap(self) -> dict[str, Any]:
        settings = self._settings_store.load()
        mp3_ready = self._encoder.available
        return {
            "models": self._models,
            "defaultModel": self._default_model,
            "settings": settings,
            "supportedExtensions": sorted(SUPPORTED_EXTENSIONS),
            "running": self._manager.is_running,
            "modes": [
                {"name": MODE_TRANSCRIBE, "label": "Transcribe"},
                {"name": MODE_AUDIO, "label": "Audio only"},
            ],
            "formats": [
                {
                    "name": str(AudioFormat.WAV),
                    "label": "WAV — 16 kHz mono",
                    "available": True,
                    "note": "Compatible with any AI tool",
                },
                {
                    "name": str(AudioFormat.MP3),
                    "label": "MP3",
                    "available": mp3_ready,
                    "note": ""
                    if mp3_ready
                    else "Requires ffmpeg (winget install Gyan.FFmpeg); WAV is used without it",
                },
            ],
        }

    def choose_file(self) -> dict[str, Any]:
        window = self._window
        if window is None:
            return {"cancelled": True}
        result = window.create_file_dialog(
            webview.FileDialog.OPEN, allow_multiple=False, file_types=FILE_TYPES
        )
        path = _first_path(result)
        if path is None:
            return {"cancelled": True}
        info = self._file_info(Path(path))
        self._current = info
        return info

    def use_path(self, path: str) -> dict[str, Any]:
        """Path arriving from drag-and-drop or from outside the UI."""
        info = self._file_info(Path(path))
        self._current = info
        return info

    def start(self, payload: dict[str, Any] | None = None) -> dict[str, Any]:
        payload = payload or {}
        raw_path = str(payload.get("path") or "").strip()
        if not raw_path:
            raise ValueError("Choose a video or audio file first")
        if self._manager.is_running:
            raise ValueError("A job is already running")
        source = Path(raw_path)
        mode = str(payload.get("mode") or MODE_TRANSCRIBE)
        if mode == MODE_AUDIO:
            return self._start_audio(source, payload)
        return self._start_transcribe(source, payload)

    def cancel(self) -> dict[str, Any]:
        self._manager.cancel()
        return {"cancelling": True}

    def snapshot(self) -> dict[str, Any]:
        state = self._manager.snapshot()
        return {
            "jobId": state.job_id,
            "running": state.running,
            "stage": str(state.stage),
            "percent": round(state.percent, 1),
            "message": state.message,
            "language": state.language,
            "segmentCount": state.segment_count,
            "duration": round(state.duration, 1),
            "elapsed": state.elapsed,
            "error": state.error,
            "outputPath": state.output_path,
        }

    def save_text(self, payload: dict[str, Any] | None = None) -> dict[str, Any]:
        payload = payload or {}
        transcript = self._manager.transcript
        timestamps = bool(payload.get("timestamps"))
        target = payload.get("path")
        if not target:
            source = payload.get("source") or (self._current or {}).get("path") or "transcript"
            chosen = self._ask_save_path(
                suggested_text_filename(Path(str(source))),
                TEXT_FILE_TYPES,
                _parent_of(source),
            )
            if chosen is None:
                return {"cancelled": True}
            target = chosen
        saved = self._saver.save(transcript, Path(str(target)), timestamps=timestamps)
        return {"path": str(saved)}

    def save_audio_copy(self, payload: dict[str, Any] | None = None) -> dict[str, Any]:
        """Saves a copy of the audio file to a user-chosen location."""
        payload = payload or {}
        source_path = str(payload.get("path") or self._last_output or "")
        if not source_path:
            raise ValueError("No audio file has been saved yet")
        source = Path(source_path)
        if not source.exists():
            raise ValueError("Audio file not found")
        chosen = self._ask_save_path(
            source.name, (f"Audio files (*{source.suffix})", "All files (*.*)"), source.parent
        )
        if chosen is None:
            return {"cancelled": True}
        copied = self._copier.copy(source, Path(chosen))
        return {"path": str(copied)}

    def save_settings(self, payload: dict[str, Any] | None = None) -> dict[str, Any]:
        values = dict(payload or {})
        self._settings_store.save(values)
        return {"saved": True, "settings": self._settings_store.load()}

    def open_folder(self, path: str) -> dict[str, Any]:
        target = Path(path)
        folder = target if target.is_dir() else target.parent
        if not folder.exists():
            raise ValueError("Path does not exist")
        opener = getattr(os, "startfile", None)
        if opener is not None:
            opener(str(folder))
        else:
            subprocess.Popen(["xdg-open", str(folder)])
        return {"opened": str(folder)}

    def watch_job(self, payload: dict[str, Any] | None = None) -> dict[str, Any]:
        """Opens a streaming subscription for a job's real-time events.

        Returns the subscription descriptor, which PywebviewLink converts
        into an AsyncIterator. The hub publishes every JobEvent whose job_id
        matches the requested one; the stream closes when the job terminates.
        """
        payload = payload or {}
        job_id = str(payload.get("jobId") or "")
        if not job_id:
            raise ValueError("jobId is required")
        return self._hub.open(topic=job_id)

    def sub_cancel(self, sub_id: str) -> dict[str, Any]:
        """Closes a subscription from JS (iterator return()/abort).

        Public name — pywebview does not expose methods starting with an
        underscore, so this must not be named like a dunder.
        """
        return self._hub.cancel(sub_id)

    # ---------- private ----------

    def _start_transcribe(self, source: Path, payload: dict[str, Any]) -> dict[str, Any]:
        language = payload.get("language") or "auto"
        request = TranscribeRequest(
            source=source,
            model_size=str(payload.get("model_size") or self._default_model),
            language=None if language == "auto" else str(language),
        )
        use_case = self._transcribe_use_case

        def runner(token: Any, listener: JobListener, job_id: str) -> None:
            use_case.run(request, token, listener, job_id)

        self._last_output = ""
        return {"jobId": self._manager.start(runner), "mode": MODE_TRANSCRIBE}

    def _start_audio(self, source: Path, payload: dict[str, Any]) -> dict[str, Any]:
        try:
            audio_format = AudioFormat(str(payload.get("format") or AudioFormat.WAV))
        except ValueError as error:
            raise ValueError("Unknown audio format") from error
        target_raw = payload.get("target")
        if target_raw:
            target = Path(str(target_raw))
        else:
            suggested = f"{source.stem}{audio_format.extension}"
            chosen = self._ask_save_path(
                suggested,
                (
                    f"Audio files (*{audio_format.extension})",
                    "All files (*.*)",
                ),
                source.parent,
            )
            if chosen is None:
                return {"cancelled": True}
            target = Path(chosen)
        if target.suffix.lower() != audio_format.extension:
            target = target.with_suffix(audio_format.extension)

        request = ExportAudioRequest(source=source, target=target, audio_format=audio_format)
        use_case = self._export_use_case

        def runner(token: Any, listener: JobListener, job_id: str) -> None:
            use_case.run(request, token, listener, job_id)

        self._last_output = str(target)
        return {
            "jobId": self._manager.start(runner),
            "mode": MODE_AUDIO,
            "outputPath": str(target),
        }

    def _ask_save_path(
        self, suggested: str, file_types: tuple[str, ...], directory: Path
    ) -> str | None:
        window = self._window
        if window is None:
            return None
        result = window.create_file_dialog(
            webview.FileDialog.SAVE,
            directory=str(directory) if directory.exists() else "",
            save_filename=suggested,
            file_types=file_types,
        )
        return _first_path(result)

    def _file_info(self, path: Path) -> dict[str, Any]:
        if not path.exists() or not path.is_file():
            raise ValueError("File not found")
        if path.suffix.lower() not in SUPPORTED_EXTENSIONS:
            raise ValueError(f"Unsupported format: {path.suffix or '(no extension)'}")
        size = path.stat().st_size
        return {
            "path": str(path),
            "name": path.name,
            "sizeMb": round(size / (1024 * 1024), 2),
            "cancelled": False,
        }

    def push_file(self, path: str) -> None:
        """Used by drag-and-drop: validates the file and pushes it to the UI via state."""
        try:
            info = self._file_info(Path(path))
        except ValueError as error:
            self._sink.push_error(str(error))
            return
        self._current = info
        self._sink.push_file(info)


def _parent_of(path: object) -> Path:
    try:
        return Path(str(path)).parent
    except (TypeError, ValueError):
        return Path.home()


def _first_path(result: Any) -> str | None:
    if result is None:
        return None
    if isinstance(result, str):
        return result or None
    if isinstance(result, (list, tuple)):
        for item in result:
            if item:
                return str(item)
    return None
