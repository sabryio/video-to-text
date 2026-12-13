import { describe, expect, test } from "bun:test";
import { createORPCClient } from "@orpc/client";

import { STREAM_EVENT, TauriCallError, TauriProtocolError } from "../src/protocol";
import { TauriLink } from "../src/link";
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
	broken: async function* () {
		yield { index: 1 };
		throw new Error("the middle fell out");
	},
};

type Client = {
	greet(input: { name: string }): Promise<{ message: string; length: number }>;
	explode(input: { why: string }): Promise<unknown>;
	count(input: { to: number }): Promise<AsyncIterable<{ index: number }>>;
	broken(input: Record<string, never>): Promise<AsyncIterable<{ index: number }>>;
	missing(input: Record<string, never>): Promise<unknown>;
};

function client(host: StandInHost): Client {
	const link = new TauriLink({ invoke: host.invoke, listen: host.listen });
	return createORPCClient(link) as unknown as Client;
}

describe("a call over the command", () => {
	test("a typed call goes out as one command and comes back as its value", async () => {
		const host = new StandInHost(router);
		const greeting = await client(host).greet({ name: "Sabry" });
		expect(greeting).toEqual({ message: "hello Sabry", length: 5 });
	});

	test("a handler that throws comes back as a rejection with its code", async () => {
		const host = new StandInHost(router);
		const error = await client(host)
			.explode({ why: "no" })
			.catch((reason: unknown) => reason);
		expect(error).toBeInstanceOf(TauriCallError);
		expect((error as TauriCallError).code).toBe("HANDLER_ERROR");
		expect((error as TauriCallError).message).toContain("refused");
	});

	test("a procedure the host does not have is NOT_FOUND, not a hang", async () => {
		const host = new StandInHost(router);
		const error = await client(host)
			.missing({})
			.catch((reason: unknown) => reason);
		expect((error as TauriCallError).code).toBe("NOT_FOUND");
	});

	test("a response for a different call is refused, not passed off as a value", async () => {
		const link = new TauriLink({
			invoke: async () => ({ id: "c-999", ok: true, value: "wrong call" }),
			listen: () => () => {},
		});
		const wrong = createORPCClient(link) as unknown as Client;
		await expect(wrong.greet({ name: "x" })).rejects.toBeInstanceOf(TauriProtocolError);
	});

	test("a stream id in the call namespace is refused", async () => {
		const link = new TauriLink({
			invoke: async () => ({ id: "c-1", ok: true, stream: "c-1" }),
			listen: () => () => {},
		});
		const wrong = createORPCClient(link) as unknown as Client;
		await expect(wrong.greet({ name: "x" })).rejects.toBeInstanceOf(TauriProtocolError);
	});
});

describe("a stream over the event channel", () => {
	test("frames arrive in order and the end frame ends the iterator", async () => {
		const host = new StandInHost(router);
		const stream = await client(host).count({ to: 3 });
		const seen: number[] = [];
		for await (const item of stream) seen.push(item.index);
		expect(seen).toEqual([1, 2, 3]);
	});

	test("an error frame rejects the iterator with the host's error", async () => {
		const host = new StandInHost(router);
		const stream = await client(host).broken({});
		const seen: number[] = [];
		await expect(
			(async () => {
				for await (const item of stream) seen.push(item.index);
			})(),
		).rejects.toBeInstanceOf(TauriCallError);
		expect(seen).toEqual([1]);
	});

	test("a frame carrying a call id cannot reach a stream", async () => {
		const host = new StandInHost(router);
		const stream = await client(host).count({ to: 1 });
		const iterator = stream as AsyncIterable<{ index: number }> & AsyncIterator<{ index: number }>;

		// A well-formed frame, but on a call id instead of the stream's: it must be
		// ignored - no value, and no end either.
		host.emit(STREAM_EVENT, {
			stream: "c-1",
			seq: 1,
			frame: { kind: "value", value: { index: 99 } },
		});
		host.emit(STREAM_EVENT, { stream: "c-1", seq: 2, frame: { kind: "end" } });

		const first = await iterator.next();
		expect(first.value).toEqual({ index: 1 });

		const rest: number[] = [];
		for (let next = await iterator.next(); !next.done; next = await iterator.next()) {
			rest.push((next.value as { index: number }).index);
		}
		expect(rest).toEqual([]);
	});

	test("a frame for another stream is ignored", async () => {
		const host = new StandInHost(router);
		const iterator = (await client(host).count({ to: 1 })) as AsyncIterable<{ index: number }> & AsyncIterator<{ index: number }>;
		host.emit(STREAM_EVENT, { stream: "s-99", seq: 1, frame: { kind: "value", value: { index: 7 } } });
		expect((await iterator.next()).value).toEqual({ index: 1 });
	});

	test("giving up on a stream tells the host to stop", async () => {
		const host = new StandInHost(router);
		const stream = (await client(host).count({ to: 100 })) as AsyncIterable<{ index: number }> & AsyncIterator<{ index: number }>;
		expect(host.openStreams).toBe(1);
		await stream.return?.(undefined);
		await Bun.sleep(5);
		expect(host.openStreams).toBe(0);
	});
});
