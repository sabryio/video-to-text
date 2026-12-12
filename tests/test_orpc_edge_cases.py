"""Edge cases for the reusable `orpc_bridge` package.

Every test here names the case it pins: either a defect that was fixed (the
test fails on the code before the fix) or behaviour that is deliberately the
way it is, with the reason in the docstring.
"""

from __future__ import annotations

import threading
import time
from collections.abc import Iterator
from datetime import UTC, datetime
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
    SubscriptionHub,
    is_descriptor,
    push_state,
)
from tests.test_orpc_bridge import DeadWindow, RecordingWindow, envelope_frame, wait_for

# ---------------------------------------------------------------------------
# Fakes
# ---------------------------------------------------------------------------


@pytest.fixture
def window() -> RecordingWindow:
    return RecordingWindow()


@pytest.fixture
def hub(window: RecordingWindow) -> SubscriptionHub:
    return SubscriptionHub(window)


def ready_hub(window: RecordingWindow) -> tuple[SubscriptionHub, str]:
    hub = SubscriptionHub(window)
    sub_id = hub.open(topic="job")[SUB_ID_KEY]
    hub.mark_ready(sub_id)
    return hub, sub_id


# ---------------------------------------------------------------------------
# Procedure path: values that cannot cross the bridge
# ---------------------------------------------------------------------------


class _Cycle:
    """A dict that contains itself."""


CYCLE: dict[str, object] = {}
CYCLE["self"] = CYCLE

UNDECODABLE_VALUES = [
    pytest.param({"x": float("nan")}, id="nan"),
    pytest.param({"x": float("inf")}, id="infinity"),
    pytest.param({"x": -float("inf")}, id="-infinity"),
    pytest.param({"x": b"bytes"}, id="bytes"),
    pytest.param({"x": datetime.now(UTC)}, id="datetime"),
    pytest.param({"x": {1, 2}}, id="set"),
    pytest.param({"x": CYCLE}, id="cycle"),
]


@pytest.mark.parametrize("value", UNDECODABLE_VALUES)
def test_a_procedure_result_the_page_cannot_decode_is_reported_not_hung(value: object) -> None:
    """pywebview writes the result with json.dumps and the page reads it with JSON.parse.

    For NaN and Infinity the two disagree: the write succeeds, the parse throws
    inside the callback that settles the promise — after that callback was
    already consumed — so the JavaScript call never settles at all. Checking the
    result here turns that hang into an error the caller can see.
    """
    bridge = Bridge()

    @bridge.procedure
    def undecodable(payload: object = None) -> object:
        return value

    with pytest.raises(TypeError, match="cannot decode"):
        bridge.undecodable()


def test_a_procedure_result_the_page_can_decode_passes_through() -> None:
    bridge = Bridge()

    @bridge.procedure
    def fine(payload: object = None) -> dict[str, object]:
        return {"ok": True, "nested": [1, 2.5, None, "text"]}

    assert bridge.fine() == {"ok": True, "nested": [1, 2.5, None, "text"]}


def test_a_procedure_exception_reaches_the_page_unchanged() -> None:
    """pywebview reports `{name, message, stack}`; the link rethrows it as an Error."""
    bridge = Bridge()

    @bridge.procedure
    def rejects(payload: object = None) -> None:
        raise ValueError("text must not be empty")

    with pytest.raises(ValueError, match="text must not be empty"):
        bridge.rejects()


@pytest.mark.parametrize("exc_type", [SystemExit, KeyboardInterrupt])
def test_a_base_exception_in_a_procedure_becomes_an_error_instead_of_a_hang(
    exc_type: type[BaseException],
) -> None:
    """pywebview's bridge only catches `Exception`.

    Anything else escapes the worker thread before it answers, so the page's
    promise never settles and the call hangs forever with no way to tell why.
    Reporting it as a RuntimeError keeps the call answerable.
    """
    bridge = Bridge()

    @bridge.procedure
    def aborts(payload: object = None) -> None:
        raise exc_type("stop")

    with pytest.raises(RuntimeError, match=exc_type.__name__):
        bridge.aborts()


def test_a_procedure_called_without_input_receives_none() -> None:
    """`undefined` input is not sent at all, so the payload defaults to None."""
    bridge = Bridge()
    seen: list[object] = []

    @bridge.procedure
    def echo(payload: object = None) -> object:
        seen.append(payload)
        return payload

    bridge.echo()
    bridge.echo({"text": "hi"})
    assert seen == [None, {"text": "hi"}]


# ---------------------------------------------------------------------------
# Registration: names the page could never call
# ---------------------------------------------------------------------------


@pytest.mark.parametrize("name", ["_private", "__dunder"])
def test_register_refuses_a_name_pywebview_would_hide(name: str) -> None:
    """pywebview skips every name that starts with an underscore.

    Registering one would succeed here and fail at call time in the page, so it
    is refused where the mistake is made.
    """
    bridge = Bridge()
    with pytest.raises(ValueError, match="underscore"):
        bridge.register(name, lambda payload=None: None)


@pytest.mark.parametrize("name", ["sub_ready", "sub_cancel", "push", "attach_window"])
def test_register_refuses_a_name_the_protocol_owns(name: str) -> None:
    """Overwriting a protocol handler breaks the handshake or the cancel path."""
    bridge = Bridge()
    with pytest.raises(ValueError, match="reserved"):
        bridge.register(name, lambda payload=None: None)


def test_register_refuses_a_non_callable_and_an_empty_name() -> None:
    bridge = Bridge()
    with pytest.raises(TypeError):
        # Deliberate: the page can pass anything to register(); it must refuse a
        # non-callable here instead of failing at call time.
        bridge.register("not_a_function", "nope")  # ty: ignore[invalid-argument-type]
    with pytest.raises(ValueError):
        bridge.register("   ", lambda payload=None: None)


# ---------------------------------------------------------------------------
# Descriptors
# ---------------------------------------------------------------------------


@pytest.mark.parametrize("sub_id", ["", "   "])
def test_a_descriptor_without_a_usable_id_is_not_a_descriptor(sub_id: str) -> None:
    """Frames are routed by exact id match, so an empty id can never receive one."""
    assert is_descriptor({SUB_DESCRIPTOR: SUB_DESCRIPTOR_KIND, SUB_ID_KEY: sub_id}) is False


def test_a_descriptor_with_a_real_id_is_still_recognised() -> None:
    assert is_descriptor({SUB_DESCRIPTOR: SUB_DESCRIPTOR_KIND, SUB_ID_KEY: "abc"}) is True
    assert is_descriptor({SUB_DESCRIPTOR: "other", SUB_ID_KEY: "abc"}) is False
    assert is_descriptor({SUB_DESCRIPTOR: SUB_DESCRIPTOR_KIND, SUB_ID_KEY: 1}) is False


# ---------------------------------------------------------------------------
# Stream values
# ---------------------------------------------------------------------------


@pytest.mark.parametrize("value", UNDECODABLE_VALUES)
def test_a_stream_value_the_page_cannot_decode_fails_the_stream(
    window: RecordingWindow, value: object
) -> None:
    """A frame the page cannot parse would be lost in silence.

    pywebview's state write accepts NaN and Infinity (json.dumps does), and the
    page's JSON.parse then rejects it, so the consumer sees nothing at all.
    Failing the stream reports it where it happened.
    """
    hub, _sub_id = ready_hub(window)

    hub.publish("job", value)

    frames = window.frames()
    assert len(frames) == 1
    assert frames[0]["event"] == "error"
    assert "not JSON-serialisable" in str(frames[0]["data"])
    assert hub.topics() == []
    assert hub.subscription_count() == 0


def test_a_stream_value_that_cannot_be_encoded_is_never_written(window: RecordingWindow) -> None:
    """Nothing bad may reach window.state: a NaN there breaks the page's state proxy."""
    hub, _sub_id = ready_hub(window)

    hub.publish("job", float("nan"))

    assert [key for key, _ in window.state.assignments] == [FRAME_STATE_KEY]
    assert window.frames()[0]["event"] == "error"


def test_a_stream_that_raises_a_base_exception_still_sends_one_terminal_frame(
    window: RecordingWindow,
) -> None:
    """A SystemExit would kill the pump thread before it sent anything.

    The subscription would stay registered forever and the consumer would wait
    for a frame nobody is going to send.
    """
    bridge = Bridge(SubscriptionHub(window))

    @bridge.stream
    def aborts(payload: object = None) -> Iterator[int]:
        yield 1
        raise SystemExit("shutting down")

    descriptor = cast("Descriptor", bridge.aborts())
    bridge.sub_ready(descriptor[SUB_ID_KEY])

    terminal = [{"event": "error", "data": "SystemExit: shutting down"}]
    assert wait_for(lambda: window.frames()[-1:] == terminal)
    assert window.frames()[0] == {"event": "message", "data": 1}
    assert wait_for(lambda: bridge.hub.subscription_count() == 0)


def test_a_generator_finally_runs_on_the_pump_thread_when_the_consumer_cancels(
    window: RecordingWindow,
) -> None:
    """Cleanup must not depend on when the interpreter collects the generator."""
    bridge = Bridge(SubscriptionHub(window))
    cleaned: list[str] = []

    @bridge.stream
    def forever(payload: object = None) -> Iterator[int]:
        try:
            value = 0
            while True:
                yield value
                value += 1
                time.sleep(0.01)
        finally:
            cleaned.append("done")

    descriptor = cast("Descriptor", bridge.forever())
    sub_id = descriptor[SUB_ID_KEY]
    bridge.sub_ready(sub_id)
    assert wait_for(lambda: len(window.frames()) > 2)

    bridge.sub_cancel(sub_id)

    assert wait_for(lambda: cleaned == ["done"])
    assert bridge.hub.subscription_count() == 0
    # Cancellation is not a terminal frame: there is nobody left to receive one.
    assert window.frames()[-1]["event"] == "message"


def test_a_failing_generator_also_runs_its_finally(window: RecordingWindow) -> None:
    bridge = Bridge(SubscriptionHub(window))
    cleaned: list[str] = []

    @bridge.stream
    def broken(payload: object = None) -> Iterator[int]:
        try:
            yield 1
            raise RuntimeError("boom")
        finally:
            cleaned.append("done")

    descriptor = cast("Descriptor", bridge.broken())
    bridge.sub_ready(descriptor[SUB_ID_KEY])

    assert wait_for(lambda: window.frames()[-1:] == [{"event": "error", "data": "boom"}])
    assert wait_for(lambda: cleaned == ["done"])


def test_a_stream_ends_with_exactly_one_terminal_frame_under_a_race(
    window: RecordingWindow,
) -> None:
    """Pinned: close() and fail() racing on one stream must not produce two endings."""
    hub, _sub_id = ready_hub(window)
    barrier = threading.Barrier(2)

    def finish(kind: str) -> None:
        barrier.wait()
        if kind == "close":
            hub.close("job")
        else:
            hub.fail("job", "boom")

    threads = [threading.Thread(target=finish, args=(kind,)) for kind in ("close", "fail")]
    for thread in threads:
        thread.start()
    for thread in threads:
        thread.join()

    terminals = [frame for frame in window.frames() if frame["event"] != "message"]
    assert len(terminals) == 1
    assert hub.topics() == []


# ---------------------------------------------------------------------------
# State channel
# ---------------------------------------------------------------------------


def test_push_refuses_the_state_key_the_hub_owns(
    hub: SubscriptionHub, window: RecordingWindow
) -> None:
    """Writing a frame envelope by hand would be routed to no subscription."""
    frame = {"id": "x", "seq": 1, "frame": {"event": "close"}}
    assert hub.push(FRAME_STATE_KEY, frame) is False
    assert window.state.assignments == []


def test_push_state_refuses_a_value_the_page_cannot_decode(window: RecordingWindow) -> None:
    """pywebview would store it and hand the page JSON it cannot parse."""
    assert push_state(window, "counter", float("nan")) is False
    assert window.state.assignments == []
    assert push_state(window, "counter", 3) is True


def test_pushing_the_same_value_twice_writes_once() -> None:
    """Documented behaviour: pywebview drops a state write equal to the current value.

    A consumer that needs the current value reads it (readState) instead of
    waiting for a change; there is nothing to fix on this side, and forcing a
    rewrite would fire a change event for a value that did not change. The
    fake window records every assignment, so this is checked against the real
    pywebview State, exactly like the frame-deduplication test.
    """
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
    hub = SubscriptionHub(type("W", (), {"state": State(js_window)})())

    assert hub.push("counter", 5) is True
    assert hub.push("counter", 5) is True
    assert len(js_window.scripts) == 1


# ---------------------------------------------------------------------------
# Hub: ordering, windows, malformed ids, leaks
# ---------------------------------------------------------------------------


class GatedWindow:
    """A window that holds its first state write until the test lets it go."""

    def __init__(self) -> None:
        self.state = GatedWindow._State(self)
        self.first_write_started = threading.Event()
        self.release = threading.Event()
        self._gate = threading.Lock()
        self._blocked = False

    class _State:
        def __init__(self, owner: GatedWindow) -> None:
            object.__setattr__(self, "_owner", owner)
            object.__setattr__(self, "assignments", [])

        def __setattr__(self, key: str, value: object) -> None:
            owner = object.__getattribute__(self, "_owner")
            with owner._gate:
                block = not owner._blocked
                owner._blocked = True
            if block:
                owner.first_write_started.set()
                owner.release.wait(timeout=5.0)
            object.__getattribute__(self, "assignments").append((key, value))
            object.__setattr__(self, key, value)

    def envelopes(self) -> list[Envelope]:
        recorded = object.__getattribute__(self.state, "assignments")
        return [cast("Envelope", value) for key, value in recorded if key == FRAME_STATE_KEY]


def test_a_second_publisher_cannot_overtake_a_frame_being_written() -> None:
    """The order frames are numbered in has to be the order they reach the page.

    A sequence number is only useful if it matches arrival order: out of order,
    the link reports a gap and hands the consumer values in the wrong order.
    Here the first writer is held inside its state write while a second thread
    publishes: the second frame must wait for the first one, not slip past it.
    """
    window = GatedWindow()
    hub = SubscriptionHub(window)
    sub_id = hub.open(topic="job")[SUB_ID_KEY]
    hub.mark_ready(sub_id)

    first = threading.Thread(target=hub.publish, args=("job", "first"))
    second = threading.Thread(target=hub.publish, args=("job", "second"))

    first.start()
    assert window.first_write_started.wait(timeout=2.0)
    second.start()
    time.sleep(0.1)  # long enough for the second frame to be written, if it can
    window.release.set()
    first.join()
    second.join()

    envelopes = window.envelopes()
    assert [envelope["seq"] for envelope in envelopes] == [1, 2]
    assert [envelope_frame(envelope)["data"] for envelope in envelopes] == ["first", "second"]


def test_frames_reach_the_window_in_sequence_order_under_concurrent_publishers(
    window: RecordingWindow,
) -> None:
    """Same guarantee under load: many frames, two threads, no lost or reordered frame."""
    hub, _sub_id = ready_hub(window)
    start = threading.Barrier(3)
    per_thread = 200

    def produce(tag: str) -> None:
        start.wait()
        for index in range(per_thread):
            hub.publish("job", f"{tag}-{index}")

    threads = [threading.Thread(target=produce, args=(tag,)) for tag in ("a", "b")]
    for thread in threads:
        thread.start()
    start.wait()
    for thread in threads:
        thread.join()

    envelopes = window.envelopes()
    assert [envelope["seq"] for envelope in envelopes] == list(range(1, 2 * per_thread + 1))
    for tag in ("a", "b"):
        values = [
            envelope_frame(envelope)["data"]
            for envelope in envelopes
            if str(envelope_frame(envelope)["data"]).startswith(f"{tag}-")
        ]
        assert values == [f"{tag}-{index}" for index in range(per_thread)]


def test_attach_twice_does_not_duplicate_frames(window: RecordingWindow) -> None:
    hub = SubscriptionHub()
    sub_id = hub.open(topic="job")[SUB_ID_KEY]
    hub.mark_ready(sub_id)
    hub.publish("job", "early")

    hub.attach(window)
    hub.attach(window)

    assert window.frames() == [{"event": "message", "data": "early"}]


def test_a_closing_subscription_is_forgotten_after_attach_flushes_it(
    window: RecordingWindow,
) -> None:
    """A terminal frame queued before the window existed must not leak the subscription."""
    hub = SubscriptionHub()
    sub_id = hub.open(topic="job")[SUB_ID_KEY]
    hub.mark_ready(sub_id)
    hub.publish("job", 1)
    hub.close("job")

    hub.attach(window)

    assert window.frames() == [{"event": "message", "data": 1}, {"event": "close"}]
    assert hub.subscription_count() == 0


@pytest.mark.parametrize("bad_id", [None, 7, ["a"], {"id": "a"}])
def test_a_malformed_subscription_id_is_answered_not_raised(
    hub: SubscriptionHub, bad_id: object
) -> None:
    """The id comes from the page: it can be anything, including unhashable."""
    assert hub.mark_ready(bad_id) == {"ready": False, "reason": "invalid-id"}
    assert hub.cancel(bad_id) == {"cancelled": False, "reason": "invalid-id"}
    assert hub.is_active(bad_id) is False
    assert hub.pending_frames(bad_id) == 0


def test_readiness_after_the_queue_overflowed_is_refused(window: RecordingWindow) -> None:
    """A dropped subscription must never be acknowledged: its frames are gone."""
    hub = SubscriptionHub(window, max_pending=2)
    sub_id = hub.open(topic="job")[SUB_ID_KEY]

    for value in range(3):
        hub.publish("job", value)

    assert hub.topics() == []
    assert hub.mark_ready(sub_id) == {"ready": False, "reason": "unknown-subscription"}
    assert window.envelopes() == []


def test_an_undeliverable_window_write_drops_the_subscription_without_leaking() -> None:
    """Pinned: a window that refuses the write leaves nothing behind to publish into."""
    hub = SubscriptionHub(DeadWindow())
    sub_id = hub.open(topic="job")[SUB_ID_KEY]
    hub.mark_ready(sub_id)

    hub.publish("job", 1)

    assert hub.topics() == []
    assert hub.mark_ready(sub_id) == {"ready": False, "reason": "unknown-subscription"}


def test_publishing_to_a_topic_nobody_watches_is_a_noop(hub: SubscriptionHub) -> None:
    hub.publish("nobody", 1)
    hub.close("nobody")
    hub.fail("nobody", "boom")
    assert hub.topics() == []


def test_wait_ready_with_no_time_left_returns_false_at_once(hub: SubscriptionHub) -> None:
    hub.open(topic="job")
    started = time.monotonic()
    assert hub.wait_ready("job", timeout=0) is False
    assert time.monotonic() - started < 0.5


def test_another_state_key_does_not_disturb_frames(
    hub: SubscriptionHub, window: RecordingWindow
) -> None:
    """One state channel carries every push; only the frame key is reserved."""
    sub_id = hub.open(topic="job")[SUB_ID_KEY]
    hub.mark_ready(sub_id)

    assert hub.push("server_time", "12:00:00 UTC") is True
    hub.publish("job", 1)

    assert window.frames() == [{"event": "message", "data": 1}]
    assert ("server_time", "12:00:00 UTC") in window.state.assignments


def test_a_stream_whose_page_went_away_produces_until_it_is_cancelled(
    window: RecordingWindow,
) -> None:
    """Documented limitation: pywebview reports no reload to the Python side.

    A page that reloads mid-stream takes its frame listener with it, but the
    hub still has a live window and its state writes still succeed, so the
    producer keeps running and the subscription stays registered. Nothing on
    this side can tell that page from a slow consumer. The remedies are the
    consumer's: close the iterator (or abort its signal) on `pagehide`/
    `beforeunload`, or let the app cancel the topic when it reopens the view.
    A stream that never confirms readiness is bounded instead: it is dropped
    after `ready_timeout` and its queue is capped by `max_pending`.
    """
    hub, sub_id = ready_hub(window)

    for value in range(3):
        hub.publish("job", value)

    assert hub.is_active(sub_id) is True
    assert window.frames() == [{"event": "message", "data": value} for value in range(3)]

    hub.cancel(sub_id)
    assert hub.topics() == []
