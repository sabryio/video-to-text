"""Wire protocol shared by the Python bridge and the JavaScript link.

Nothing in this module knows about pywebview, a window, or an application. It
only defines the shapes that travel over the shared state channel:

    descriptor   {"$orpc": "subscription", "id": "<sub_id>"}   procedure result
    envelope     {"id": "<sub_id>", "seq": <int>, "frame": <frame>}
    frame        {"event": "message", "data": <any>}
                 {"event": "error",   "data": "<message>"}
                 {"event": "close"}

`seq` exists for a reason worth stating: pywebview skips the JavaScript update
when a state key is assigned a value equal to the one it already holds
(`webview/state.py`, `_set_state_value`). A stream that yields the same payload
twice in a row would therefore lose the second frame. Every envelope carries a
monotonic sequence number, so two envelopes are never equal.

Every value that crosses the bridge is checked with :func:`unserialisable_reason`
first. pywebview serialises both directions with plain ``json.dumps``, which
accepts ``NaN``/``Infinity`` and writes tokens ``JSON.parse`` rejects: a value
like that does not fail where it is produced, it fails in the page, after the
callback that would settle the promise has already been removed — the call hangs
and the frame is lost. Refusing it here turns both into an ordinary error.

The aliases below describe those shapes once, so the bridge, the hub and the
link's Python-side stand-ins all agree on what a frame is.
"""

from __future__ import annotations

import json
from typing import Final, TypeAlias

#: Key in a procedure's return value that marks it as a subscription. Namespaced
#: so a procedure can never be mistaken for a stream because its own payload
#: happens to contain a marker key.
SUB_DESCRIPTOR: Final = "$orpc"

#: Value of :data:`SUB_DESCRIPTOR` that marks a subscription.
SUB_DESCRIPTOR_KIND: Final = "subscription"

#: Key holding the subscription id inside a descriptor.
SUB_ID_KEY: Final = "id"

#: `window.state` key carrying frame envelopes from Python to JavaScript.
FRAME_STATE_KEY: Final = "orpc_frame"

#: Envelope field holding the per-subscription frame counter.
SEQ_KEY: Final = "seq"

EVENT_MESSAGE: Final = "message"
EVENT_ERROR: Final = "error"
EVENT_CLOSE: Final = "close"

#: One JSON value: what ``json.dumps``/``JSON.parse`` can round-trip.
JsonScalar: TypeAlias = str | int | float | bool | None
JsonValue: TypeAlias = JsonScalar | list["JsonValue"] | dict[str, "JsonValue"]

#: One frame: the smallest unit the link hands to a subscription's consumer.
Frame: TypeAlias = dict[str, JsonValue]

#: One frame plus the subscription id and sequence number that route it.
Envelope: TypeAlias = dict[str, JsonValue]

#: What a streaming procedure returns so the link can open its iterator. Every
#: value is a string, which is what makes ``descriptor[SUB_ID_KEY]`` usable as
#: an id without a cast.
Descriptor: TypeAlias = dict[str, str]

#: The answer a protocol handler (``sub_ready``/``sub_cancel``) gives the link.
Reply: TypeAlias = dict[str, JsonValue]


def frame_message(data: JsonValue) -> Frame:
    """Builds a frame carrying one yielded value."""
    return {"event": EVENT_MESSAGE, "data": data}


def frame_error(message: str) -> Frame:
    """Builds a frame reporting a stream failure."""
    return {"event": EVENT_ERROR, "data": message}


def frame_close() -> Frame:
    """Builds a frame reporting normal stream completion."""
    return {"event": EVENT_CLOSE}


def envelope(sub_id: str, seq: int, frame: Frame) -> Envelope:
    """Wraps a frame in the envelope the link routes by subscription id."""
    return {"id": sub_id, SEQ_KEY: seq, "frame": frame}


def subscription_descriptor(sub_id: str) -> Descriptor:
    """Builds the value a streaming procedure returns to the link."""
    return {SUB_DESCRIPTOR: SUB_DESCRIPTOR_KIND, SUB_ID_KEY: sub_id}


def is_descriptor(value: object) -> bool:
    """True when a procedure result is a subscription descriptor.

    The id must be a non-empty string: an empty id can never be matched by a
    frame, so treating it as a descriptor would hand the consumer a stream that
    waits for frames nobody can address.
    """
    if not isinstance(value, dict):
        return False
    candidate: dict[object, object] = value
    sub_id = candidate.get(SUB_ID_KEY)
    return (
        candidate.get(SUB_DESCRIPTOR) == SUB_DESCRIPTOR_KIND
        and isinstance(sub_id, str)
        and bool(sub_id.strip())
    )


def unserialisable_reason(value: object) -> str | None:
    """Explains why ``value`` cannot cross the bridge, or None when it can.

    pywebview encodes every payload with ``json.dumps`` and decodes it with
    ``JSON.parse`` in the page. The two disagree about ``NaN`` and ``Infinity``:
    ``json.dumps`` writes them, ``JSON.parse`` refuses them. Checking with
    ``allow_nan=False`` rejects exactly the values the page cannot read, so a
    bad payload is reported where it happens instead of disappearing on the far
    side (a lost frame, or a call whose promise never settles).
    """
    try:
        json.dumps(value, allow_nan=False)
    except (TypeError, ValueError) as exc:
        return str(exc) or type(exc).__name__
    return None
