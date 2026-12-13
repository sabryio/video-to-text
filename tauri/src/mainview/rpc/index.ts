/**
 * Public entry point for the page's bridge.
 *
 *   import { orpc } from "./rpc";
 *   const info = await orpc.bootstrap();
 *   for await (const event of await orpc.watch_job({ jobId })) { ... }
 */

export { orpc } from "./client";
export { contract } from "../../shared/contract";
export { announceReady, link, whenReady } from "./transport";
