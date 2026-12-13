"""The app bridge and event sink on top of the generic orpc_bridge transport.

A real pywebview window cannot run in this environment, so these tests drive
the same code path a window would: the hub writes frames into a stand-in
window's state object and the assertions read the envelopes back out of it.
What they pin down is the app's side of the contract — the namespaced
descriptor, the readiness handshake, the event-to-frame mapping, the terminal
frame, and the two drag-and-drop state keys.
"""

from __future__ import annotations

from pathlib import Path

import pytest

from orpc_bridge import SUB_DESCRIPTOR, SUB_DESCRIPTOR_KIND, SUB_ID_KEY, SubscriptionHub
from tests.test_orpc_bridge import RecordingWindow, envelope_frame
from video_to_text.application.models import EventKind, JobEvent
from video_to_text.domain.models import Stage
from video_to_text.presentation.app import build_bridge
from video_to_text.presentation.event_push import (
    STATE_ERROR_KEY,
    STATE_FILE_KEY,
    WebviewEventSink,
)
from video_to_text.presentation.schemas import FileInfo


def test_watch_job_returns_the_namespaced_descriptor() -> None:
    bridge, _sink, hub = build_bridge()

    descriptor = bridge.watch_job({"jobId": "job-7"})

    assert descriptor[SUB_DESCRIPTOR] == SUB_DESCRIPTOR_KIND
    assert isinstance(descriptor[SUB_ID_KEY], str)
    assert hub.topics() == ["job-7"]


def test_bridge_answers_the_handshake_for_an_unknown_subscription() -> None:
    bridge, _sink, _hub = build_bridge()

    assert bridge.sub_ready("not-a-subscription") == {
        "ready": False,
        "reason": "unknown-subscription",
    }
    assert bridge.sub_cancel("not-a-subscription") == {"cancelled": True}


def test_job_events_reach_the_window_as_ordered_frames() -> None:
    bridge, sink, hub = build_bridge()
    window = RecordingWindow()
    bridge.attach_window(window)

    descriptor = bridge.watch_job({"jobId": "job-7"})
    assert bridge.sub_ready(descriptor[SUB_ID_KEY]) == {"ready": True}

    sink.on_event(
        JobEvent(
            kind=EventKind.STAGE,
            job_id="job-7",
            stage=Stage.EXTRACTING,
            percent=12.34,
            message="Extracting",
        )
    )
    sink.on_event(JobEvent(kind=EventKind.CANCELLED, job_id="job-7"))

    envelopes = window.envelopes()
    assert [envelope["seq"] for envelope in envelopes] == [1, 2, 3]
    assert [envelope_frame(envelope) for envelope in envelopes] == [
        {
            "event": "message",
            "data": {
                "kind": "stage",
                "jobId": "job-7",
                "stage": "extracting",
                "percent": 12.3,
                "message": "Extracting",
            },
        },
        {"event": "message", "data": {"kind": "cancelled", "jobId": "job-7"}},
        {"event": "close"},
    ]
    # The terminal frame drops the subscription, so nothing is left behind.
    assert hub.subscription_count() == 0


def test_frames_published_before_readiness_are_held_until_the_handshake() -> None:
    bridge, sink, hub = build_bridge()
    window = RecordingWindow()
    bridge.attach_window(window)

    descriptor = bridge.watch_job({"jobId": "job-8"})
    sink.on_event(JobEvent(kind=EventKind.CANCELLED, job_id="job-8"))
    assert window.envelopes() == []

    assert bridge.sub_ready(descriptor[SUB_ID_KEY]) == {"ready": True}
    assert [envelope_frame(envelope)["event"] for envelope in window.envelopes()] == [
        "message",
        "close",
    ]
    assert hub.subscription_count() == 0


def test_drag_and_drop_pushes_use_their_own_state_keys() -> None:
    window = RecordingWindow()
    sink = WebviewEventSink(SubscriptionHub(window))

    sink.push_file(FileInfo(path="C:/media/talk.mp4", name="talk.mp4", size_mb=1.5))
    sink.push_error("Unsupported format: .exe")

    pushed = dict(window.state.assignments)
    assert pushed == {
        STATE_FILE_KEY: {"path": "C:/media/talk.mp4", "name": "talk.mp4", "sizeMb": 1.5},
        STATE_ERROR_KEY: "Unsupported format: .exe",
    }
    assert (STATE_FILE_KEY, STATE_ERROR_KEY) == ("vtt_file", "vtt_error")


def test_use_path_takes_the_payload_the_contract_sends(tmp_path: Path) -> None:
    bridge, _sink, _hub = build_bridge()
    media = tmp_path / "clip.mp4"
    media.write_bytes(b"\x00" * 1024)

    info = bridge.use_path({"path": str(media)})

    assert info == {"path": str(media), "name": "clip.mp4", "sizeMb": 0.0}


def test_use_path_rejects_an_unsupported_file_with_the_same_message(
    tmp_path: Path,
) -> None:
    bridge, _sink, _hub = build_bridge()
    other = tmp_path / "notes.exe"
    other.write_bytes(b"\x00")

    with pytest.raises(ValueError, match=r"^Unsupported format: \.exe$"):
        bridge.use_path({"path": str(other)})


def test_use_path_rejects_a_payload_without_a_path() -> None:
    bridge, _sink, _hub = build_bridge()

    with pytest.raises(ValueError, match="path"):
        bridge.use_path({"nope": 1})


def test_open_folder_validates_the_payload_before_touching_the_shell(
    tmp_path: Path,
) -> None:
    bridge, _sink, _hub = build_bridge()

    with pytest.raises(ValueError, match=r"^Path does not exist$"):
        bridge.open_folder({"path": str(tmp_path / "gone" / "deeper")})
    with pytest.raises(ValueError, match="path"):
        bridge.open_folder({})


def test_save_settings_accepts_each_quality_by_its_wire_value(monkeypatch, tmp_path: Path) -> None:
    monkeypatch.setenv("APPDATA", str(tmp_path))
    bridge, _sink, _hub = build_bridge()

    for quality in ("best", "standard", "compact", "tiny"):
        result = bridge.save_settings({"quality": quality})

        assert result == {"saved": True, "settings": result["settings"]}
        assert result["settings"]["quality"] == quality


def test_save_settings_rejects_an_unknown_quality(monkeypatch, tmp_path: Path) -> None:
    monkeypatch.setenv("APPDATA", str(tmp_path))
    bridge, _sink, _hub = build_bridge()

    with pytest.raises(ValueError, match="^Unknown audio quality$"):
        bridge.save_settings({"quality": "extreme"})
