# orpc-tauri

oRPC over Tauri's own IPC: one contract, a typed client in the webview, and a
router in Rust, with the calls travelling as Tauri commands and a streaming
procedure's frames as Tauri events.

This package has nothing of the video app in it. It depends on `@orpc/client` and
`@orpc/contract` and on nothing else — not on Tauri's JavaScript API, not on any
of the existing oRPC-on-Tauri projects.

## Why it exists, and why it is ours

oRPC has adapters for HTTP, WebSocket, message ports, Electron and workers, and
none for Tauri. Two third-party projects do exist — `tauri-plugin-orpc` for the
Rust side and a JSR link package — and they were deliberately not used: the
decision for this repository was to write the adapter here, so what it does is
visible in the tree rather than trusted from outside.

The hard part is not oRPC. It is that Tauri gives two mechanisms and no third:

- a **command** is `invoke(name, args)` and answers exactly once;
- an **event** is a push that nothing answers.

oRPC needs a call that returns and, for a streaming procedure, a call that keeps
sending after it returned. So the adapter has to carry a correlation id across
both mechanisms, and the rule that keeps them apart is two separate namespaces
rather than a convention:

| | ids | where they may appear |
| --- | --- | --- |
| calls | `c-1`, `c-2`, … | a command's arguments, and that command's return value |
| streams | `s-1`, `s-2`, … | an event's payload, and nowhere else |

A call is resolved by the return value of the invoke it made and by nothing else.
The link refuses a response whose `id` is not the one it sent, refuses a stream id
that is not in the stream namespace, and ignores any frame whose `stream` is not
the stream it is reading. Both of the failure cases are tested rather than
asserted.

## The wire

Page → host, on the command `orpc`:

```json
{ "id": "c-1", "path": ["greet"], "input": { "name": "Sabry" } }
```

The host answers one of:

```json
{ "id": "c-1", "ok": true, "value": { "message": "hello Sabry", "length": 5 } }
{ "id": "c-1", "ok": false, "error": { "code": "NOT_FOUND", "message": "no procedure greet" } }
{ "id": "c-1", "ok": true, "stream": "s-1" }
```

Host → page, on the event `orpc:stream`:

```json
{ "stream": "s-1", "seq": 1, "frame": { "kind": "value", "value": { "index": 1 } } }
{ "stream": "s-1", "seq": 2, "frame": { "kind": "error", "error": { "code": "…", "message": "…" } } }
{ "stream": "s-1", "seq": 3, "frame": { "kind": "end" } }
```

Page → host, on the command `orpc_cancel`, when the page gives up on a stream:

```json
{ "stream": "s-1" }
```

## Use it

Page:

```ts
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { createORPCClient } from "@orpc/client";
import type { RouterContractClient } from "@orpc/contract";
import { TauriLink } from "orpc-tauri";
import type { contract } from "./contract";

const client: RouterContractClient<typeof contract> = createORPCClient(
  new TauriLink({ invoke, listen }),
);

const greeting = await client.greet({ name: "Sabry" });
for await (const tick of await client.count({ to: 3 })) { /* … */ }
```

Rust: three things to provide, and `src-tauri/src/orpc.rs` in this repository is
the working shape of all three — the `orpc` command, the `orpc_cancel` command,
and the `orpc:stream` event.

## What was proven here, and what was not

Proven on this machine, `bun test`, 14 tests:

- **A typed call** over the command mechanism: `greet({ name: "Sabry" })` returns
  `{ message: "hello Sabry", length: 5 }`, in-process and again over a **real
  WebSocket** where a command is one frame kind and an event is another.
- **An error**: a handler that throws comes back as a rejection carrying the
  host's `code`, and a procedure the host does not have is `NOT_FOUND`, not a
  hang.
- **A stream**: an async generator's items arrive as events, in order, and the
  end frame ends the iterator; an error frame rejects it after the items that did
  arrive.
- **The correlation itself**: a frame carrying a call's id reaches no stream and
  resolves no call (tested in-process and over the socket, with a late reply and
  a pushed frame naming the same id); a response for a different call is refused;
  a stream id in the call namespace is refused; giving up on a stream sends
  `orpc_cancel` and the host stops.

Not proven here, and this is the bigger half:

- **The Rust side has not been compiled.** Tauri's Linux build links against
  webkit2gtk-4.1, and this machine has neither its runtime nor its development
  packages, so `cargo check` on the Tauri crate stops in `tauri-build` before any
  of our code is looked at. The peer in the tests above is TypeScript standing in
  for Rust, on the same wire.
- **No window has been opened**, so nothing here has been seen working in a
  real webview.
- **The app is not wired to this package yet.** The video app in this repository
  still calls its own commands; moving it onto this package is the next commit,
  and until it lands the package is proven by its own tests only.

## Limits worth knowing

- One stream per procedure call. A procedure that returns a stream is a
  generator; a procedure that returns a value is a function. There is no
  half-stream, and there is no way for a call to start two.
- Frames carry a `seq`, and the link does not reorder or deduplicate on it: the
  event channel delivers in order, and a gap is a bug in the host rather than
  something the page can repair.
- Nothing in the wire carries a token or a secret. The security boundary is
  Tauri's: the capability file decides which commands the page may invoke at all,
  and this package's two commands are ordinary Tauri commands.
