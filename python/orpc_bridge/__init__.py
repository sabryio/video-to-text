"""oRPC over pywebview — typed procedures and real-time streams for any
pywebview 6+ application, with no HTTP server, no port and no WebSocket.

Python side:

    from orpc_bridge import Bridge

    bridge = Bridge()

    @bridge.procedure
    def add(payload=None):
        return {"sum": payload["a"] + payload["b"]}

    @bridge.stream
    def ticks(payload=None):
        while True:
            yield datetime.now(UTC).isoformat()

    window = webview.create_window("app", "index.html", js_api=bridge)
    bridge.attach_window(window)
    webview.start()

JavaScript side: ``ui-src/src/rpc/link.ts`` (``PywebviewLink``) turns
``window.pywebview.api`` into an oRPC ``ClientLink``. A procedure returning a
subscription descriptor becomes an ``AsyncIterator``.

See ``README.md`` in this directory for the five-step version, and
``orpc-pywebview.md`` at the repository root for the full protocol reference.
"""

from .bridge import Bridge
from .hub import StateChannel, SubscriptionHub, push_state
from .protocol import (
    EVENT_CLOSE,
    EVENT_ERROR,
    EVENT_MESSAGE,
    FRAME_STATE_KEY,
    SUB_DESCRIPTOR,
    SUB_DESCRIPTOR_KIND,
    SUB_ID_KEY,
    Descriptor,
    Envelope,
    Frame,
    JsonScalar,
    JsonValue,
    Reply,
    envelope,
    frame_close,
    frame_error,
    frame_message,
    is_descriptor,
    subscription_descriptor,
)

__all__ = [
    "EVENT_CLOSE",
    "EVENT_ERROR",
    "EVENT_MESSAGE",
    "FRAME_STATE_KEY",
    "SUB_DESCRIPTOR",
    "SUB_DESCRIPTOR_KIND",
    "SUB_ID_KEY",
    "Bridge",
    "Descriptor",
    "Envelope",
    "Frame",
    "JsonScalar",
    "JsonValue",
    "Reply",
    "StateChannel",
    "SubscriptionHub",
    "envelope",
    "frame_close",
    "frame_error",
    "frame_message",
    "is_descriptor",
    "push_state",
    "subscription_descriptor",
]
