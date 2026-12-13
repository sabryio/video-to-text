"""Shared input file validation."""

from __future__ import annotations

from pathlib import Path

from video_to_text.domain.errors import MediaNotFoundError, UnsupportedMediaError
from video_to_text.domain.models import SUPPORTED_EXTENSIONS


def validate_source(source: Path) -> None:
    if source.suffix.lower() not in SUPPORTED_EXTENSIONS:
        raise UnsupportedMediaError(f"Unsupported file format: {source.suffix or '(no extension)'}")
    if not source.exists() or not source.is_file():
        raise MediaNotFoundError(f"File not found: {source.name}")
    if source.stat().st_size == 0:
        raise MediaNotFoundError("File is empty (zero bytes)")
