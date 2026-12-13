/**
 * oRPC over Electrobun's own RPC transport.
 *
 * One contract gives a typed client in the webview and a typed handler on Bun,
 * and the messages travel over the channel Electrobun already owns — the
 * encrypted loopback socket with a per-view token, or the native bridge — rather
 * than over a second HTTP surface.
 *
 * Bun side:
 *
 *   import { BrowserView, BrowserWindow } from "electrobun/main";
 *   import { serveOverElectrobun } from "orpc-electrobun";
 *   import { router } from "./router";
 *
 *   const rpc = BrowserView.defineRPC({ handlers: { requests: {}, messages: {} } });
 *   const window = new BrowserWindow({ rpc, ... });
 *   serveOverElectrobun({ router, rpc: window.webview.rpc });
 *
 * Page side:
 *
 *   import { createElectrobunClient } from "orpc-electrobun";
 *   import type { contract } from "./contract";
 *   import { rpc } from "./rpc";
 *
 *   const { client } = createElectrobunClient<RouterContractClient<typeof contract>>({
 *     contract,
 *     rpc,
 *   });
 *   const greeting = await client.greet({ name: "Sabry" });
 *
 * The RPC schema on both sides needs the two message names in
 * DEFAULT_CHANNEL_NAMES (`orpc:client` in, `orpc:server` out on the Bun side).
 */

export {
	DEFAULT_CHANNEL_NAMES,
	bunChannelNames,
	createElectrobunPort,
	loopbackPorts,
	webviewChannelNames,
} from "./channel";
export type {
	ChannelNames,
	ElectrobunPort,
	ElectrobunRpcLike,
	MessageLikeEvent,
} from "./channel";
export { serveOverElectrobun } from "./server";
export type { ServeOptions, ServedOverElectrobun } from "./server";
export { createElectrobunClient } from "./client";
export type { CreateClientOptions, ElectrobunClient } from "./client";
