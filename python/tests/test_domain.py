from __future__ import annotations

import pytest

from video_to_text.domain.models import (
    SUPPORTED_EXTENSIONS,
    Segment,
    Stage,
    Transcript,
    format_clock,
)


def test_format_clock_under_and_over_an_hour() -> None:
    assert format_clock(0) == "00:00"
    assert format_clock(65.4) == "01:05"
    assert format_clock(3_725) == "01:02:05"
    assert format_clock(-5) == "00:00"


def test_segment_rejects_reversed_range() -> None:
    with pytest.raises(ValueError):
        Segment(index=0, start=5.0, end=4.0, text="x")


def test_segment_timestamp_is_readable() -> None:
    segment = Segment(index=0, start=62.0, end=75.0, text="أهلاً")
    assert segment.timestamp == "01:02 - 01:15"


def test_transcript_appends_and_renders() -> None:
    transcript = Transcript(duration=120.0, language="ar")
    transcript = transcript.append(Segment(0, 0.0, 2.0, "السلام عليكم"))
    transcript = transcript.append(Segment(1, 2.0, 4.0, "إزيك"))
    assert transcript.text == "السلام عليكم\nإزيك"
    assert transcript.as_text() == transcript.text
    assert (
        transcript.as_text(timestamps=True) == "[00:00 - 00:02] السلام عليكم\n[00:02 - 00:04] إزيك"
    )
    assert transcript.is_empty is False


def test_empty_transcript_is_empty() -> None:
    transcript = Transcript(segments=(Segment(0, 0.0, 1.0, "   "),))
    assert transcript.is_empty is True
    assert transcript.as_text() == ""


def test_stage_values_are_stable_for_the_ui() -> None:
    assert Stage.TRANSCRIBING == "transcribing"
    assert {".mp4", ".mp3"} <= SUPPORTED_EXTENSIONS
