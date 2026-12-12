"""Composition root: wires all layers together and launches the window."""

from __future__ import annotations

import logging
from collections.abc import Callable
from pathlib import Path

import webview
from webview.dom import DOMEventHandler

from orpc_bridge import SubscriptionHub
from video_to_text.application.extract_audio import ExtractAudioUseCase
from video_to_text.application.job_manager import JobManager
from video_to_text.application.save_text import SaveTextUseCase
from video_to_text.application.use_case import TranscribeUseCase
from video_to_text.infrastructure.audio.chain import FallbackAudioExtractor
from video_to_text.infrastructure.audio.ffmpeg import FfmpegAudioExtractor
from video_to_text.infrastructure.audio.mp3_encoder import FfmpegMp3Encoder
from video_to_text.infrastructure.audio.pyav_extractor import PyAvAudioExtractor
from video_to_text.infrastructure.storage.file_copy import ShutilFileCopier
from video_to_text.infrastructure.storage.settings import JsonSettingsStore
from video_to_text.infrastructure.storage.text_file import Utf8TextWriter
from video_to_text.infrastructure.storage.workspace import TempDirWorkspace
from video_to_text.infrastructure.transcription.catalog import DEFAULT_MODEL, MODEL_CATALOG
from video_to_text.infrastructure.transcription.faster_whisper_engine import (
    FasterWhisperFactory,
)

from .bridge import Bridge
from .event_push import WebviewEventSink

UI_DIR = Path(__file__).resolve().parent / "ui"
TITLE = "Video & Audio to Text"


def build_bridge() -> tuple[Bridge, WebviewEventSink, SubscriptionHub]:
    """Wires all layers into a single bridge."""
    store = JsonSettingsStore()
    hub = SubscriptionHub()
    sink = WebviewEventSink(hub)
    extractor = FallbackAudioExtractor([FfmpegAudioExtractor(), PyAvAudioExtractor()])
    encoder = FfmpegMp3Encoder()
    copier = ShutilFileCopier()
    transcribe = TranscribeUseCase(
        extractor=extractor,
        transcriber_factory=FasterWhisperFactory(),
        workspace_factory=TempDirWorkspace,
    )
    export_audio = ExtractAudioUseCase(
        extractor=extractor,
        encoder=encoder,
        copier=copier,
        workspace_factory=TempDirWorkspace,
    )
    manager = JobManager(sink)
    models: list[dict[str, object]] = [
        {"name": name, "sizeMb": size, "hint": hint} for name, (size, hint) in MODEL_CATALOG.items()
    ]
    bridge = Bridge(
        manager=manager,
        settings_store=store,
        saver=SaveTextUseCase(Utf8TextWriter()),
        transcribe_use_case=transcribe,
        export_use_case=export_audio,
        encoder=encoder,
        copier=copier,
        models=models,
        default_model=DEFAULT_MODEL,
        hub=hub,
        sink=sink,
    )
    return bridge, sink, hub


def main() -> None:
    logging.basicConfig(level=logging.INFO, format="%(levelname)s %(name)s: %(message)s")
    bridge, _sink, _hub = build_bridge()
    window = webview.create_window(
        title=TITLE,
        url=str(UI_DIR / "index.html"),
        js_api=bridge,
        width=1040,
        height=780,
        min_size=(880, 620),
        maximized=True,
        background_color="#f3f3f3",
        text_select=True,
    )
    if window is None:
        raise SystemExit("Failed to create window")
    # Attaches the window to the bridge and, through it, to the subscription
    # hub: Bridge.attach_window comes from orpc_bridge and pushes frames.
    bridge.attach_window(window)
    window.events.loaded += _wire_drop(window, bridge)
    webview.start(debug=False, private_mode=False)


def _wire_drop(window: webview.Window, bridge: Bridge) -> Callable[[], None]:
    """Wires drag-and-drop via pywebview's DOM API (delivers the real file path)."""

    def wire() -> None:
        try:
            element = window.dom.get_element("#dropzone")
            if element is None:
                return

            def on_drop(event: dict[str, object]) -> None:
                # The drop event is the page's DataTransfer as plain JSON, so
                # every hop is narrowed rather than assumed.
                transfer = event.get("dataTransfer")
                if not isinstance(transfer, dict):
                    return
                files = transfer.get("files")
                if not isinstance(files, list):
                    return
                for item in files:
                    if not isinstance(item, dict):
                        continue
                    path = item.get("pywebviewFullPath")
                    if isinstance(path, str) and path:
                        bridge.push_file(path)
                        return

            element.on("drop", DOMEventHandler(on_drop, prevent_default=True))
        except Exception:
            logging.getLogger(__name__).debug("Failed to wire drag-and-drop", exc_info=True)

    return wire
