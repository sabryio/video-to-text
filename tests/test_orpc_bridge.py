"""Tests for the reusable `orpc_bridge` package (the generic transport)."""

from __future__ import annotations

import inspect
import threading
import time
from collections.abc import Callable, Iterator
from typing import cast

import pytest

from orpc_bridge import (
    FRAME_STATE_KEY,
    SUB_DESCRIPTOR,
    SUB_DESCRIPTOR_KIND,
    SUB_ID_KEY,
    Bridge,
    Descriptor,
    Envelope,
    Frame,
    SubscriptionHub,
    push_state,
)


def envelope_frame(envelope: Envelope) -> Frame:
    """The frame inside an envelope.

    The state channel carries plain JSON objects, so the frame is one of the
    envelope's values and has to be named as a frame again here.
    """
    return cast("Frame", envelope["frame"])


# ---------------------------------------------------------------------------
# Fakes
# ---------------------------------------------------------------------------


class RecordingWindow:
    """Stands in for a pywebview window: records every state assignment."""

    class _State:
        def __init__(self) -> None:
            self.assignments: list[tuple[str, object]] = []

        def __setattr__(self, key: str, value: object) -> None:
            if key != "assignments":
                self.assignments.append((key, value))
            object.__setattr__(self, key, value)

    def __init__(self) -> None:
        self.state = RecordingWindow._State()

    def frames(self, sub_id: str | None = None) -> list[Frame]:
        return [
            envelope_frame(envelope)
            for envelope in self.envelopes()
            if sub_id is None or envelope["id"] == sub_id
        ]

    def envelopes(self) -> list[Envelope]:
        return [
            cast("Envelope", value)
            for key, value in self.state.assignments
            if key == FRAME_STATE_KEY
        ]


class DeadWindow:
    """A window whose state proxy refuses every write."""

    class _State:
        def __setattr__(self, key: str, value: object) -> None:
            raise RuntimeError("window is gone")

    def __init__(self) -> None:
        self.state = DeadWindow._State()


@pytest.fixture
def window() -> RecordingWindow:
    return RecordingWindow()


@pytest.fixture
def hub(window: RecordingWindow) -> SubscriptionHub:
    return SubscriptionHub(window)


def wait_for(predicate: Callable[[], bool], timeout: float = 2.0) -> bool:
    """Polls until predicate() is true. Returns the final result."""
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        if predicate():
            return True
        time.sleep(0.01)
    return predicate()


# ---------------------------------------------------------------------------
# Frame delivery
# ---------------------------------------------------------------------------


def test_open_returns_descriptor_and_tracks_topic(hub: SubscriptionHub) -> None:
    descriptor = hub.open(topic="job-1")
    assert descriptor == {SUB_DESCRIPTOR: SUB_DESCRIPTOR_KIND, SUB_ID_KEY: descriptor[SUB_ID_KEY]}
    assert hub.topics() == ["job-1"]
    hub.cancel(descriptor[SUB_ID_KEY])
    assert hub.topics() == []


def test_publish_delivers_message_frame_for_ready_subscription(
    hub: SubscriptionHub, window: RecordingWindow
) -> None:
    descriptor = hub.open(topic="job-2")
    hub.mark_ready(descriptor[SUB_ID_KEY])
    hub.publish("job-2", {"value": 1})

    assert window.frames() == [{"event": "message", "data": {"value": 1}}]


def test_frames_published_before_readiness_are_queued_then_flushed(
    hub: SubscriptionHub, window: RecordingWindow
) -> None:
    """The consumer installs its handler only after the call returns.

    A frame written to the window before that is written to nobody, so the hub
    has to hold it until the link confirms readiness.
    """
    descriptor = hub.open(topic="job-3")
    sub_id = descriptor[SUB_ID_KEY]

    hub.publish("job-3", 1)
    hub.publish("job-3", 2)
    assert window.envelopes() == []
    assert hub.pending_frames(sub_id) == 2

    assert hub.mark_ready(sub_id) == {"ready": True}
    assert window.frames() == [
        {"event": "message", "data": 1},
        {"event": "message", "data": 2},
    ]
    assert hub.pending_frames(sub_id) == 0


def test_identical_consecutive_frames_both_reach_the_window(
    hub: SubscriptionHub, window: RecordingWindow
) -> None:
    """pywebview skips a state write whose value equals the current one."""
    descriptor = hub.open(topic="job-4")
    hub.mark_ready(descriptor[SUB_ID_KEY])

    hub.publish("job-4", 7)
    hub.publish("job-4", 7)

    assert window.frames() == [
        {"event": "message", "data": 7},
        {"event": "message", "data": 7},
    ]


def test_identical_frames_survive_pywebview_state_deduplication(
    window: RecordingWindow,
) -> None:
    """Regression: real pywebview `State` drops repeated equal assignments."""
    pytest.importorskip("webview")
    from webview.state import State

    class Events:
        class loaded:
            @staticmethod
            def is_set() -> bool:
                return True

    class JsWindow:
        def __init__(self) -> None:
            self.events = Events()
            self.scripts: list[str] = []

        def run_js(self, script: str) -> None:
            self.scripts.append(script)

    js_window = JsWindow()
    state = State(js_window)
    hub = SubscriptionHub(type("W", (), {"state": state})())
    descriptor = hub.open(topic="job-5")
    hub.mark_ready(descriptor[SUB_ID_KEY])

    hub.publish("job-5", {"tick": 1})
    hub.publish("job-5", {"tick": 1})

    assert len(js_window.scripts) == 2


def test_every_envelope_carries_a_monotonic_sequence_number(
    hub: SubscriptionHub, window: RecordingWindow
) -> None:
    descriptor = hub.open(topic="job-6")
    hub.mark_ready(descriptor[SUB_ID_KEY])
    hub.publish("job-6", "a")
    hub.publish("job-6", "a")

    seqs = [envelope["seq"] for envelope in window.envelopes()]
    assert seqs == [1, 2]


def test_frames_for_a_second_subscriber_survive_a_late_handshake(
    hub: SubscriptionHub, window: RecordingWindow
) -> None:
    """A topic may have several subscribers with different readiness times."""
    first = hub.open(topic="job-7")[SUB_ID_KEY]
    second = hub.open(topic="job-7")[SUB_ID_KEY]
    hub.mark_ready(first)

    hub.publish("job-7", "hello")
    assert window.frames(first) == [{"event": "message", "data": "hello"}]

    hub.mark_ready(second)
    assert window.frames(second) == [{"event": "message", "data": "hello"}]


def test_frames_published_before_the_window_is_attached_are_flushed_on_attach(
    window: RecordingWindow,
) -> None:
    hub = SubscriptionHub()
    descriptor = hub.open(topic="job-8")
    hub.mark_ready(descriptor[SUB_ID_KEY])
    hub.publish("job-8", "early")
    assert window.envelopes() == []

    hub.attach(window)
    assert window.frames() == [{"event": "message", "data": "early"}]


def test_pending_queue_is_bounded(window: RecordingWindow) -> None:
    hub = SubscriptionHub(window, max_pending=2)
    descriptor = hub.open(topic="job-9")
    sub_id = descriptor[SUB_ID_KEY]

    for value in range(5):
        hub.publish("job-9", value)

    assert hub.is_active(sub_id) is False
    assert hub.topics() == []


def test_undeliverable_frame_drops_the_subscription() -> None:
    hub = SubscriptionHub(DeadWindow())
    descriptor = hub.open(topic="job-10")
    hub.mark_ready(descriptor[SUB_ID_KEY])

    hub.publish("job-10", 1)

    assert hub.topics() == []


def test_push_state_reports_success_and_failure(window: RecordingWindow) -> None:
    assert push_state(window, "counter", 3) is True
    assert window.state.assignments == [("counter", 3)]
    assert push_state(None, "counter", 3) is False
    assert push_state(DeadWindow(), "counter", 3) is False


def test_hub_push_writes_plain_state_key(hub: SubscriptionHub, window: RecordingWindow) -> None:
    assert hub.push("server_time", "12:00:00 UTC") is True
    assert window.state.assignments == [("server_time", "12:00:00 UTC")]


# ---------------------------------------------------------------------------
# Readiness, cancellation and terminal frames
# ---------------------------------------------------------------------------


def test_wait_ready_blocks_until_mark_ready(hub: SubscriptionHub) -> None:
    descriptor = hub.open(topic="job-11")
    assert hub.wait_ready("job-11", timeout=0.05) is False

    hub.mark_ready(descriptor[SUB_ID_KEY])
    assert hub.wait_ready("job-11", timeout=0.05) is True


def test_wait_ready_returns_false_after_cancel(hub: SubscriptionHub) -> None:
    descriptor = hub.open(topic="job-12")
    hub.cancel(descriptor[SUB_ID_KEY])
    assert hub.wait_ready("job-12", timeout=0.05) is False


def test_mark_ready_rejects_an_unknown_subscription(hub: SubscriptionHub) -> None:
    """Acknowledging a dead subscription leaves the JS iterator waiting."""
    assert hub.mark_ready("no-such-subscription") == {
        "ready": False,
        "reason": "unknown-subscription",
    }


def test_mark_ready_after_close_flushes_data_before_the_terminal_frame(
    hub: SubscriptionHub, window: RecordingWindow
) -> None:
    """oRPC's contract: every data frame, then exactly one terminal frame."""
    descriptor = hub.open(topic="job-13")
    sub_id = descriptor[SUB_ID_KEY]
    hub.publish("job-13", 1)
    hub.close("job-13")

    assert hub.mark_ready(sub_id) == {"ready": True}
    assert window.frames() == [
        {"event": "message", "data": 1},
        {"event": "close"},
    ]
    # The stream is over: nothing is registered, and a second ack is refused.
    assert hub.topics() == []
    assert hub.mark_ready(sub_id) == {"ready": False, "reason": "unknown-subscription"}


def test_unknown_subscription_is_never_acknowledged(hub: SubscriptionHub) -> None:
    assert hub.mark_ready("never-existed") == {
        "ready": False,
        "reason": "unknown-subscription",
    }


def test_cancelled_subscription_is_not_acknowledged(hub: SubscriptionHub) -> None:
    descriptor = hub.open(topic="job-13b")
    hub.cancel(descriptor[SUB_ID_KEY])
    assert hub.mark_ready(descriptor[SUB_ID_KEY]) == {
        "ready": False,
        "reason": "unknown-subscription",
    }


def test_no_frame_is_written_after_a_terminal_frame(
    hub: SubscriptionHub, window: RecordingWindow
) -> None:
    descriptor = hub.open(topic="job-13c")
    hub.mark_ready(descriptor[SUB_ID_KEY])
    hub.close("job-13c")
    hub.publish("job-13c", "late")

    assert window.frames() == [{"event": "close"}]


def test_failure_ends_the_stream_with_error_and_no_close(
    hub: SubscriptionHub, window: RecordingWindow
) -> None:
    descriptor = hub.open(topic="job-13d")
    hub.mark_ready(descriptor[SUB_ID_KEY])
    hub.fail("job-13d", "kaput")
    hub.close("job-13d")

    assert window.frames() == [{"event": "error", "data": "kaput"}]


def test_an_unserialisable_value_fails_the_stream_instead_of_stalling(
    hub: SubscriptionHub, window: RecordingWindow
) -> None:
    descriptor = hub.open(topic="job-13e")
    hub.mark_ready(descriptor[SUB_ID_KEY])

    hub.publish("job-13e", object())

    frames = window.frames()
    assert len(frames) == 1
    assert frames[0]["event"] == "error"
    assert "not JSON-serialisable" in str(frames[0]["data"])
    assert hub.topics() == []


def test_close_delivers_terminal_frame_and_drops_subscription(
    hub: SubscriptionHub, window: RecordingWindow
) -> None:
    descriptor = hub.open(topic="job-14")
    hub.mark_ready(descriptor[SUB_ID_KEY])
    hub.close("job-14")

    assert window.frames() == [{"event": "close"}]
    assert hub.topics() == []
    assert hub.cancel(descriptor[SUB_ID_KEY]) == {"cancelled": True}


def test_fail_delivers_error_frame_and_drops_subscription(
    hub: SubscriptionHub, window: RecordingWindow
) -> None:
    descriptor = hub.open(topic="job-15")
    hub.mark_ready(descriptor[SUB_ID_KEY])
    hub.fail("job-15", "boom")

    assert window.frames() == [{"event": "error", "data": "boom"}]
    assert hub.topics() == []


def test_cancelled_subscription_receives_no_frames(
    hub: SubscriptionHub, window: RecordingWindow
) -> None:
    descriptor = hub.open(topic="job-16")
    hub.mark_ready(descriptor[SUB_ID_KEY])
    hub.cancel(descriptor[SUB_ID_KEY])
    hub.publish("job-16", 1)
    assert window.envelopes() == []


def test_wait_ready_releases_a_blocked_worker_on_cancel(hub: SubscriptionHub) -> None:
    descriptor = hub.open(topic="job-17")
    result: dict[str, object] = {}

    def worker() -> None:
        started = time.monotonic()
        result["ready"] = hub.wait_ready("job-17", timeout=5.0)
        result["elapsed"] = time.monotonic() - started

    thread = threading.Thread(target=worker)
    thread.start()
    time.sleep(0.1)
    hub.cancel(descriptor[SUB_ID_KEY])
    thread.join(timeout=2.0)

    assert result == {"ready": False, "elapsed": pytest.approx(0.1, abs=0.2)}


# ---------------------------------------------------------------------------
# Bridge: procedures
# ---------------------------------------------------------------------------


def test_bridge_register_exposes_a_bound_method_with_the_payload_parameter() -> None:
    bridge = Bridge()
    bridge.register("add", lambda payload: {"sum": payload["a"] + payload["b"]})

    method = bridge.add
    assert inspect.ismethod(method)
    assert inspect.getfullargspec(method).args == ["_self", "payload"]
    assert method({"a": 1, "b": 2}) == {"sum": 3}
    assert bridge.names() == ["add"]


def test_bridge_procedure_decorator_returns_the_original_function() -> None:
    bridge = Bridge()

    @bridge.procedure
    def ping(payload: object = None) -> str:
        return "pong"

    assert ping() == "pong"
    assert bridge.ping() == "pong"
    assert bridge.names() == ["ping"]


def test_bridge_procedure_accepts_an_explicit_name() -> None:
    bridge = Bridge()

    @bridge.procedure(name="renamed")
    def original(payload: object = None) -> str:
        return "ok"

    assert bridge.names() == ["renamed"]
    assert bridge.renamed() == "ok"


def test_bridge_keeps_plumbing_out_of_the_javascript_surface() -> None:
    """pywebview exposes every public callable; plumbing is Python-only."""
    bridge = Bridge()
    for name in ("register", "procedure", "stream", "names", "attach_window", "push"):
        assert getattr(getattr(bridge, name), "_serializable", True) is False, name
    for name in ("sub_ready", "sub_cancel"):
        assert getattr(getattr(bridge, name), "_serializable", True) is True, name


def test_bridge_hub_is_not_walked_by_pywebview() -> None:
    bridge = Bridge()
    assert getattr(bridge.hub, "_serializable", True) is False


def test_bridge_accepts_a_shared_hub(window: RecordingWindow) -> None:
    hub = SubscriptionHub(window)
    bridge = Bridge(hub)
    assert bridge.hub is hub
    bridge.sub_ready("nope")
    assert hub.topics() == []


# ---------------------------------------------------------------------------
# Bridge: streams
# ---------------------------------------------------------------------------


def test_bridge_stream_publishes_values_then_closes(
    window: RecordingWindow,
) -> None:
    bridge = Bridge(SubscriptionHub(window))

    @bridge.stream
    def counter(payload: object = None) -> Iterator[int]:
        yield from range(3)

    descriptor = cast("Descriptor", bridge.counter())
    sub_id = descriptor[SUB_ID_KEY]
    assert bridge.sub_ready(sub_id) == {"ready": True}

    assert wait_for(lambda: window.frames()[-1:] == [{"event": "close"}])
    assert window.frames() == [
        {"event": "message", "data": 0},
        {"event": "message", "data": 1},
        {"event": "message", "data": 2},
        {"event": "close"},
    ]


def test_bridge_stream_passes_the_payload_to_the_generator(
    window: RecordingWindow,
) -> None:
    bridge = Bridge(SubscriptionHub(window))

    @bridge.stream
    def echo(payload: dict[str, object] | None = None) -> Iterator[object]:
        yield (payload or {})["text"]

    descriptor = cast("Descriptor", bridge.echo({"text": "hello"}))
    bridge.sub_ready(descriptor[SUB_ID_KEY])

    expected = [{"event": "message", "data": "hello"}, {"event": "close"}]
    assert wait_for(lambda: window.frames() == expected)


def test_bridge_stream_reports_a_generator_failure_as_an_error_frame(
    window: RecordingWindow,
) -> None:
    bridge = Bridge(SubscriptionHub(window))

    @bridge.stream
    def broken(payload: object = None) -> Iterator[int]:
        yield 1
        raise RuntimeError("generator exploded")

    descriptor = cast("Descriptor", bridge.broken())
    bridge.sub_ready(descriptor[SUB_ID_KEY])

    failure = [{"event": "error", "data": "generator exploded"}]
    assert wait_for(lambda: window.frames()[-1:] == failure)


def test_bridge_stream_reports_a_failure_raised_before_the_first_value(
    window: RecordingWindow,
) -> None:
    bridge = Bridge(SubscriptionHub(window))

    @bridge.stream
    def broken(payload: object = None) -> Iterator[int]:
        raise ValueError("no source")
        yield 1  # pragma: no cover - makes this a generator function

    descriptor = cast("Descriptor", bridge.broken())
    bridge.sub_ready(descriptor[SUB_ID_KEY])

    assert wait_for(lambda: window.frames() == [{"event": "error", "data": "no source"}])


def test_bridge_stream_stops_when_the_consumer_cancels(
    window: RecordingWindow,
) -> None:
    bridge = Bridge(SubscriptionHub(window))
    produced: list[int] = []

    @bridge.stream
    def forever(payload: object = None) -> Iterator[int]:
        value = 0
        while True:
            produced.append(value)
            yield value
            value += 1
            time.sleep(0.01)

    descriptor = cast("Descriptor", bridge.forever())
    sub_id = descriptor[SUB_ID_KEY]
    bridge.sub_ready(sub_id)
    assert wait_for(lambda: len(produced) > 2)

    bridge.sub_cancel(sub_id)
    time.sleep(0.1)
    settled = len(produced)
    time.sleep(0.3)

    assert len(produced) == settled
    assert bridge.hub.topics() == []


def test_bridge_stream_drops_the_subscription_when_readiness_never_arrives(
    window: RecordingWindow,
) -> None:
    bridge = Bridge(SubscriptionHub(window, ready_timeout=0.05))
    started = threading.Event()

    @bridge.stream
    def never_consumed(payload: object = None) -> Iterator[int]:
        started.set()
        yield 1

    bridge.never_consumed()

    assert wait_for(lambda: bridge.hub.topics() == [])
    assert started.is_set() is False
    assert window.envelopes() == []


def exposed_names(obj: object) -> set[str]:
    """Replicates pywebview's `get_functions` filter (util.py, inject_pywebview)."""
    names = set()
    for name in dir(obj):
        if name.startswith("_"):
            continue
        attr = getattr(obj, name)
        if not getattr(attr, "_serializable", True):
            continue
        if inspect.ismethod(attr) or inspect.isfunction(attr):
            names.add(name)
    return names


def test_bridge_exposes_only_procedures_and_the_protocol_handlers() -> None:
    bridge = Bridge()

    @bridge.procedure
    def add(payload: object = None) -> dict[str, object]:
        return {"sum": 1}

    @bridge.stream
    def ticks(payload: object = None) -> Iterator[int]:
        yield 1

    assert exposed_names(bridge) == {"add", "ticks", "sub_ready", "sub_cancel"}


def test_subclass_bridge_exposes_its_own_methods_too() -> None:
    class Api(Bridge):
        def get_message(self) -> dict:
            return {"message": "hi"}

        def _private(self) -> None:  # pywebview never exposes these
            pass

    api = Api()
    assert exposed_names(api) == {"get_message", "sub_ready", "sub_cancel"}
