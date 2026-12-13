"""Temporary workspace for the intermediate audio file."""

from __future__ import annotations

import re
import shutil
import tempfile
from pathlib import Path

_SAFE = re.compile(r"[^0-9A-Za-z_-]+")


class TempDirWorkspace:
    """Temporary directory created on demand and deleted after use."""

    def __init__(self, root: Path | None = None) -> None:
        self._root = Path(
            tempfile.mkdtemp(prefix="video-to-text-", dir=str(root) if root else None)
        )

    @property
    def root(self) -> Path:
        return self._root

    def audio_path(self, stem: str) -> Path:
        safe = _SAFE.sub("_", stem).strip("_")[:40] or "audio"
        return self._root / f"{safe}.wav"

    def cleanup(self) -> None:
        shutil.rmtree(self._root, ignore_errors=True)
