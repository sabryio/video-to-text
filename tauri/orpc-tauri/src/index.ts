/**
 * oRPC over Tauri's own IPC.
 *
 * One contract gives a typed client in the webview; the calls travel as Tauri
 * commands and a streaming procedure's frames travel as Tauri events, with two
 * separate id namespaces so a push can never be mistaken for a call.
 *
 * Page side:
 *
 *   import { invoke } from "@tauri-apps/api/core";
 *   import { listen } from "@tauri-apps/api/event";
 *   import { createORPCClient } from "@orpc/client";
 *   import { TauriLink } from "orpc-tauri";
 *
 *   const link = new TauriLink({ invoke, listen });
 *   const client: RouterContractClient<typeof contract> = createORPCClient(link);
 *
 * Rust side: one command, `orpc`, that takes { id, path, input } and answers
 * { id, ok, value | stream | error }, one command `orpc_cancel`, and one event
 * name `orpc:stream` carrying { stream, seq, frame }.
 */

export {
	CALL_COMMAND,
	CANCEL_COMMAND,
	STREAM_EVENT,
	TauriCallError,
	TauriProtocolError,
	answersCall,
	callId,
	isCallId,
	isFrameOf,
	isStreamId,
	streamId,
} from "./protocol";
export type {
	CallRequest,
	CallResponse,
	StreamEvent,
	StreamFrame,
	WireError,
} from "./protocol";
export { TauriLink } from "./link";
export type { Invoke, Listen, TauriLinkOptions, Unlisten } from "./link";
