/**
 * The Bun side: an oRPC router served over Electrobun's transport.
 *
 * `RPCHandler` is oRPC's own message-port handler — the adapter that carries the
 * RPC protocol over a channel rather than over HTTP — so this file only builds
 * the channel and hands it over. Everything oRPC promises (procedures, input and
 * output validation, error mapping, async generators as streams) comes from oRPC,
 * not from here.
 */

import { RPCHandler } from "@orpc/server/message-port";
import type { Router } from "@orpc/server";

import {
	asMessagePort,
	bunChannelNames,
	createElectrobunPort,
	type ChannelNames,
	type ElectrobunPort,
	type ElectrobunRpcLike,
} from "./channel";

export interface ServeOptions<TContext extends Record<string, unknown>> {
	router: Router<TContext>;
	/** The Bun-side RPC object of the window (BrowserView or BrowserWindow). */
	rpc: ElectrobunRpcLike;
	names?: ChannelNames;
	/** Per-call context: the window's id, the sender, whatever the app has. */
	context?: TContext | ((request: unknown) => TContext | Promise<TContext>);
	/** Called for every error oRPC raises, before it is answered. */
	onError?: (error: unknown) => void;
}

export interface ServedOverElectrobun {
	handler: RPCHandler<Record<string, unknown>>;
	port: ElectrobunPort;
	/** Detaches the channel; the handler keeps no peers afterwards. */
	close(): void;
}

/**
 * Wires a router to one window's RPC object. Call it once per window, after the
 * window exists and before the page is loaded, so no early message is dropped.
 */
export function serveOverElectrobun<TContext extends Record<string, unknown>>(
	options: ServeOptions<TContext>,
): ServedOverElectrobun {
	const handler = new RPCHandler(options.router, {
		interceptors: options.onError
			? [
					async ({ next }) => {
						try {
							return await next();
						} catch (error) {
							options.onError?.(error);
							throw error;
						}
					},
				]
			: [],
	});

	const port = createElectrobunPort(options.rpc, options.names ?? bunChannelNames());

	const portForOrpc = asMessagePort(port);
	const context = options.context;
	handler.upgrade(portForOrpc, {
		context: (request: unknown): TContext | Promise<TContext> => {
			if (typeof context === "function") return context(request);
			return (context ?? {}) as TContext;
		},
	});

	return {
		handler,
		port,
		close() {
			void handler.close(portForOrpc);
			port.close();
		},
	};
}
