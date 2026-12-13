# orpc_bridge

Typed procedures and real-time streams between a pywebview 6+ page and Python,
with no HTTP server, no port and no WebSocket. Pure Python, no dependencies
beyond the standard library.

## Use it in another project

```python
import webview
from orpc_bridge import Bridge

bridge = Bridge()


@bridge.procedure  # request/response
def add(payload=None):
    return {"sum": payload["a"] + payload["b"]}


@bridge.stream  # AsyncIterator in JavaScript
def ticks(payload=None):
    while True:
        yield datetime.now(UTC).isoformat()


window = webview.create_window("app", "index.html", js_api=bridge)
bridge.attach_window(window)  # before webview.start()
webview.start()
```

On the JavaScript side this app uses `ui-src/src/rpc/link.ts` with
`ui-src/src/rpc/pywebview-core.ts` and `ui-src/src/pywebview-state.ts`; copy
those three files into another project, or point its own oRPC client at
`new PywebviewLink({...})`:

```ts
const link = new PywebviewLink({
  readyMethod: "bridge_ready",   // default "sub_ready"
  cancelMethod: "bridge_cancel", // default "sub_cancel"
  frameStateKey: "rpc_frame",    // default "orpc_frame"
  subKey: "$orpc",               // namespaced stream marker
  subValue: "subscription",
  callTimeoutMs: 30_000,         // 0 = wait forever (default)
  streamReadyTimeoutMs: 15_000,  // 0 = wait forever
  retry: { attempts: 2, delayMs: 100 },
  onFrameGap: ({ streamId, expected, received }) => {
    console.warn(`stream ${streamId} lost frames: ${expected} → ${received}`);
  },
});
```

A plain class works too — `class Api(Bridge)` keeps pywebview's ordinary
method discovery and adds the protocol handlers. Register the procedures before
`webview.create_window`: pywebview enumerates the exposed API once, at window
creation.

## Protocol

Every procedure call is `window.pywebview.api[method](input)`; `input` is a dict
or nothing. A streaming procedure returns a descriptor instead of a value:

```
descriptor  {"$orpc": "subscription", "id": "<sub_id>"}
envelope    window.state.orpc_frame = {"id": <sub_id>, "seq": <int>, "frame": <frame>}
frame       {"event": "message", "data": <any>}     ← oRPC "yield"
            {"event": "error",   "data": "<text>"}  ← oRPC "throw"
            {"event": "close"}                      ← oRPC "return"
```

The frame kinds follow oRPC's async-iterator contract (`message` is the default
kind, `error` ends the stream with a failure, `close` ends it cleanly). The
ordering rules are part of the protocol:

1. **Handshake first.** The link installs its handler, then calls
   `api.sub_ready(sub_id)`. Python holds the stream's frames until then and
   flushes them in order, so nothing is published to nobody.
2. **Then data.** Every value the procedure yields becomes one `message` frame.
3. **Then exactly one terminal frame.** `close` when the procedure returned,
   `error` when it raised. Never both, never none, and never any frame after it.
   A consumer that sees `close` after an error (or the reverse) would report
   success for a failure.
4. **Cancellation is not a terminal frame.** When the consumer goes away
   (`return()` on the iterator, an `AbortSignal`, a closed window) the link calls
   `api.sub_cancel(sub_id)`, Python drops the subscription and stops producing.
   There is nobody left to receive `close`, so none is sent.

`seq` is monotonic per subscription and exists because pywebview skips a state
assignment whose value equals the current one (`webview/state.py`,
`_set_state_value`): without it, two identical payloads in a row would lose the
second frame. The link also watches the numbers: a gap means a frame was lost on
the way, and it is reported through `onFrameGap` (a `console.warn` by default)
instead of disappearing silently.

Failures that cannot be reported as a frame are logged and drop the
subscription: a window that rejects every state write (the app is closing) has
no channel left.

## What the package refuses, and why

pywebview encodes everything with `json.dumps` and the page decodes it with
`JSON.parse`. Where the two disagree the failure lands on the far side, so the
package checks first:

* **Values the page cannot parse** (`NaN`, `Infinity`, bytes, a `datetime`, a
  `set`, a cycle) are refused with `unserialisable_reason`. A stream value
  becomes an `error` frame; a procedure result raises `TypeError`; a
  `push_state` returns `False`. Without the check a `NaN` stream frame is
  written, `JSON.parse` throws in the page, and the consumer sees nothing at
  all; a `NaN` procedure result leaves the JavaScript promise unsettled for
  ever, because the callback that would settle it was already consumed.
* **`BaseException`** (`SystemExit`, `KeyboardInterrupt`). pywebview's bridge
  catches `Exception` only, so anything else escapes the worker thread before
  it answers: a call hangs, and a stream is left without a terminal frame while
  the hub still believes it is open. A procedure turns it into a `RuntimeError`
  the page can see; a stream ends with an `error` frame.
* **Procedure names pywebview would hide.** `register()` refuses a name that
  starts with an underscore (pywebview never exposes those), a name the
  protocol owns (`sub_ready`, `sub_cancel`, `push`, ...), and a non-callable.
* **A subscription id that is not a string.** `sub_ready` answers
  `{"ready": false, "reason": "invalid-id"}` and `sub_cancel`
  `{"cancelled": false, "reason": "invalid-id"}`, instead of raising inside a
  bridge method the page called.

## Ordering and cleanup guarantees

* Frames reach the window in `seq` order per subscription. The sequence number
  is assigned under the same per-subscription lock that performs the write, so
  two workers publishing at once cannot deliver `seq` 2 before `seq` 1 — which
  the link would report as a gap and hand the consumer out of order.
* A stream ends with exactly one terminal frame, even when `close()` and
  `fail()` race, and nothing is written after it.
* A terminal frame published before the window exists is queued behind the data
  frames, not dropped, so `attach()` can still deliver the whole stream.
* A generator's `finally` blocks run on the pump thread before the subscription
  is dropped, whether it finished, failed or was cancelled.
* `hub.push()` refuses the frame key (`orpc_frame`): the hub owns it.
* `SubscriptionHub.subscription_count()` counts what the hub still holds, which
  is what a leak check needs (`topics()` hides a subscription that is only
  waiting to flush its terminal frame).

## Tests

`tests/test_orpc_bridge.py` and `tests/test_orpc_edge_cases.py` cover this
package (`uv run pytest tests/test_orpc_bridge.py tests/test_orpc_edge_cases.py`).
The JavaScript core's own suite lives with the package it came from, in
`orpc-pywebview/frontend/tests/pywebview-core.test.ts`; this repository has no
JavaScript test runner, so `ui-src` is checked by `tsc -b` and `oxlint` only.
