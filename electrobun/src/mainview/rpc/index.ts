/**
 * Public entry point for the RPC layer.
 *
 * Import `orpc` anywhere in the app to call the main process with full
 * type-safety derived from the shared contract:
 *
 *   const info = await orpc.bootstrap();
 *   const stream = await orpc.watch_job({ jobId });
 *   for await (const event of stream) { ... }
 */

import { createORPCClient } from "@orpc/client";
import type { RouterContractClient } from "@orpc/contract";

import { contract } from "../../shared/contract";
import { ElectrobunLink } from "./link";

export { contract } from "../../shared/contract";
export { ElectrobunLink } from "./link";
export { announceReady, whenReady } from "./transport";
export {
	BridgeAbortError,
	BridgeMethodError,
	BridgeNotReadyError,
	BridgeProtocolError,
	BridgeTimeoutError,
} from "./core";

export const orpc: RouterContractClient<typeof contract> = createORPCClient(
	new ElectrobunLink(),
);
