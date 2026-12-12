"""Simple settings persisted as a JSON file between runs."""

from __future__ import annotations

import json
import os
from pathlib import Path
from typing import Any, Final

# 2 = تغيير الافتراضي إلى medium. الملفات القديمة بتترقّى تلقائيًا.
SETTINGS_VERSION: Final[int] = 2

DEFAULTS: Final[dict[str, Any]] = {
    "model_size": "medium",
    "language": "auto",
    "timestamps": False,
    "quality": "standard",
}


def default_settings_path() -> Path:
    if os.name == "nt":
        base = Path(os.environ.get("APPDATA", Path.home() / "AppData" / "Roaming"))
    else:
        base = Path(os.environ.get("XDG_CONFIG_HOME", Path.home() / ".config"))
    return base / "video-to-text" / "settings.json"


class JsonSettingsStore:
    def __init__(self, path: Path | None = None) -> None:
        self._path = path or default_settings_path()

    @property
    def path(self) -> Path:
        return self._path

    def load(self) -> dict[str, Any]:
        values = dict(DEFAULTS)
        try:
            raw = json.loads(self._path.read_text(encoding="utf-8"))
        except (OSError, ValueError):
            return values
        if isinstance(raw, dict):
            for key in DEFAULTS:
                if key in raw:
                    values[key] = raw[key]
            if raw.get("version") != SETTINGS_VERSION:
                # ملف من إصدار أقدم: الافتراضي الجديد يسري عليه، وباقي اختياراتها تفضل
                values["model_size"] = DEFAULTS["model_size"]
        return values

    def save(self, values: dict[str, Any]) -> None:
        payload: dict[str, Any] = {"version": SETTINGS_VERSION}
        payload.update({key: values.get(key, DEFAULTS[key]) for key in DEFAULTS})
        self._path.parent.mkdir(parents=True, exist_ok=True)
        self._path.write_text(json.dumps(payload, ensure_ascii=False, indent=2), encoding="utf-8")
