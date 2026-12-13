from __future__ import annotations

from pathlib import Path

import pytest

from video_to_text.application.naming import suggested_text_filename
from video_to_text.application.save_text import SaveTextUseCase
from video_to_text.domain.errors import DomainError
from video_to_text.domain.models import Segment, Transcript
from video_to_text.infrastructure.storage.settings import DEFAULTS, JsonSettingsStore
from video_to_text.infrastructure.storage.text_file import Utf8TextWriter


def test_suggested_name_is_windows_safe() -> None:
    assert suggested_text_filename(Path("C:/x/محاضرة:1?.mp4")) == "محاضرة_1.txt"
    assert suggested_text_filename(Path("clip.mov")) == "clip.txt"
    assert suggested_text_filename(Path(".hidden")) == "hidden.txt"


def test_writer_uses_bom_and_crlf(tmp_path: Path) -> None:
    target = tmp_path / "out.txt"
    Utf8TextWriter().write(target, "سطر\nتاني")
    raw = target.read_bytes()
    assert raw.startswith(b"\xef\xbb\xbf")
    assert b"\r\n" in raw
    assert "سطر" in raw.decode("utf-8-sig")


def test_save_use_case_writes_text(tmp_path: Path) -> None:
    transcript = Transcript(segments=(Segment(0, 0.0, 1.0, "أهلاً"),))
    target = tmp_path / "t.txt"
    SaveTextUseCase(Utf8TextWriter()).save(transcript, target)
    assert target.read_text(encoding="utf-8-sig").strip() == "أهلاً"


def test_save_use_case_refuses_empty(tmp_path: Path) -> None:
    with pytest.raises(DomainError):
        SaveTextUseCase(Utf8TextWriter()).save(Transcript(), tmp_path / "t.txt")


def test_settings_roundtrip_and_defaults(tmp_path: Path) -> None:
    store = JsonSettingsStore(tmp_path / "settings.json")
    assert store.load() == DEFAULTS
    store.save({"model_size": "medium", "language": "ar", "timestamps": True})
    assert store.load() == {
        "model_size": "medium",
        "language": "ar",
        "timestamps": True,
        "quality": "standard",
    }


def test_saved_quality_survives_a_reload(tmp_path: Path) -> None:
    store = JsonSettingsStore(tmp_path / "settings.json")
    store.save({"quality": "compact"})
    assert store.load()["quality"] == "compact"


def test_settings_ignore_broken_file(tmp_path: Path) -> None:
    path = tmp_path / "settings.json"
    path.write_text("{not json", encoding="utf-8")
    assert JsonSettingsStore(path).load() == DEFAULTS


def test_old_settings_file_gets_the_new_default_model(tmp_path: Path) -> None:
    path = tmp_path / "settings.json"
    path.write_text(
        '{"model_size": "small", "language": "ar", "timestamps": true}', encoding="utf-8"
    )
    loaded = JsonSettingsStore(path).load()
    assert loaded["model_size"] == "medium"
    assert loaded["language"] == "ar"
    assert loaded["timestamps"] is True


def test_explicit_model_choice_survives_a_reload(tmp_path: Path) -> None:
    store = JsonSettingsStore(tmp_path / "settings.json")
    store.save({"model_size": "large-v3", "language": "ar", "timestamps": False})
    assert store.load()["model_size"] == "large-v3"
