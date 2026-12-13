"""Output text file naming."""

from __future__ import annotations

import re
from pathlib import Path

_FORBIDDEN = re.compile(r'[\\/:*?"<>|\x00-\x1f]+')


def suggested_text_filename(source: Path) -> str:
    """txt filename derived from the original file name, safe on Windows."""
    stem = _FORBIDDEN.sub("_", source.stem).strip(" ._")
    return f"{stem or 'transcript'}.txt"
