/**
 * ElectrobunLink — the oRPC `ClientLink` over Electrobun's RPC.
 *
 * It is the same adapter shape as the Python app's PywebviewLink, on purpose:
 * the transport core in ./core.ts is unchanged, and what changed is what it is
 * plugged into. A procedure call is one RPC request; a subscription is the
 * descriptor the main process returns, turned into an AsyncIterator whose frames
 * arrive on the state channel as `{ id, seq, frame }`.
 *
 * Readiness handshake: right after installing its frame handler the link calls
 * `sub_ready(id)`, so the main process holds nothing back and no frame is
 * published before the consumer exists. `sub_cancel(id)` stops production when
 * the iterator is closed or aborted.
 */

import { AsyncIteratorClass } from "@orpc/client";
import type { ClientContext, ClientLink, ClientOptions } from "@orpc/client";

import { onStateChange, stateChannelReady } from "../electrobun-state";
import {
	callMethod,
	createFrameSource,
	isSubscriptionDescriptor,
	rejectMalformedDescriptor,
	resolveMethodName,
	subscriptionId,
} from "./core";
import type { BridgeApi } from "./core";
import { rpc } from "./transport";

/** The frame state key; the main process writes to the same one. */
const FRAME_STATE_KEY = "orpc_frame";
const SUBSCRIPTION_SHAPE = { subKey: "$orpc", subValue: "subscription" } as const;

/**
 * The bridge as a plain map of async functions, which is what the transport
 * core expects. Procedures with no input take none; the two subscription
 * procedures take an id.
 */
const api: BridgeApi = {
	bootstrap: () => rpc.request.bootstrap(),
	choose_file: () => rpc.request.choose_file(),
	use_path: (input) => rpc.request.use_path(input as { path: string }),
	start: (input) => rpc.request.start(input as never),
	cancel: () => rpc.request.cancel(),
	snapshot: () => rpc.request.snapshot(),
	save_text: (input) => rpc.request.save_text(input as never),
	save_audio_copy: (input) => rpc.request.save_audio_copy(input as never),
	save_settings: (input) => rpc.request.save_settings(input as never),
	open_folder: (input) => rpc.request.open_folder(input as { path: string }),
	watch_job: (input) => rpc.request.watch_job(input as { jobId: string }),
	sub_ready: (id) => rpc.request.sub_ready({ id: String(id) }),
	sub_cancel: (id) => rpc.request.sub_cancel({ id: String(id) }),
};

export class ElectrobunLink implements ClientLink<ClientContext> {
	async call(
		path: string[],
		input: unknown,
		options: ClientOptions<ClientContext>,
	): Promise<unknown> {
		const methodName = resolveMethodName(path, api);
		const result = await callMethod(api, methodName, input, {
			timeoutMs: 0,
			signal: options.signal,
		});

		if (!isSubscriptionDescriptor(result, SUBSCRIPTION_SHAPE)) {
			// A result reaching for the subscription namespace in any other shape
			// fails here with a clear error instead of being passed on as a value.
			rejectMalformedDescriptor(result, SUBSCRIPTION_SHAPE);
			return result;
		}

		const source = createFrameSource({
			id: subscriptionId(result),
			api,
			subscribeState: onStateChange,
			awaitState: stateChannelReady,
			frameStateKey: FRAME_STATE_KEY,
			readyMethod: "sub_ready",
			cancelMethod: "sub_cancel",
			streamReadyTimeoutMs: 15_000,
			maxBufferedFrames: 1024,
			signal: options.signal,
		});

		return new AsyncIteratorClass(
			() => source.next(),
			() => source.close(),
		);
	}
}
