/**
 * Public entry point for the RPC layer.
 *
 * Import `orpc` anywhere in the app to call bridge.py procedures with full
 * type-safety derived from the contract:
 *
 *   import { orpc } from "@/rpc";
 *
 *   const info = await orpc.bootstrap();
 *   const stream = await orpc.watch_job({ jobId }, { signal });
 *   for await (const event of stream) { ... }
 */

import { createORPCClient } from "@orpc/client";
import type { RouterContractClient } from "@orpc/contract";

import { contract } from "./contract";
import { PywebviewLink } from "./link";

export { contract } from "./contract";
// The transport is reusable: another app can build its own client with
// `createORPCClient(new PywebviewLink({...}))` and its own contract.
export { PywebviewLink } from "./link";
export type { LinkOptions } from "./link";
export {
  BridgeAbortError,
  BridgeMethodError,
  BridgeNotReadyError,
  BridgeProtocolError,
  BridgeTimeoutError,
} from "./pywebview-core";

// The link options are written out with their documented defaults (see
// `DEFAULT_LINK_OPTIONS` in ./pywebview-core) so the wiring is visible here.
// Same behaviour as `new PywebviewLink()`: every value below is the default.
// The function-valued options (getApi, resolveMethod, subscribeState,
// awaitState, onFrameGap) keep their built-in defaults.
export const orpc: RouterContractClient<typeof contract> = createORPCClient(
  new PywebviewLink({
    readyMethod: "sub_ready",
    cancelMethod: "sub_cancel",
    frameStateKey: "orpc_frame",
    subKey: "$orpc",
    subValue: "subscription",
    callTimeoutMs: 0,
    streamReadyTimeoutMs: 15_000,
    maxBufferedFrames: 1024,
    retry: { attempts: 2, delayMs: 100 },
  }),
);
