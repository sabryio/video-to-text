/**
 * The wire between the page and Rust, over Tauri's own IPC.
 *
 * Tauri gives two mechanisms and no third: a command is `invoke(name, args)` and
 * returns once, and an event is a push that nothing answers. oRPC needs a call
 * that returns and, for a streaming procedure, a call that keeps sending after
 * it returned — so the adapter has to carry a correlation id across both, and
 * that is the whole of what this file defines.
 *
 * The rule that makes a call and a push impossible to confuse is not a
 * convention, it is two separate namespaces:
 *
 *   call ids    "c-1", "c-2", ...   only ever appear in a command's arguments and
 *                                   in that command's return value
 *   stream ids  "s-1", "s-2", ...   only ever appear in an event's payload
 *
 * A call is resolved by the return value of the invoke it made and by nothing
 * else. A stream frame names a stream id; the link will not accept a frame whose
 * id is not a stream id, and it will not accept a response whose id is not the
 * one it sent. So a host that emits an event carrying a call's id cannot resolve
 * that call, and a host that answers the wrong request is refused rather than
 * silently accepted — both are tested.
 */

/** The command name a call travels on. */
export const CALL_COMMAND = "orpc";

/** The command that stops a stream the page has given up on. */
export const CANCEL_COMMAND = "orpc_cancel";

/** The event name a stream's frames travel on. */
export const STREAM_EVENT = "orpc:stream";

const CALL_PREFIX = "c-";
const STREAM_PREFIX = "s-";

export function callId(sequence: number): string {
	return `${CALL_PREFIX}${sequence}`;
}

export function streamId(sequence: number): string {
	return `${STREAM_PREFIX}${sequence}`;
}

/** True when the id belongs to the stream namespace. */
export function isStreamId(id: unknown): id is string {
	return typeof id === "string" && id.startsWith(STREAM_PREFIX);
}

/** True when the id belongs to the call namespace. */
export function isCallId(id: unknown): id is string {
	return typeof id === "string" && id.startsWith(CALL_PREFIX);
}

/** What the page sends for one call. */
export interface CallRequest {
	id: string;
	path: string[];
	input: unknown;
}

/** One error, in the shape both sides can carry. */
export interface WireError {
	code: string;
	message: string;
	data?: unknown;
}

/** What the host returns for one call. */
export type CallResponse =
	| { id: string; ok: true; value: unknown }
	| { id: string; ok: true; stream: string }
	| { id: string; ok: false; error: WireError };

/** One frame of a stream, as it arrives on the event channel. */
export type StreamFrame =
	| { kind: "value"; value: unknown }
	| { kind: "error"; error: WireError }
	| { kind: "end" };

/** The payload of one `orpc:stream` event. */
export interface StreamEvent {
	stream: string;
	seq: number;
	frame: StreamFrame;
}

/** True when a response is for the call that was sent. */
export function answersCall(response: unknown, id: string): response is CallResponse {
	if (response === null || typeof response !== "object") return false;
	return (response as { id?: unknown }).id === id;
}

/**
 * True when an event is a well-formed frame of this stream. Anything else — a
 * different stream, a call id, a payload with no frame — is not this stream's
 * business and must be ignored rather than guessed at.
 */
export function isFrameOf(event: unknown, stream: string): event is StreamEvent {
	if (event === null || typeof event !== "object") return false;
	const payload = event as Partial<StreamEvent>;
	if (payload.stream !== stream) return false;
	if (typeof payload.seq !== "number") return false;
	const frame = payload.frame;
	if (frame === null || typeof frame !== "object") return false;
	return frame.kind === "value" || frame.kind === "error" || frame.kind === "end";
}

/** The error a failed call rejects with, on the page. */
export class TauriCallError extends Error {
	readonly code: string;
	readonly data: unknown;

	constructor(error: WireError) {
		super(error.message);
		this.name = "TauriCallError";
		this.code = error.code;
		this.data = error.data;
	}
}

/** Raised when the host answers a call it was not asked, or answers twice. */
export class TauriProtocolError extends Error {
	constructor(message: string) {
		super(message);
		this.name = "TauriProtocolError";
	}
}
