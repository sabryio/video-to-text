"""File copy utility."""

from __future__ import annotations

import shutil
from pathlib import Path


class ShutilFileCopier:
    def copy(self, source: Path, target: Path) -> Path:
        target.parent.mkdir(parents=True, exist_ok=True)
        shutil.copy2(source, target)
        return target
