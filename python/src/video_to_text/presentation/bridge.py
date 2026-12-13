"""JS bridge: all calls from the UI pass through here; business logic stays in the inner layers.

Every public method validates its input and serialises its output through
presentation/schemas.py, keeping the wire shape aligned with the TypeScript
contract. The transport itself (subscriptions, the readiness handshake,
cancellation, state pushes) lives in the reusable ``orpc_bridge`` package, so
this class subclasses ``orpc_bridge.Bridge`` and only adds the app's own
procedures: ``sub_ready``, ``sub_cancel``, ``attach_window`` and ``push`` come
from the transport and are not repeated here.
"""

from __future__ import annotations

import os
import subprocess
from collections.abc import Sequence
from pathlib import Path
from typing import Protocol, cast

import webview

from orpc_bridge import Bridge as OrpcBridge
from orpc_bridge import Descriptor, StateChannel, SubscriptionHub
from video_to_text.application.cancellation import CancellationToken
from video_to_text.application.extract_audio import ExtractAudioUseCase
from video_to_text.application.job_manager import JobManager
from video_to_text.application.models import ExportAudioRequest, TranscribeRequest
from video_to_text.application.naming import suggested_text_filename
from video_to_text.application.ports import JobListener, SettingsStore
from video_to_text.application.save_text import SaveTextUseCase
from video_to_text.application.use_case import TranscribeUseCase
from video_to_text.domain.models import SUPPORTED_EXTENSIONS, AudioFormat, AudioQuality
from video_to_text.domain.ports import FileCopier, Mp3Encoder

from .event_push import WebviewEventSink
from .schemas import (
    Bootstrap,
    FileInfo,
    FormatInfo,
    ModeInfo,
    ModelInfo,
    OpenFolderInput,
    QualityInfo,
    SaveAudioCopyInput,
    SavedPath,
    SaveSettingsInput,
    SaveTextInput,
    Snapshot,
    StartInput,
    UsePathInput,
    WatchJobInput,
    validate_or_value_error,
)

FILE_TYPES = (
    "Video and audio files (" + ";".join(f"*{ext}" for ext in sorted(SUPPORTED_EXTENSIONS)) + ")",
    "All files (*.*)",
)
TEXT_FILE_TYPES = ("Text files (*.txt)", "All files (*.*)")
MODE_TRANSCRIBE = "transcribe"
MODE_AUDIO = "audio"

QUALITY_NOTES = {
    AudioQuality.BEST: "Largest MP3 files — keeps everything audible.",
    AudioQuality.STANDARD: "Good balance of size and fidelity.",
    AudioQuality.COMPACT: "Much smaller files; fine for speech.",
    AudioQuality.TINY: "Smallest files — speech only.",
}


class Window(Protocol):
    """The slice of a pywebview window this bridge drives.

    ``state`` is what the transport hub writes frames to; the dialog methods are
    the only other window features used here. Naming them keeps the bridge free
    of pywebview's concrete ``Window`` type and lets a stand-in window be
    attached in tests.
    """

    @property
    def state(self) -> object: ...

    def create_file_dialog(
        self,
        dialog_type: int = 10,
        directory: str = "",
        allow_multiple: bool = False,
        save_filename: str = "",
        file_types: Sequence[str] = (),
    ) -> Sequence[str] | None: ...


class Bridge(OrpcBridge):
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
        models: list[dict[str, object]],
        default_model: str,
        hub: SubscriptionHub,
        sink: WebviewEventSink,
    ) -> None:
        super().__init__(hub)
        self._manager = manager
        self._settings_store = settings_store
        self._saver = saver
        self._transcribe_use_case = transcribe_use_case
        self._export_use_case = export_use_case
        self._encoder = encoder
        self._copier = copier
        self._models = models
        self._default_model = default_model
        self._sink = sink  # app-level event sink — powers push_file / push_error
        self._window: Window | None = None
        self._current: FileInfo | None = None
        self._last_output = ""

    def attach_window(self, window: StateChannel) -> None:
        """Stores the main window and lets the hub push frames to it.

        Call once after ``webview.create_window(js_api=self)``. The parameter
        keeps the hub's narrower contract (it only writes to ``window.state``),
        so a stand-in window can be attached in tests; the cast names what a
        real caller always passes: pywebview's ``Window``, which also has
        ``create_file_dialog`` for the native dialogs.
        """
        self._window = cast("Window", window)
        super().attach_window(window)

    # ---------- public API ----------

    def bootstrap(self) -> dict[str, object]:
        mp3_ready = self._encoder.available
        payload = Bootstrap(
            models=[ModelInfo.model_validate(entry) for entry in self._models],
            default_model=self._default_model,
            settings=self._settings_store.load(),
            supported_extensions=sorted(SUPPORTED_EXTENSIONS),
            running=self._manager.is_running,
            modes=[
                ModeInfo(name=MODE_TRANSCRIBE, label="Transcribe"),
                ModeInfo(name=MODE_AUDIO, label="Audio only"),
            ],
            formats=[
                FormatInfo(
                    name=str(AudioFormat.WAV),
                    label="WAV — 16 kHz mono",
                    available=True,
                    note="Uncompressed — pick MP3 for a much smaller file",
                ),
                FormatInfo(
                    name=str(AudioFormat.MP3),
                    label="MP3",
                    available=mp3_ready,
                    note="Choose a quality below to control the file size"
                    if mp3_ready
                    else "Requires ffmpeg (winget install Gyan.FFmpeg); WAV is used without it",
                ),
            ],
            qualities=[
                QualityInfo(
                    name=str(quality),
                    label=f"{quality.value.capitalize()} — {quality.label}",
                    note=QUALITY_NOTES[quality],
                )
                for quality in AudioQuality
            ],
        )
        return payload.model_dump(by_alias=True)

    def choose_file(self) -> dict[str, object]:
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
        return info.model_dump(by_alias=True)

    def use_path(self, payload: dict[str, object] | None = None) -> dict[str, object]:
        """Path arriving from drag-and-drop or from outside the UI.

        Takes the procedure payload (``{"path": ...}``), which is what the
        TypeScript contract sends, and validates it here.
        """
        request = validate_or_value_error(UsePathInput, payload)
        info = self._file_info(Path(request.path))
        self._current = info
        return info.model_dump(by_alias=True)

    def start(self, payload: dict[str, object] | None = None) -> dict[str, object]:
        request = validate_or_value_error(StartInput, payload)
        if self._manager.is_running:
            raise ValueError("A job is already running")
        source = Path(request.path)
        if request.mode == MODE_AUDIO:
            return self._start_audio(source, request)
        return self._start_transcribe(source, request)

    def cancel(self) -> dict[str, object]:
        self._manager.cancel()
        return {"cancelling": True}

    def snapshot(self) -> dict[str, object]:
        state = self._manager.snapshot()
        payload = Snapshot(
            job_id=state.job_id,
            running=state.running,
            stage=str(state.stage),
            percent=round(state.percent, 1),
            message=state.message,
            language=state.language or "",
            segment_count=state.segment_count,
            duration=round(state.duration, 1),
            elapsed=state.elapsed,
            error=state.error,
            output_path=state.output_path,
        )
        return payload.model_dump(by_alias=True)

    def save_text(self, payload: dict[str, object] | None = None) -> dict[str, object]:
        request = validate_or_value_error(SaveTextInput, payload)
        transcript = self._manager.transcript
        target = request.path
        if not target:
            source = request.source or (self._current.path if self._current else None)
            source = source or "transcript"
            chosen = self._ask_save_path(
                suggested_text_filename(Path(str(source))),
                TEXT_FILE_TYPES,
                _parent_of(source),
            )
            if chosen is None:
                return {"cancelled": True}
            target = chosen
        saved = self._saver.save(transcript, Path(str(target)), timestamps=request.timestamps)
        return SavedPath(path=str(saved)).model_dump(by_alias=True)

    def save_audio_copy(self, payload: dict[str, object] | None = None) -> dict[str, object]:
        """Saves a copy of the audio file to a user-chosen location."""
        request = validate_or_value_error(SaveAudioCopyInput, payload)
        source_path = request.path or self._last_output or ""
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
        return SavedPath(path=str(copied)).model_dump(by_alias=True)

    def save_settings(self, payload: dict[str, object] | None = None) -> dict[str, object]:
        request = validate_or_value_error(SaveSettingsInput, payload)
        if request.quality is not None:
            try:
                AudioQuality(request.quality)
            except ValueError as error:
                raise ValueError("Unknown audio quality") from error
        values = request.model_dump(exclude_none=True)
        self._settings_store.save(values)
        return {"saved": True, "settings": self._settings_store.load()}

    def open_folder(self, payload: dict[str, object] | None = None) -> dict[str, object]:
        """Opens the folder holding a path, from the procedure payload."""
        request = validate_or_value_error(OpenFolderInput, payload)
        target = Path(request.path)
        folder = target if target.is_dir() else target.parent
        if not folder.exists():
            raise ValueError("Path does not exist")
        opener = getattr(os, "startfile", None)
        if opener is not None:
            opener(str(folder))
        else:
            subprocess.Popen(["xdg-open", str(folder)])
        return {"opened": str(folder)}

    def watch_job(self, payload: dict[str, object] | None = None) -> Descriptor:
        """Opens a streaming subscription for a job's real-time events.

        Returns the subscription descriptor (``{"$orpc": "subscription",
        "id": <sub_id>}``), which PywebviewLink converts into an AsyncIterator.
        The hub publishes every JobEvent whose job_id matches the requested one
        as a frame on that subscription's topic, and closes the topic when the
        job terminates.
        """
        request = validate_or_value_error(WatchJobInput, payload)
        return self.hub.open(topic=request.job_id)

    # ---------- private ----------

    def _start_transcribe(self, source: Path, request: StartInput) -> dict[str, object]:
        language = request.language or "auto"
        transcribe_request = TranscribeRequest(
            source=source,
            model_size=request.model_size or self._default_model,
            language=None if language == "auto" else language,
        )
        use_case = self._transcribe_use_case

        def runner(token: CancellationToken, listener: JobListener, job_id: str) -> None:
            use_case.run(transcribe_request, token, listener, job_id)

        self._last_output = ""
        return {"jobId": self._manager.start(runner), "mode": MODE_TRANSCRIBE}

    def _start_audio(self, source: Path, request: StartInput) -> dict[str, object]:
        try:
            audio_format = AudioFormat(request.format or AudioFormat.WAV)
        except ValueError as error:
            raise ValueError("Unknown audio format") from error
        try:
            quality = AudioQuality(request.quality or AudioQuality.STANDARD)
        except ValueError as error:
            raise ValueError("Unknown audio quality") from error
        if audio_format is AudioFormat.MP3 and not self._encoder.available:
            raise ValueError(
                "MP3 conversion requires ffmpeg. Choose WAV, or install ffmpeg "
                "(winget install Gyan.FFmpeg)."
            )
        if request.target:
            target = Path(request.target)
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

        export_request = ExportAudioRequest(
            source=source, target=target, audio_format=audio_format, quality=quality
        )
        use_case = self._export_use_case

        def runner(token: CancellationToken, listener: JobListener, job_id: str) -> None:
            use_case.run(export_request, token, listener, job_id)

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

    def _file_info(self, path: Path) -> FileInfo:
        if not path.exists() or not path.is_file():
            raise ValueError("File not found")
        if path.suffix.lower() not in SUPPORTED_EXTENSIONS:
            raise ValueError(f"Unsupported format: {path.suffix or '(no extension)'}")
        return FileInfo(
            path=str(path),
            name=path.name,
            size_mb=round(path.stat().st_size / (1024 * 1024), 2),
        )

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


def _first_path(result: object) -> str | None:
    """First path from a dialog result, which pywebview returns as a sequence.

    A bare string is accepted too: pywebview's backends have not always agreed
    on the shape, and treating one as a sequence would return its first
    character.
    """
    if isinstance(result, str):
        return result or None
    if isinstance(result, Sequence):
        for item in result:
            if isinstance(item, str) and item:
                return item
    return None
