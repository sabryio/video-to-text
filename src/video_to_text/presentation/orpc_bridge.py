"""Single-file implementation of the oRPC-over-pywebview protocol (Python side).

Drop this file into any pywebview 6+ app to get typed streaming procedures
over window.pywebview.api without an HTTP server.

Protocol (mirrors ui-side PywebviewLink)
----------------------------------------
Regular procedures
    Plain methods on the exposed Bridge class. They receive the procedure
    input as a dict (or None) and return a JSON-serialisable value.

Streaming procedures
    A method that wants to stream returns the subscription descriptor:

        return hub.open(topic)

    The descriptor {"__sub__": "<sub_id>"} tells the JS link to convert the
    call into an AsyncIterator. Everything the bridge pushes afterwards is
    delivered as iterator yields.

    Frames are written to the shared state channel:

        window.state.orpc_frame = {"id": sub_id, "frame": <frame>}

    Frame shapes:
        {"event": "message", "data": <any>}     — one yielded value
        {"event": "error",   "data": "<msg>"}   — stream error
        {"event": "close"}                       — normal completion

    pywebview propagates the assignment to pywebview.state in JS and fires
    its "change" event; the link routes the envelope to the iterator that
    owns sub_id.

Cancellation
    The link calls window.pywebview.api.sub_cancel("<sub_id>") when the
    iterator is closed or aborted. Expose hub.cancel through a public
    method named exactly "sub_cancel" on your Bridge (method names with a
    leading underscore are not exposed by pywebview).

Non-subscription pushes
    push_state() writes any top-level key on window.state; apps subscribe
    on the JS side with their own key names via the generic state module.
    This keeps arbitrary, app-specific keys out of the protocol itself.

Threading
    A hub may be used from worker threads; subscriptions and pushes are
    guarded by a lock. State writes are best-effort: failures are logged
    and never propagate to the worker.
"""

from __future__ import annotations

import logging
import threading
import uuid
from typing import Any

logger = logging.getLogger(__name__)

# ─── Protocol constants ────────────────────────────────────────────────────────

#: Key in a procedure's return dict marking it as a subscription.
SUB_DESCRIPTOR = "__sub__"

#: State key carrying frame envelopes from Python to JS.
FRAME_STATE_KEY = "orpc_frame"

# ─── Raw state push ───────────────────────────────────────────────────────────


def push_state(window: Any, key: str, value: Any) -> None:
    """Assigns a top-level property on the window's shared state object.

    pywebview JSON-serialises the value and delivers the decoded object to
    pywebview.state in JS, firing its "change" event. Safe to call from any
    thread; failures are logged, never raised.
    """
    if window is None:
        return
    try:
        setattr(window.state, key, value)
    except Exception:
        logger.debug("Failed to set window.state.%s", key, exc_info=True)


# ─── Subscription hub ──────────────────────────────────────────────────────────


class SubscriptionHub:
    """Tracks active stream subscriptions and pushes their frames.

    A subscription is bound to a topic — an opaque string chosen by the app
    (for this app: the job id). Frames published to a topic are delivered to
    every subscription watching that topic.
    """

    def __init__(self, window: Any = None) -> None:
        self._window = window
        self._lock = threading.Lock()
        # sub_id → topic
        self._subs: dict[str, str] = {}

    @property
    def window(self) -> Any:
        """The window the hub currently pushes to (may be None)."""
        return self._window

    def attach(self, window: Any) -> None:
        """Sets or replaces the window the hub pushes to."""
        self._window = window

    # ── lifecycle ──────────────────────────────────────────────────────────────

    def open(self, topic: str) -> dict[str, Any]:
        """Opens a subscription on a topic and returns the link descriptor.

        Return this dict directly from the streaming procedure:

            def watch_job(self, payload=None):
                return self._hub.open(topic=payload["jobId"])
        """
        sub_id = str(uuid.uuid4())
        with self._lock:
            self._subs[sub_id] = topic
        return {SUB_DESCRIPTOR: sub_id}

    def cancel(self, sub_id: str) -> dict[str, Any]:
        """Drops one subscription. Expose as Bridge.sub_cancel for the link."""
        with self._lock:
            self._subs.pop(sub_id, None)
        return {"cancelled": True}

    def topics(self) -> list[str]:
        """Returns the topics that currently have at least one subscriber."""
        with self._lock:
            return sorted(set(self._subs.values()))

    # ── frame publishing ──────────────────────────────────────────────────────

    def publish(self, topic: str, data: Any) -> None:
        """Pushes a "message" frame to every subscription watching the topic."""
        self._broadcast(topic, {"event": "message", "data": data})

    def fail(self, topic: str, message: str) -> None:
        """Pushes an "error" frame to the topic's subscriptions and drops them."""
        self._broadcast(topic, {"event": "error", "data": message}, drop=True)

    def close(self, topic: str) -> None:
        """Pushes a "close" frame to the topic's subscriptions and drops them."""
        self._broadcast(topic, {"event": "close"}, drop=True)

    # ── internals ──────────────────────────────────────────────────────────────

    def _broadcast(self, topic: str, frame: dict[str, Any], drop: bool = False) -> None:
        with self._lock:
            targets = [sub_id for sub_id, sub_topic in self._subs.items() if sub_topic == topic]
            if drop:
                for sub_id in targets:
                    self._subs.pop(sub_id, None)

        for sub_id in targets:
            push_state(self._window, FRAME_STATE_KEY, {"id": sub_id, "frame": frame})
