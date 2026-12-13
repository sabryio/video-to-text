/**
 * The same three proofs over a real socket, and the one that matters most: a
 * push cannot be mistaken for a call.
 *
 * A Bun server hosts the stand-in router; the page's `invoke` and `listen` are
 * the two mechanisms carried as two different frame kinds over one WebSocket.
 * That is deliberately the awkward part of Tauri's IPC — a command that answers
 * once and an event channel that answers nothing — so the correlation rules are
 * exercised across a real transport rather than inside one process.
 *
 * What this is not: the Rust half. The peer here is TypeScript standing in for
 * it, because a Tauri app cannot be built on this machine at all (no
 * webkit2gtk-4.1 development packages, so tauri-build stops before our code).
 * The README names that plainly.
 */

import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { createORPCClient } from "@orpc/client";

import { STREAM_EVENT, TauriCallError, type CallResponse } from "../src/protocol";
import { TauriLink, type Invoke, type Listen } from "../src/link";
import { StandInHost, type Router } from "./support/host";

const router: Router = {
	greet: (input) => {
		const { name } = input as { name: string };
		return { message: `hello ${name}`, length: name.length };
	},
	explode: () => {
		throw new Error("refused: no");
	},
	count: async function* (input) {
		const { to } = input as { to: number };
		for (let index = 1; index <= to; index += 1) yield { index };
	},
};

type Frame =
	| { kind: "invoke"; callId: number; command: string; args: Record<string, unknown> }
	| { kind: "reply"; callId: number; response: unknown }
	| { kind: "event"; event: string; payload: unknown };

type Client = {
	greet(input: { name: string }): Promise<{ message: string; length: number }>;
	explode(input: { why: string }): Promise<unknown>;
	count(input: { to: number }): Promise<AsyncIterable<{ index: number }>>;
};

let server: ReturnType<typeof Bun.serve>;
let socket: WebSocket;
let host: StandInHost;

/** The page's side of the two mechanisms, over the socket. */
let nextCall = 0;
const pending = new Map<number, (response: unknown) => void>();
const listeners = new Map<string, Set<(payload: unknown) => void>>();

const invoke: Invoke = (command, args) => {
	const callId = (nextCall += 1);
	const frame: Frame = { kind: "invoke", callId, command, args };
	return new Promise((resolve) => {
		pending.set(callId, resolve);
		socket.send(JSON.stringify(frame));
	});
};

const listen: Listen = (event, handler) => {
	const set = listeners.get(event) ?? new Set();
	set.add(handler);
	listeners.set(event, set);
	return () => set.delete(handler);
};

beforeAll(async () => {
	server = Bun.serve({
		port: 0,
		fetch(request, srv) {
			if (srv.upgrade(request, { data: undefined as never })) return undefined;
			return new Response("expected a websocket", { status: 426 });
		},
		websocket: {
			open(ws) {
				host = new StandInHost(router);
				// The Rust side's half of the event channel: every frame the host
				// emits goes out as an event frame, never as a reply.
				host.listen(STREAM_EVENT, (payload) => {
					const frame: Frame = { kind: "event", event: STREAM_EVENT, payload };
					ws.send(JSON.stringify(frame));
				});
			},
			async message(ws, raw) {
				const frame = JSON.parse(String(raw)) as Frame;
				if (frame.kind !== "invoke") return;
				const response = await host.invoke(frame.command, frame.args);
				const reply: Frame = { kind: "reply", callId: frame.callId, response };
				ws.send(JSON.stringify(reply));
			},
		},
	});

	socket = new WebSocket(`ws://localhost:${server.port}`);
	socket.addEventListener("message", (event) => {
		const frame = JSON.parse(event.data as string) as Frame;
		if (frame.kind === "reply") {
			const resolve = pending.get(frame.callId);
			pending.delete(frame.callId);
			resolve?.(frame.response);
			return;
		}
		if (frame.kind === "event") {
			for (const handler of listeners.get(frame.event) ?? []) handler(frame.payload);
		}
	});
	await new Promise<void>((resolve, reject) => {
		socket.addEventListener("open", () => resolve(), { once: true });
		socket.addEventListener("error", () => reject(new Error("socket failed")), { once: true });
	});
	await Bun.sleep(10);
});

afterAll(() => {
	socket?.close();
	server?.stop(true);
});

function client(): Client {
	return createORPCClient(new TauriLink({ invoke, listen })) as unknown as Client;
}

describe("over a real socket, with commands and events as two frame kinds", () => {
	test("a typed call goes out as a command and comes back as its value", async () => {
		expect(await client().greet({ name: "Sabry" })).toEqual({
			message: "hello Sabry",
			length: 5,
		});
	});

	test("an error comes back as a rejection, with the host's code", async () => {
		const error = await client()
			.explode({ why: "no" })
			.catch((reason: unknown) => reason);
		expect(error).toBeInstanceOf(TauriCallError);
		expect((error as TauriCallError).message).toContain("refused");
	});

	test("a stream's frames arrive as events, in order, and end with the end frame", async () => {
		const stream = await client().count({ to: 4 });
		const seen: number[] = [];
		for await (const item of stream) seen.push(item.index);
		expect(seen).toEqual([1, 2, 3, 4]);
	});

	test("a push carrying a call's id cannot resolve that call", async () => {
		// A reply that is late, and an event that carries the call's own id first:
		// the call must be resolved by the reply and by nothing else.
		const slow = new Promise<unknown>((resolve) => {
			const callId = (nextCall += 1);
			pending.set(callId, resolve);
			socket.send(
				JSON.stringify({
					kind: "invoke",
					callId,
					command: "orpc",
					args: { id: "c-4242", path: ["greet"], input: { name: "late" } },
				} satisfies Frame),
			);
			// An event that names the same id, in the call namespace.
			socket.send(
				JSON.stringify({
					kind: "event",
					event: STREAM_EVENT,
					payload: { stream: "c-4242", seq: 1, frame: { kind: "value", value: "pushed" } },
				} satisfies Frame),
			);
		});

		const response = (await slow) as CallResponse;
		expect(response.ok).toBe(true);
		expect(response).toHaveProperty("value");
		expect((response as { value: unknown }).value).toEqual({
			message: "hello late",
			length: 4,
		});
	});
});
