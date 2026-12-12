"""Subscription hub: tracks streams and pushes their frames to the window.

The hub is application-agnostic. A subscription is bound to a *topic* — an
opaque string the caller chooses — and frames published to a topic reach every
subscription watching it.

Delivery rules
--------------
* A frame for a subscription that has not confirmed readiness yet is queued,
  not written to the window: the JavaScript consumer installs its frame
  handler only after the procedure call returns, so anything written earlier
  is written to nobody. Queued frames are flushed in order when readiness
  arrives (``mark_ready``) or when the window is attached (``attach``).
* Frames reach the window in ``seq`` order per subscription, even when several
  worker threads publish to the same subscription at once. The sequence number
  is assigned under the same per-subscription lock that performs the write, so
  two threads can never deliver ``seq`` 2 before ``seq`` 1 (which the link
  would report as a gap and hand the consumer out of order).
* The queue is bounded (``max_pending``). A consumer that never shows up
  cannot grow the hub's memory without limit; the subscription is dropped with
  a warning instead.
* A frame that the window refuses (the window is gone) drops its subscription.
  Keeping it would leave a worker publishing forever into a dead window.
* Terminal frames (``close``/``fail``) are delivered best-effort and drop the
  subscription immediately, so ``topics()`` never reports a dead stream.
* A value the page could not decode is never written: it fails the stream
  instead (see :func:`orpc_bridge.protocol.unserialisable_reason`).
"""

from __future__ import annotations

import logging
import threading
import time
import uuid
from dataclasses import dataclass, field
from typing import Final, Protocol, cast

from .protocol import (
    FRAME_STATE_KEY,
    Descriptor,
    Envelope,
    Frame,
    JsonValue,
    Reply,
    envelope,
    frame_close,
    frame_error,
    frame_message,
    subscription_descriptor,
    unserialisable_reason,
)

logger = logging.getLogger(__name__)

#: Default seconds ``wait_ready`` blocks before giving up.
DEFAULT_READY_TIMEOUT: Final = 10.0

#: Default number of frames held for a subscription that is not ready yet.
DEFAULT_MAX_PENDING: Final = 1024


class StateChannel(Protocol):
    """The slice of a pywebview window the hub writes to.

    Only ``state`` is needed, and it is declared read-only because the hub never
    rebinds it: it assigns properties *on* the state object
    (``setattr(window.state, key, value)``), which is what makes pywebview's
    state proxy notice the change and forward it to the page.
    """

    @property
    def state(self) -> object: ...


def _write_state(window: StateChannel | None, key: str, value: object) -> bool:
    """Assigns a top-level property on the window's shared state object."""
    if window is None:
        return False
    try:
        setattr(window.state, key, value)
    except Exception:
        logger.warning("Failed to set window.state.%s", key, exc_info=True)
        return False
    return True


def push_state(window: StateChannel | None, key: str, value: object) -> bool:
    """Assigns a top-level property on the window's shared state object.

    pywebview serialises the value and delivers it to ``pywebview.state`` in
    JavaScript, firing its ``change`` event. Safe to call from any thread.

    Returns:
        True when the assignment reached pywebview, False when there is no
        window, the value cannot cross the bridge, or the assignment failed.
        Failures are logged, never raised.

    A value the page cannot decode (``NaN``, ``Infinity``, bytes, a datetime, a
    set, a cycle) is refused before the write. pywebview would store it in the
    Python-side state dict and hand the page JSON it cannot parse, which breaks
    the state proxy for the rest of the page's life.
    """
    if window is None:
        return False
    reason = unserialisable_reason(value)
    if reason is not None:
        logger.warning("Refusing to write window.state.%s: %s", key, reason)
        return False
    return _write_state(window, key, value)


@dataclass
class _Subscription:
    """One open stream, keyed by its subscription id."""

    sub_id: str
    topic: str
    ready: threading.Event = field(default_factory=threading.Event)
    seq: int = 0
    pending: list[Envelope] = field(default_factory=list)
    #: A terminal frame is queued but the consumer has not confirmed readiness
    #: yet, so the subscription is only waiting to be flushed.
    closing: bool = False
    #: Serialises the frames of this subscription: taken before the registry
    #: lock, so a frame's ``seq`` is assigned in the order it is written.
    send_lock: threading.Lock = field(default_factory=threading.Lock)


class SubscriptionHub:
    """Tracks active stream subscriptions and pushes their frames.

    A hub may be used from any thread; the registry and the per-subscription
    queues are guarded by a lock. State writes happen outside the registry lock
    so a slow window never blocks a worker that is opening or closing a stream.

    ``_serializable = False`` keeps pywebview from walking into the hub when it
    enumerates the exposed API object — the hub is an internal collaborator,
    not part of the JS surface.
    """

    _serializable = False

    def __init__(
        self,
        window: StateChannel | None = None,
        *,
        ready_timeout: float = DEFAULT_READY_TIMEOUT,
        max_pending: int = DEFAULT_MAX_PENDING,
    ) -> None:
        self._window = window
        self._ready_timeout = ready_timeout
        self._max_pending = max_pending
        self._lock = threading.Lock()
        self._subs: dict[str, _Subscription] = {}

    # ── window ────────────────────────────────────────────────────────────────

    @property
    def window(self) -> StateChannel | None:
        """The window the hub currently pushes to (may be None)."""
        return self._window

    def attach(self, window: StateChannel) -> None:
        """Sets or replaces the window the hub pushes to.

        Frames queued for already-ready subscriptions are flushed to the new
        window, so a hub created before the window existed still delivers.
        Calling it twice is safe: the second call only flushes frames that are
        still queued, so no frame is written twice.
        """
        with self._lock:
            self._window = window
            flush = [sub for sub in self._subs.values() if sub.ready.is_set() and sub.pending]
        for sub in flush:
            with sub.send_lock:
                with self._lock:
                    if self._window is not window:
                        continue  # a newer attach() took over: it flushes
                self._flush(sub, window)

    # ── lifecycle ─────────────────────────────────────────────────────────────

    def open(self, topic: str) -> Descriptor:
        """Opens a subscription on a topic and returns the link descriptor.

        Return this dict directly from a streaming procedure:

            def watch_job(self, payload=None):
                return self.hub.open(topic=payload["jobId"])
        """
        sub_id = str(uuid.uuid4())
        with self._lock:
            self._subs[sub_id] = _Subscription(sub_id=sub_id, topic=topic)
        return subscription_descriptor(sub_id)

    def mark_ready(self, sub_id: object) -> Reply:
        """Marks a subscription ready and flushes its queued frames.

        The link calls this once its frame handler is installed. An unknown or
        already-dropped subscription is reported as not ready: acknowledging it
        would leave the JavaScript iterator waiting for frames nobody will send.
        The same answer is given for an id that is not a string, so a bridge
        method called with a malformed argument cannot raise instead of
        answering.
        """
        if not isinstance(sub_id, str):
            return {"ready": False, "reason": "invalid-id"}
        with self._lock:
            sub = self._subs.get(sub_id)
            if sub is None:
                return {"ready": False, "reason": "unknown-subscription"}

        with sub.send_lock:
            with self._lock:
                if self._subs.get(sub_id) is not sub:
                    return {"ready": False, "reason": "unknown-subscription"}
                sub.ready.set()
                window = self._window
                if window is not None and sub.closing:
                    # Its terminal frame is in `pending`: flush it, then forget it.
                    self._subs.pop(sub_id, None)
            if window is None:
                # No window to flush into yet; keep the frames for attach().
                return {"ready": True}
            if not self._flush(sub, window):
                return {"ready": False, "reason": "window-unavailable"}
            return {"ready": True}

    def wait_ready(self, topic: str, timeout: float | None = None) -> bool:
        """Blocks until at least one subscription of the topic is ready.

        Workers call this before their first publish so nothing is produced
        while the consumer is still being set up. Frames published in the
        meantime are queued per subscription, so a second subscriber that
        becomes ready later still receives them.

        Returns:
            True when a subscriber signalled readiness, False when the topic
            has no subscription left (cancelled or closed) or the timeout
            elapsed first.
        """
        limit = self._ready_timeout if timeout is None else timeout
        deadline = time.monotonic() + limit
        while True:
            with self._lock:
                subs = [
                    sub for sub in self._subs.values() if sub.topic == topic and not sub.closing
                ]
                if not subs:
                    return False
                if any(sub.ready.is_set() for sub in subs):
                    return True
            if time.monotonic() >= deadline:
                return False
            time.sleep(0.02)

    def cancel(self, sub_id: object) -> Reply:
        """Drops one subscription. Expose as ``sub_cancel`` for the link.

        Releases any ``wait_ready`` waiter for the topic, so a cancelled stream
        stops its worker instead of publishing into nothing. Cancelling an
        unknown id is a no-op that still reports success — the consumer's goal
        (nothing is produced for that id any more) holds either way.
        """
        if not isinstance(sub_id, str):
            return {"cancelled": False, "reason": "invalid-id"}
        with self._lock:
            sub = self._subs.pop(sub_id, None)
        if sub is not None:
            sub.ready.set()
        return {"cancelled": True}

    def is_active(self, sub_id: object) -> bool:
        """True while the subscription is still open and not already finishing."""
        with self._lock:
            sub = self._subs.get(sub_id) if isinstance(sub_id, str) else None
            return sub is not None and not sub.closing

    def pending_frames(self, sub_id: object) -> int:
        """Number of frames queued for a subscription that is not ready yet."""
        with self._lock:
            sub = self._subs.get(sub_id) if isinstance(sub_id, str) else None
            return 0 if sub is None else len(sub.pending)

    def topics(self) -> list[str]:
        """Returns the topics that currently have at least one open subscriber."""
        with self._lock:
            return sorted({sub.topic for sub in self._subs.values() if not sub.closing})

    def subscription_count(self) -> int:
        """Number of subscriptions still registered, including closing ones.

        ``topics()`` hides a subscription that is only waiting to flush its
        terminal frame; this counts everything the hub still holds, which is
        what a leak check needs.
        """
        with self._lock:
            return len(self._subs)

    # ── frame publishing ──────────────────────────────────────────────────────

    def publish(self, topic: str, data: object) -> None:
        """Pushes a "message" frame to every subscription watching the topic.

        The value must survive JSON encoding — pywebview serialises every state
        write, and a value it cannot encode would kill the stream without a
        trace. Such a value is reported to the consumer as an error frame
        instead, so a broken payload never looks like a silent stall.
        """
        reason = unserialisable_reason(data)
        if reason is not None:
            self.fail(topic, f"stream value is not JSON-serialisable: {reason}")
            return
        # `data` is arbitrary Python: `unserialisable_reason` just proved it is
        # a JSON value, which is what a frame may carry.
        self._broadcast(topic, frame_message(cast("JsonValue", data)))

    def fail(self, topic: str, message: str) -> None:
        """Pushes an "error" frame to the topic's subscriptions and drops them."""
        self._broadcast(topic, frame_error(message), final=True)

    def close(self, topic: str) -> None:
        """Pushes a "close" frame to the topic's subscriptions and drops them."""
        self._broadcast(topic, frame_close(), final=True)

    def push(self, key: str, value: object) -> bool:
        """Writes any top-level state key (non-RPC push). See push_state()."""
        if key == FRAME_STATE_KEY:
            # The hub owns this key: a frame envelope has to look like one, and
            # an app value written there would be routed to no subscription and
            # could strand the frame the hub was about to send.
            logger.warning("Refusing to push %r: the hub owns that state key", key)
            return False
        return push_state(self._window, key, value)

    # ── internals ─────────────────────────────────────────────────────────────

    def _broadcast(self, topic: str, frame: Frame, final: bool = False) -> None:
        """Pushes a frame to the topic's subscriptions.

        ``final`` marks a terminal frame (close/error). oRPC's contract is one
        terminal frame per stream, after every data frame: a subscription that
        has not confirmed readiness yet gets the terminal frame *queued behind*
        its pending data, and is dropped once ``mark_ready`` flushes the lot.
        Nothing is ever written after it, because the subscription is gone.
        """
        with self._lock:
            targets = [sub for sub in self._subs.values() if sub.topic == topic]
        for sub in targets:
            self._send(sub, frame, final)

    def _send(self, sub: _Subscription, frame: Frame, final: bool) -> None:
        """Queues or writes one frame to one subscription.

        The subscription's send lock is held across the sequence number, the
        queue decision and the write, so the order frames are numbered in is
        the order they reach the page. The registry lock is only held while
        that decision is made, never during the write itself.
        """
        deliver = False
        queue = False
        env: Envelope | None = None
        window: StateChannel | None = None

        with sub.send_lock:
            with self._lock:
                if self._subs.get(sub.sub_id) is not sub:
                    return  # cancelled, finished or dropped while we waited
                if final and sub.closing:
                    return  # a terminal frame is already queued for this stream
                window = self._window
                if final and (window is None or not sub.ready.is_set()):
                    # Nowhere to write the ending yet: queue it behind the data
                    # frames and let mark_ready()/attach() flush the lot. Dropping
                    # it here would leave a consumer without a terminal frame.
                    sub.closing = True
                    queue = True
                elif final:
                    self._subs.pop(sub.sub_id, None)
                    sub.ready.set()
                    deliver = True
                elif sub.ready.is_set() and window is not None:
                    deliver = True
                elif len(sub.pending) >= self._max_pending:
                    self._subs.pop(sub.sub_id, None)
                    sub.ready.set()
                    logger.warning(
                        "Dropping subscription %s: %d frames queued before the consumer"
                        " confirmed readiness",
                        sub.sub_id,
                        self._max_pending,
                    )
                    return
                else:
                    queue = True

                sub.seq += 1
                env = envelope(sub.sub_id, sub.seq, frame)
                if queue:
                    sub.pending.append(env)

            if (
                deliver
                and env is not None
                and not _write_state(window, FRAME_STATE_KEY, env)
                and not final
            ):
                self._drop_undeliverable(sub.sub_id)

    def _flush(self, sub: _Subscription, window: StateChannel) -> bool:
        """Writes a subscription's queued frames in order, then forgets it if
        its terminal frame was among them.

        The caller holds ``sub.send_lock``, so no frame published meanwhile can
        overtake the queued ones.
        """
        with self._lock:
            pending, sub.pending = sub.pending, []
        for env in pending:
            if not _write_state(window, FRAME_STATE_KEY, env):
                self._drop_undeliverable(sub.sub_id)
                return False
        if sub.closing:
            with self._lock:
                self._subs.pop(sub.sub_id, None)
        return True

    def _drop_undeliverable(self, sub_id: str) -> None:
        with self._lock:
            sub = self._subs.pop(sub_id, None)
        if sub is not None:
            sub.ready.set()
            logger.warning(
                "Dropping subscription %s on topic %r: the window rejected a state write",
                sub_id,
                sub.topic,
            )
