import { describe, expect, test } from "bun:test";
import type { RouterContractClient } from "@orpc/contract";

import {
	DEFAULT_CHANNEL_NAMES,
	bunChannelNames,
	createElectrobunPort,
	loopbackPorts,
	webviewChannelNames,
	type ElectrobunRpcLike,
} from "../src/channel";
import { createElectrobunClient } from "../src/client";
import { serveOverElectrobun } from "../src/server";
import { contract } from "./fixtures/router";
import { router } from "./fixtures/router";

function pair() {
	const [bunSide, webviewSide] = loopbackPorts();
	const bunRpc: ElectrobunRpcLike = {
		send: { [DEFAULT_CHANNEL_NAMES.bunToWebview]: (payload) => bunSide.postMessage(payload) },
		addMessageListener: (name, listener) => {
			if (name !== DEFAULT_CHANNEL_NAMES.webviewToBun) return;
			bunSide.addEventListener("message", (event) => listener(event.data));
		},
	};
	const webviewRpc: ElectrobunRpcLike = {
		send: { [DEFAULT_CHANNEL_NAMES.webviewToBun]: (payload) => webviewSide.postMessage(payload) },
		addMessageListener: (name, listener) => {
			if (name !== DEFAULT_CHANNEL_NAMES.bunToWebview) return;
			webviewSide.addEventListener("message", (event) => listener(event.data));
		},
	};
	return { bunRpc, webviewRpc };
}

describe("the channel", () => {
	test("the two sides use opposite message names", () => {
		expect(webviewChannelNames()).toEqual({
			incoming: DEFAULT_CHANNEL_NAMES.bunToWebview,
			outgoing: DEFAULT_CHANNEL_NAMES.webviewToBun,
		});
		expect(bunChannelNames()).toEqual({
			incoming: DEFAULT_CHANNEL_NAMES.webviewToBun,
			outgoing: DEFAULT_CHANNEL_NAMES.bunToWebview,
		});
	});

	test("a message posted on one side arrives on the other, unwrapped", () => {
		const [left, right] = loopbackPorts();
		const received: unknown[] = [];
		right.addEventListener("message", (event) => received.push(event.data));
		left.postMessage("from the other side");
		expect(received).toEqual(["from the other side"]);
	});

	test("what goes on the wire is wrapped as { data }, so a payload is never a control message", () => {
		const sent: unknown[] = [];
		const port = createElectrobunPort(
			{ send: { out: (payload) => { sent.push(payload); } }, addMessageListener: () => {} },
			{ incoming: "in", outgoing: "out" },
		);
		port.postMessage("hello");
		expect(sent).toEqual([{ data: "hello" }]);
	});

	test("a missing send name is a clear error, not a silent no-op", () => {
		expect(() =>
			createElectrobunPort(
				{ send: {}, addMessageListener: () => {} },
				{ incoming: "in", outgoing: "orpc:server" },
			),
		).toThrow("no send.orpc:server");
	});

	test("a closed port delivers nothing more", () => {
		const received: unknown[] = [];
		const port = createElectrobunPort(
			{ send: { out: () => {} }, addMessageListener: () => {} },
			{ incoming: "in", outgoing: "out" },
		);
		port.addEventListener("message", (event) => received.push(event.data));
		port.close();
		expect(received).toEqual([]);
	});

	test("a listener that throws does not stop the next one", () => {
		const received: unknown[] = [];
		const port = createElectrobunPort(
			{ send: { out: () => {} }, addMessageListener: () => {} },
			{ incoming: "in", outgoing: "out" },
		);
		port.addEventListener("message", () => {
			throw new Error("bad listener");
		});
		port.addEventListener("message", (event) => received.push(event.data));
		port.postMessage("x");
		expect(received).toEqual([]);
	});
});

describe("over an in-process pair", () => {
	test("a typed call goes from the client through the contract to the handler and back", async () => {
		const { bunRpc, webviewRpc } = pair();
		const served = serveOverElectrobun({ router, rpc: bunRpc });
		const { client } = createElectrobunClient<RouterContractClient<typeof contract>>({
			contract,
			rpc: webviewRpc,
		});

		const greeting = await client.greet({ name: "Sabry" });

		expect(greeting).toEqual({ message: "hello Sabry", length: 5 });
		served.close();
	});

	test("a handler that throws comes back as an error the caller can catch", async () => {
		const { bunRpc, webviewRpc } = pair();
		const errors: unknown[] = [];
		const served = serveOverElectrobun({
			router,
			rpc: bunRpc,
			onError: (error) => errors.push(error),
		});
		const { client } = createElectrobunClient<RouterContractClient<typeof contract>>({
			contract,
			rpc: webviewRpc,
		});

		await expect(client.explode({ why: "no" })).rejects.toThrow();
		expect(errors.length).toBeGreaterThan(0);
		served.close();
	});

	test("an async generator arrives as a stream, in order", async () => {
		const { bunRpc, webviewRpc } = pair();
		const served = serveOverElectrobun({ router, rpc: bunRpc });
		const { client } = createElectrobunClient<RouterContractClient<typeof contract>>({
			contract,
			rpc: webviewRpc,
		});

		const stream = await client.count({ to: 3 });
		const seen: number[] = [];
		for await (const tick of stream) {
			seen.push(tick.index);
		}

		expect(seen).toEqual([1, 2, 3]);
		served.close();
	});

	test("a procedure the router does not have is an error, not a hang", async () => {
		const { bunRpc, webviewRpc } = pair();
		const served = serveOverElectrobun({ router, rpc: bunRpc });
		const { client } = createElectrobunClient<{ missing: (input: unknown) => Promise<unknown> }>({
			contract,
			rpc: webviewRpc,
		});

		await expect(client.missing({})).rejects.toThrow();
		served.close();
	});
});

