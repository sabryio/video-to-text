/**
 * The same three proofs over a real socket: a typed call, an error, and a stream.
 *
 * This is not the in-process pair. A Bun server upgrades a real WebSocket and the
 * client connects to it as a real WebSocket client, so the oRPC packets travel
 * through framing, buffering and async delivery the way they do when Electrobun's
 * loopback socket carries them. What is still not Electrobun here is the preload
 * inside the webview; that half is the one the README's ten-second check covers
 * on a machine that can open a window.
 *
 * The encoding below is this test's, not the package's: a socket carries strings,
 * and oRPC's message-port packets are strings or binary, so they are wrapped in
 * one JSON envelope with base64 for the binary case. Electrobun's own transport
 * does its own framing, which is why the package never sees this.
 */

import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import type { RouterContractClient } from "@orpc/contract";

import { DEFAULT_CHANNEL_NAMES, type ElectrobunRpcLike } from "../src/channel";
import { createElectrobunClient } from "../src/client";
import { serveOverElectrobun } from "../src/server";
import { contract, router } from "./fixtures/router";

type Wire = { k: "s" | "b"; v: string };

function encode(payload: unknown): string {
	const data = (payload as { data?: unknown }).data;
	const wire: Wire =
		typeof data === "string"
			? { k: "s", v: data }
			: { k: "b", v: Buffer.from(data as Uint8Array).toString("base64") };
	return JSON.stringify(wire);
}

function decode(raw: string | Buffer): { data: unknown } {
	const wire = JSON.parse(String(raw)) as Wire;
	return { data: wire.k === "s" ? wire.v : new Uint8Array(Buffer.from(wire.v, "base64")) };
}

/** A stand-in for the Bun-side Electrobun RPC object, over one socket. */
function bunRpcOver(socket: { send(data: string): void }): ElectrobunRpcLike & {
	receive(raw: string | Buffer): void;
} {
	const listeners: Array<(payload: unknown) => void> = [];
	return {
		send: {
			[DEFAULT_CHANNEL_NAMES.bunToWebview]: (payload) => socket.send(encode(payload)),
		},
		addMessageListener(name, listener) {
			if (name === DEFAULT_CHANNEL_NAMES.webviewToBun) listeners.push(listener);
		},
		receive(raw) {
			const payload = decode(raw);
			for (const listener of listeners) listener(payload);
		},
	};
}

/** A stand-in for the page-side Electrobun RPC object, over the same socket. */
function webviewRpcOver(socket: WebSocket): ElectrobunRpcLike {
	const listeners: Array<(payload: unknown) => void> = [];
	socket.addEventListener("message", (event) => {
		const payload = decode(event.data as string);
		for (const listener of listeners) listener(payload);
	});
	return {
		send: {
			[DEFAULT_CHANNEL_NAMES.webviewToBun]: (payload) => socket.send(encode(payload)),
		},
		addMessageListener(name, listener) {
			if (name === DEFAULT_CHANNEL_NAMES.bunToWebview) listeners.push(listener);
		},
	};
}

let server: ReturnType<typeof Bun.serve>;
let served: ReturnType<typeof serveOverElectrobun>;
let socket: WebSocket;

beforeAll(async () => {
	server = Bun.serve<{ bunRpc: ReturnType<typeof bunRpcOver> }>({
		port: 0,
		fetch(request, srv) {
			if (srv.upgrade(request, { data: undefined as never })) return undefined;
			return new Response("expected a websocket", { status: 426 });
		},
		websocket: {
			open(ws) {
				const bunRpc = bunRpcOver({
					send: (data) => ws.send(data),
				});
				ws.data = { bunRpc };
				served = serveOverElectrobun({ router, rpc: bunRpc });
			},
			message(ws, raw) {
				ws.data.bunRpc.receive(raw as string);
			},
		},
	});

	socket = new WebSocket(`ws://localhost:${server.port}`);
	await new Promise<void>((resolve, reject) => {
		socket.addEventListener("open", () => resolve(), { once: true });
		socket.addEventListener("error", () => reject(new Error("socket failed")), { once: true });
	});
	// The server's handler is created on open; give that frame a moment.
	await Bun.sleep(10);
});

afterAll(() => {
	socket?.close();
	served?.close();
	server?.stop(true);
});

describe("over a real WebSocket", () => {
	test("a typed call crosses the socket and comes back typed", async () => {
		const { client } = createElectrobunClient<RouterContractClient<typeof contract>>({
			contract,
			rpc: webviewRpcOver(socket),
		});

		const greeting = await client.greet({ name: "Sabry" });

		expect(greeting).toEqual({ message: "hello Sabry", length: 5 });
	});

	test("an error crosses the socket as an error, not as a value", async () => {
		const { client } = createElectrobunClient<RouterContractClient<typeof contract>>({
			contract,
			rpc: webviewRpcOver(socket),
		});

		await expect(client.explode({ why: "no" })).rejects.toThrow();
	});

	test("a stream crosses the socket one item at a time, in order", async () => {
		const { client } = createElectrobunClient<RouterContractClient<typeof contract>>({
			contract,
			rpc: webviewRpcOver(socket),
		});

		const stream = await client.count({ to: 4 });
		const seen: number[] = [];
		for await (const tick of stream) {
			seen.push(tick.index);
		}

		expect(seen).toEqual([1, 2, 3, 4]);
	});
});
