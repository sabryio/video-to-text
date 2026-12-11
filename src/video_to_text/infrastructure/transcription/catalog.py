"""Whisper model sizes and approximate download sizes, for display in the UI."""

from __future__ import annotations

from typing import Final

# Approximate first-download size (MB) and a short description
MODEL_CATALOG: Final[dict[str, tuple[int, str]]] = {
    "tiny": (75, "Fastest, lower accuracy"),
    "base": (145, "Fast, moderate accuracy"),
    "small": (484, "Balanced speed and accuracy"),
    "medium": (1_530, "Default: higher accuracy, much slower"),
    "large-v3": (3_090, "Best accuracy, slowest"),
}
DEFAULT_MODEL: Final[str] = "medium"
