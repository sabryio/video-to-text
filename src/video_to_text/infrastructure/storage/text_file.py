"""Saves text to disk in an encoding Notepad on Windows can read."""

from __future__ import annotations

from pathlib import Path

# BOM في الأول + أسطر CRLF: أضمن طريقة لعرض العربي في Notepad القديم
ENCODING = "utf-8-sig"
NEWLINE = "\r\n"


class Utf8TextWriter:
    def write(self, target: Path, text: str) -> None:
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_text(text, encoding=ENCODING, newline=NEWLINE)
