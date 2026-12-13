/**
 * A message port on top of an Electrobun RPC object.
 *
 * Electrobun's transport is already a message channel: `send.<name>(payload)`
 * out, `addMessageListener(name, handler)` in, on both sides of the webview
 * boundary, with the encryption, the per-view token and the native-bridge
 * fallback handled by Electrobun's core. oRPC's message-port adapter wants
 * exactly that shape — `postMessage` and an `addEventListener("message")` — so
 * this file is the whole of the glue, and nothing above it needs to know which
 * side of the boundary it is on.
 *
 * Two message names are used, one per direction, so a reply can never be
 * mistaken for a request:
 *
 *   page → Bun   rpc.send[outgoing]({ data })
 *   Bun → page   rpc.send[outgoing]({ data })
 *
 * Both sides construct the port with the names swapped.
 */

import type { SupportedMessagePort } from "@orpc/client/message-port";

/** One message, sent by name. */
export type SendFunction = (payload: unknown) => void | PromiseLike<void>;

/** The slice of an Electrobun RPC object this adapter needs. */
export interface ElectrobunRpcLike {
	/**
	 * Electrobun's send proxy, `rpc.send.<name>(payload)`. It is a callable
	 * object with a property per message name, so both shapes are accepted here
	 * and resolved once in createElectrobunPort.
	 */
	send: Record<string, SendFunction> | ((...args: never[]) => unknown);
	addMessageListener: (name: string, listener: (payload: unknown) => void) => void;
	removeMessageListener?: (name: string, listener: (payload: unknown) => void) => void;
}

export interface ChannelNames {
	/** The message name this side listens on. */
	incoming: string;
	/** The message name this side sends on. */
	outgoing: string;
}

/** The two names a pair of ports must agree on, from each side's point of view. */
export const DEFAULT_CHANNEL_NAMES = {
	/** What the Bun side sends, and the page listens on. */
	bunToWebview: "orpc:server",
	/** What the page sends, and the Bun side listens on. */
	webviewToBun: "orpc:client",
} as const;

/** What the page passes when it builds its port. */
export function webviewChannelNames(): ChannelNames {
	return { incoming: DEFAULT_CHANNEL_NAMES.bunToWebview, outgoing: DEFAULT_CHANNEL_NAMES.webviewToBun };
}

/** What the Bun side passes when it builds its port. */
export function bunChannelNames(): ChannelNames {
	return { incoming: DEFAULT_CHANNEL_NAMES.webviewToBun, outgoing: DEFAULT_CHANNEL_NAMES.bunToWebview };
}

export interface MessageLikeEvent {
	data: unknown;
}

type MessageListener = (event: MessageLikeEvent) => void;

/** The port oRPC's message-port adapter accepts. */
export interface ElectrobunPort {
	postMessage(data: unknown): void;
	addEventListener(type: "message", listener: MessageListener): void;
	removeEventListener(type: "message", listener: MessageListener): void;
	/** Stops delivery in both directions; oRPC's close handling calls this. */
	close(): void;
}

/**
 * The port as oRPC's message-port adapter types it.
 *
 * The adapter only ever uses postMessage and addEventListener("message"), which
 * this port has; the DOM's MessagePort type also carries the rest of EventTarget,
 * which a port on top of a typed RPC channel has no use for. One cast, named here,
 * rather than a wider port that pretends to be something it is not.
 */
export function asMessagePort(port: ElectrobunPort): SupportedMessagePort {
	return port as unknown as SupportedMessagePort;
}

/**
 * Builds a port over an Electrobun RPC object.
 *
 * The payload Electrobun carries is `{ data }` rather than the bare value: an
 * RPC message with no payload of its own is easy to confuse with a control
 * message, and one wrapper keeps the wire shape obvious in a packet capture.
 */
export function createElectrobunPort(
	rpc: ElectrobunRpcLike,
	names: ChannelNames = webviewChannelNames(),
): ElectrobunPort {
	const listeners = new Set<MessageListener>();
	let closed = false;

	const deliver = (payload: unknown): void => {
		if (closed) return;
		const data =
			payload !== null && typeof payload === "object" && "data" in payload
				? (payload as { data: unknown }).data
				: payload;
		for (const listener of [...listeners]) {
			try {
				listener({ data });
			} catch {
				// one faulty listener must not stop the others
			}
		}
	};

	// Electrobun's send is a proxy: callable, and with one property per message
	// name. The property wins when it exists, because that is the documented
	// call shape; the callable form is the fallback for a hand-written stand-in.
	const sendTable = rpc.send as unknown as Record<string, SendFunction> &
		((name: string, payload?: unknown) => void);
	const named = sendTable[names.outgoing];
	const send: SendFunction =
		typeof named === "function"
			? (payload) => named(payload)
			: (payload) => sendTable(names.outgoing, payload);
	if (typeof named !== "function" && typeof sendTable !== "function") {
		throw new Error(
			`the Electrobun RPC object has no send.${names.outgoing}; ` +
				"add it to the RPC schema on both sides",
		);
	}

	rpc.addMessageListener(names.incoming, deliver);

	return {
		postMessage(data: unknown): void {
			if (closed) return;
			send({ data });
		},
		addEventListener(type: "message", listener: MessageListener): void {
			if (type !== "message") return;
			listeners.add(listener);
		},
		removeEventListener(type: "message", listener: MessageListener): void {
			if (type !== "message") return;
			listeners.delete(listener);
		},
		close(): void {
			closed = true;
			listeners.clear();
		},
	};
}

/**
 * Connects two ports to each other in one process. Only used by the tests: in an
 * app the pair is the webview boundary, not a function call.
 */
export function loopbackPorts(): [ElectrobunPort, ElectrobunPort] {
	const left: Set<MessageListener> = new Set();
	const right: Set<MessageListener> = new Set();
	const make = (own: Set<MessageListener>, other: Set<MessageListener>): ElectrobunPort => ({
		postMessage(data: unknown) {
			for (const listener of [...other]) listener({ data });
		},
		addEventListener(type: "message", listener: MessageListener) {
			if (type === "message") own.add(listener);
		},
		removeEventListener(type: "message", listener: MessageListener) {
			if (type === "message") own.delete(listener);
		},
		close() {
			own.clear();
		},
	});
	return [make(left, right), make(right, left)];
}
