/**
 * A stand-in host: the Rust half's contract, in TypeScript, so the page's link
 * can be run against something that behaves like Tauri's two mechanisms.
 *
 * It is deliberately the *same shape* as the Rust side rather than a mock of it:
 * a call comes in on the call command and returns once; a stream answers with a
 * stream id and then pushes frames on the event name; a cancel command stops it.
 * What it is not is the Rust code — that is written but cannot be compiled on
 * this machine, and the README says so.
 */

import {
	CALL_COMMAND,
	CANCEL_COMMAND,
	STREAM_EVENT,
	isCallId,
	streamId,
	type CallResponse,
	type StreamFrame,
	type WireError,
} from "../../src/protocol";

export type Handler = (input: unknown) => unknown | AsyncGenerator<unknown>;

export type Router = Record<string, Handler>;

export class StandInHost {
	private streams = 0;
	private readonly listeners = new Set<(payload: unknown) => void>();
	private readonly running = new Map<string, { stop: () => void }>();

	constructor(private readonly router: Router) {}

	/** Tauri's `invoke`, as this package uses it. */
	invoke = async (command: string, args: Record<string, unknown>): Promise<unknown> => {
		if (command === CANCEL_COMMAND) {
			const id = String(args["stream"] ?? "");
			this.running.get(id)?.stop();
			this.running.delete(id);
			return undefined;
		}
		if (command !== CALL_COMMAND) {
			throw new Error(`unknown command ${command}`);
		}

		const id = String(args["id"] ?? "");
		if (!isCallId(id)) {
			// The page must not be able to start a call in the stream namespace.
			return {
				id,
				ok: false,
				error: { code: "BAD_CALL_ID", message: `not a call id: ${id}` },
			} satisfies CallResponse;
		}

		const path = (args["path"] as string[]).join(".");
		const handler = this.router[path];
		if (!handler) {
			return {
				id,
				ok: false,
				error: { code: "NOT_FOUND", message: `no procedure ${path}` },
			} satisfies CallResponse;
		}

		try {
			const result = handler(args["input"]);
			if (result && typeof (result as AsyncGenerator<unknown>)[Symbol.asyncIterator] === "function") {
				this.streams += 1;
				const sid = streamId(this.streams);
				this.pump(sid, result as AsyncGenerator<unknown>);
				return { id, ok: true, stream: sid } satisfies CallResponse;
			}
			return { id, ok: true, value: await result } satisfies CallResponse;
		} catch (error) {
			return {
				id,
				ok: false,
				error: { code: "HANDLER_ERROR", message: String((error as Error).message ?? error) },
			} satisfies CallResponse;
		}
	};

	/** Tauri's `listen`, as this package uses it. */
	listen = (event: string, handler: (payload: unknown) => void): (() => void) => {
		if (event !== STREAM_EVENT) {
			throw new Error(`unknown event ${event}`);
		}
		this.listeners.add(handler);
		return () => this.listeners.delete(handler);
	};

	/** Emits one frame to every listener, exactly as the Rust side does. */
	emit(event: string, payload: unknown): void {
		if (event !== STREAM_EVENT) throw new Error(`unknown event ${event}`);
		for (const listener of [...this.listeners]) listener(payload);
	}

	/** How many streams are still running, for the cancel test. */
	get openStreams(): number {
		return this.running.size;
	}

	private pump(id: string, generator: AsyncGenerator<unknown>): void {
		let seq = 0;
		let stopped = false;
		const stop = (): void => {
			stopped = true;
			void generator.return?.(undefined);
		};
		this.running.set(id, { stop });

		void (async () => {
			try {
				for await (const value of generator) {
					if (stopped) return;
					seq += 1;
					this.emit(STREAM_EVENT, {
						stream: id,
						seq,
						frame: { kind: "value", value },
					} satisfies { stream: string; seq: number; frame: StreamFrame });
				}
				if (stopped) return;
				seq += 1;
				this.emit(STREAM_EVENT, { stream: id, seq, frame: { kind: "end" } });
			} catch (error) {
				if (stopped) return;
				seq += 1;
				const wire: WireError = {
					code: "STREAM_ERROR",
					message: String((error as Error).message ?? error),
				};
				this.emit(STREAM_EVENT, { stream: id, seq, frame: { kind: "error", error: wire } });
			} finally {
				this.running.delete(id);
			}
		})();
	}
}
