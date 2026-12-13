/**
 * The page side: a typed oRPC client whose messages travel over Electrobun's
 * transport.
 *
 * `RPCLink` is oRPC's message-port link, so calls, errors and async-generator
 * streams behave exactly as they do over any other oRPC transport. What is
 * specific to this package is the port underneath it.
 */

import { createORPCClient } from "@orpc/client";
import { RPCLink } from "@orpc/client/message-port";
import type { ClientContext } from "@orpc/client";

import {
	asMessagePort,
	createElectrobunPort,
	webviewChannelNames,
	type ChannelNames,
	type ElectrobunPort,
	type ElectrobunRpcLike,
} from "./channel";

export interface CreateClientOptions {
	/** The contract the client is typed by; only its type is used. */
	contract: unknown;
	/** The page-side RPC object (Electroview's `rpc`). */
	rpc: ElectrobunRpcLike;
	names?: ChannelNames;
}

export interface ElectrobunClient<TClient> {
	client: TClient;
	link: RPCLink<ClientContext>;
	port: ElectrobunPort;
	close(): void;
}

/**
 * Builds the client. The contract is passed for its type only: the client is
 * typed by it, and nothing is validated on this side that the server does not
 * validate again.
 */
export function createElectrobunClient<TClient>(
	options: CreateClientOptions,
): ElectrobunClient<TClient> {
	const port = createElectrobunPort(options.rpc, options.names ?? webviewChannelNames());

	const link = new RPCLink<ClientContext>({ port: asMessagePort(port) });

	const client = createORPCClient(link) as TClient;

	return {
		client,
		link,
		port,
		close() {
			port.close();
		},
	};
}
