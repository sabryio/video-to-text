/**
 * The page's side: an oRPC ClientLink over Tauri's commands and events.
 *
 * A procedure call is one `invoke(CALL_COMMAND, { id, path, input })`. A streaming
 * procedure answers with a stream id instead of a value, and its frames arrive as
 * `STREAM_EVENT` pushes until one of them says the stream ended. The two
 * namespaces, and why a push can never resolve a call, are in ./protocol.ts.
 *
 * The two Tauri functions are injected rather than imported, so this link runs
 * with `@tauri-apps/api` in the app and with a stand-in host in the tests — and
 * so the package has no dependency on Tauri's JavaScript API at all.
 */

import { AsyncIteratorClass } from "@orpc/client";
import type { ClientContext, ClientLink, ClientOptions } from "@orpc/client";

import {
	CALL_COMMAND,
	CANCEL_COMMAND,
	STREAM_EVENT,
	TauriCallError,
	TauriProtocolError,
	answersCall,
	callId,
	isFrameOf,
	isStreamId,
	streamId,
	type CallRequest,
	type CallResponse,
	type StreamEvent,
	type WireError,
} from "./protocol";

export type Invoke = (command: string, args: Record<string, unknown>) => Promise<unknown>;
export type Unlisten = () => void;
export type Listen = (
	event: string,
	handler: (payload: unknown) => void,
) => Promise<Unlisten> | Unlisten;

export interface TauriLinkOptions {
	/** Tauri's `invoke`, or a stand-in with the same shape. */
	invoke: Invoke;
	/** Tauri's `listen`, or a stand-in with the same shape. */
	listen: Listen;
	/** Reject a stream that sends nothing for this long. 0 disables the guard. */
	streamIdleTimeoutMs?: number;
}

export class TauriLink implements ClientLink<ClientContext> {
	private calls = 0;
	private streams = 0;

	constructor(private readonly options: TauriLinkOptions) {}

	async call(
		path: string[],
		input: unknown,
		options: ClientOptions<ClientContext>,
	): Promise<unknown> {
		if (options.signal?.aborted) {
			throw new TauriProtocolError("call aborted before it started");
		}

		this.calls += 1;
		const id = callId(this.calls);
		const request: CallRequest = { id, path, input };

		const response = await this.options.invoke(CALL_COMMAND, { ...request });

		if (!answersCall(response, id)) {
			// A host that answers a different call, or answers with something that
			// is not a response at all, is a protocol bug and is named as one
			// rather than being passed off as a value.
			throw new TauriProtocolError(
				`the host answered a call it was not asked: expected ${id}, got ${
					(response as { id?: unknown } | null)?.id ?? "nothing"
				}`,
			);
		}

		if (!response.ok) {
			throw new TauriCallError(response.error);
		}

		if (!("stream" in response)) {
			return response.value;
		}

		if (!isStreamId(response.stream)) {
			throw new TauriProtocolError(
				`the host answered ${id} with a stream id in the call namespace: ${String(response.stream)}`,
			);
		}

		this.streams += 1;
		const expected = streamId(this.streams);
		if (response.stream !== expected) {
			throw new TauriProtocolError(
				`the host answered ${id} with stream ${response.stream}, expected ${expected}`,
			);
		}

		return this.openStream(response.stream, options.signal);
	}

	/** Turns one stream id into an async iterator fed by the event channel. */
	private openStream(id: string, signal?: AbortSignal): AsyncIteratorClass<unknown> {
		const queue: Array<{ value: unknown } | { error: WireError } | { end: true }> = [];
		const waiters: Array<() => void> = [];
		let closed = false;
		let unlisten: Unlisten | null = null;

		const wake = (): void => {
			for (const resolve of waiters.splice(0)) resolve();
		};

		const stop = (cancel: boolean): void => {
			if (closed) return;
			closed = true;
			unlisten?.();
			unlisten = null;
			wake();
			if (cancel) {
				// Best effort: a page that walks away must not leave Rust emitting.
				void Promise.resolve(
					this.options.invoke(CANCEL_COMMAND, { stream: id }),
				).catch(() => {});
			}
		};

		const onEvent = (payload: unknown): void => {
			if (closed) return;
			if (!isFrameOf(payload, id)) return;
			const event: StreamEvent = payload;
			queue.push(
				event.frame.kind === "value"
					? { value: event.frame.value }
					: event.frame.kind === "error"
						? { error: event.frame.error }
						: { end: true },
			);
			wake();
		};

		const listening = this.options.listen(STREAM_EVENT, onEvent);
		if (typeof listening === "function") {
			unlisten = listening;
		} else {
			void Promise.resolve(listening).then((off) => {
				if (closed) off();
				else unlisten = off;
			});
		}

		const onAbort = (): void => stop(true);
		signal?.addEventListener("abort", onAbort, { once: true });

		const next = async (): Promise<IteratorResult<unknown>> => {
			while (!closed || queue.length > 0) {
				const item = queue.shift();
				if (!item) {
					await new Promise<void>((resolve) => {
						waiters.push(resolve);
					});
					continue;
				}
				if ("end" in item) {
					stop(false);
					return { done: true, value: undefined };
				}
				if ("error" in item) {
					stop(false);
					throw new TauriCallError(item.error);
				}
				return { done: false, value: item.value };
			}
			return { done: true, value: undefined };
		};

		return new AsyncIteratorClass(next, async () => {
			stop(true);
		});
	}
}

export type { CallResponse };
