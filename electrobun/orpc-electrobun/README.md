# orpc-electrobun

oRPC over [Electrobun](https://electrobun.dev)'s own RPC transport.

One contract gives you a typed client in the webview and a typed handler on Bun,
and the messages travel over the channel Electrobun already owns — the encrypted
loopback socket with a per-view token, or the native bridge when
`rpcTransport: "native"` is set — rather than over a second HTTP surface. oRPC
keeps what makes it worth having: one contract, validated input and output,
errors that are errors, async generators as streams, and a client typed on both
ends.

This package has nothing of the video app in it. Copy the directory into another
Electrobun project and it works there; it depends on `@orpc/client`,
`@orpc/contract` and `@orpc/server` and on nothing else. It does not import
`electrobun` at all: the RPC object is typed structurally, so the package does
not have to track Electrobun's devkit layout.

## Why this exists

oRPC has adapters for HTTP, WebSocket, workers, Electron and message ports, and
none for Electrobun (there is an open request for one, middleapi/orpc#1651). The
message-port adapter is the right shape to start from: Electrobun's transport is
already a message channel — `send.<name>(payload)` out,
`addMessageListener(name, handler)` in — so what is missing is only a port over
it. That is `src/channel.ts`, and it is small on purpose.

It is also not a second RPC layer. In an app that already uses Electrobun's
typed RPC for window plumbing, oRPC rides on that same transport for the
procedures that want a contract; it does not open its own socket, and it does not
replace the RPC calls the window already makes.

## Use it

Both sides need two message names in their Electrobun RPC schema — the two in
`DEFAULT_CHANNEL_NAMES`, `orpc:client` (page → Bun) and `orpc:server` (Bun →
page):

```ts
// shared: the schema both sides compile against
export interface AppRPC {
  bun: RPCSchema<{
    requests: Record<string, never>;
    messages: { "orpc:client": { data: unknown } };
  }>;
  webview: RPCSchema<{
    requests: Record<string, never>;
    messages: { "orpc:server": { data: unknown } };
  }>;
}
```

Bun side, once per window, before the page loads:

```ts
import { BrowserView, BrowserWindow } from "electrobun/main";
import { serveOverElectrobun } from "orpc-electrobun";
import { router } from "./router";

const rpc = BrowserView.defineRPC<AppRPC>({ handlers: { requests: {}, messages: {} } });
const window = new BrowserWindow({ rpc, url: "views://mainview/index.html", ... });

serveOverElectrobun({
  router,
  rpc: window.webview.rpc,
  context: { windowId: window.id },
  onError: (error) => console.error(error),
});
```

Page side:

```ts
import { createElectrobunClient } from "orpc-electrobun";
import type { RouterContractClient } from "@orpc/contract";
import type { contract } from "../shared/contract";
import { rpc } from "./rpc"; // your Electroview's rpc object

const { client } = createElectrobunClient<RouterContractClient<typeof contract>>({
  contract,
  rpc,
});

const greeting = await client.greet({ name: "Sabry" });   // typed, both ends
for await (const tick of await client.count({ to: 3 })) { /* a stream */ }
```

A router is an ordinary oRPC router (`@orpc/server`): procedures, middleware,
`.input()`/`.output()` schemas, async generators. The package adds no vocabulary
of its own.

## What was proven here, and what was not

Proven on the machine this was written on (`bun test`, 13 tests):

- **A typed call**: `client.greet({ name: "Sabry" })` through the contract to the
  handler in Bun and back, `{ message: "hello Sabry", length: 5 }` — over an
  in-process pair and again over a **real WebSocket** with a Bun server and a
  Bun client.
- **An error**: a handler that throws comes back as a rejection on the client,
  over both transports, and reaches `onError` on the server side. A procedure the
  router does not have is an error too, not a hang.
- **A stream**: an async generator procedure arrives as an async iterable, one
  item at a time, in order, over both transports.
- The port itself: a payload is wrapped as `{ data }` so a value can never be
  read as a control message; a closed port delivers nothing; a listener that
  throws does not stop the next one; a schema missing one of the two message
  names fails with a sentence that names it.

Not proven here: **the preload half inside a real webview**. This box cannot open
an Electrobun window (its Linux core needs WebKitGTK 4.1 and the box has 4.0),
so the `Electroview` side of the socket was stood in for by a WebSocket client
with the same two message names. Everything above the preload is the code that
ran; the preload itself is Electrobun's, and the ten-second check below is how to
see the pair work on a machine that can open the window.

So: the adapter was proven over a real socket between a server and a client, not
over Electrobun's socket with its preload. The README of the app this came from
says the same thing in the same words, so the two do not drift.

Two more sentences the app's author asked for, because they are the honest
version:

- **Requests go through the contract; pushes do not.** The app pushes two state
  values to its page (`vtt_file`, `vtt_error`) and the page signals `pageReady`,
  and those stay on Electrobun's own messages. A push is not a call, and putting
  one through a request/response contract to prove a point would make the app
  worse to use. So the contract covers the eleven procedures, and the messages
  cover the three one-way values.
- **The stream path is proven by this package's tests, not by the app's use of
  it.** The app's `watch_job` is an oRPC stream and its router test drains it over
  a loopback pair, but no window has opened here, so what proves the streaming
  adapter is `tests/channel.test.ts` and `tests/websocket.test.ts` in this
  directory.

## The ten-second check, on Windows 11 (or any machine that can open the window)

The video app in this repository is wired to this package: its eleven procedures
are served by an oRPC router and its page calls them with a client built here, so
this check exercises the real pair rather than a demo. The check is:

1. In the app's `electrobun/` directory: `hutch run install`, then `hutch run dev`.
2. The window opens. The page calls `bootstrap` through the package as it starts.
3. Look at the model list: every model shows a size, and the ones that are not
   downloaded say **"not downloaded"** next to them, while the one the app is
   starting on does not.

Expected, if the pair is working:

```
tiny — Fastest, lower accuracy (75 MB)
base — Fast, moderate accuracy — not downloaded (145 MB)
small — Balanced speed and accuracy — not downloaded (484 MB)
medium — Default: higher accuracy, much slower — not downloaded (1530 MB)
large-v3 — Best accuracy, slowest — not downloaded (3090 MB)
```

That list is not in the page. It is the answer to an oRPC call that crossed the
window boundary and came back typed; the "not downloaded" half is decided in Bun,
by looking at the disk. If the window shows an empty model list, or a red status
line saying `Failed to load settings`, the pair is not working and the error text
says where it stopped.

## Layout

```
src/channel.ts   the port over an Electrobun RPC object, and the two message names
src/server.ts    RPCHandler (oRPC's message-port handler) on a Bun-side port
src/client.ts    RPCLink (oRPC's message-port link) + createORPCClient on a page-side port
src/index.ts     the public surface
tests/           a contract and router of the package's own, the port tests, the
                 in-process round trip, and the same three proofs over a real socket
```

## Limits worth knowing

- One port per window. A second window needs its own `serveOverElectrobun` call
  with its own RPC object; the handler keeps peers per port.
- Binary payloads are supported (oRPC serializes to string or binary), but
  `experimental_transfer` is not wired: Electrobun's messages are structured-clone
  payloads, not transferable-object channels.
- The RPC schema's two message names have to exist on both sides. That is a
  compile-time requirement, not a runtime one, which is why it is the first thing
  the README shows.
