/**
 * The RPC schema: what the page may ask the main process, and what the main
 * process may tell the page.
 *
 * The request and response shapes are not written here — they are derived from
 * the shared oRPC contract, so this file cannot drift from the schema the page
 * validates against. Two things are added on top: the subscription handshake
 * (`sub_ready` / `sub_cancel`, the same names the Python transport uses) and
 * the one-way messages that carry job frames and pushed state to the page.
 */

import type { InferContractRouterInputs, InferContractRouterOutputs } from "@orpc/contract";
import type { RPCSchema } from "electrobun/main";

import type { contract } from "../shared/contract";

export type ApiInputs = InferContractRouterInputs<typeof contract>;
export type ApiOutputs = InferContractRouterOutputs<typeof contract>;

/** What the main process receives from the page. */
export interface AppRPC {
	bun: RPCSchema<{
		requests: {
			bootstrap: { params: void; response: ApiOutputs["bootstrap"] };
			choose_file: { params: void; response: ApiOutputs["choose_file"] };
			use_path: { params: ApiInputs["use_path"]; response: ApiOutputs["use_path"] };
			start: { params: ApiInputs["start"]; response: ApiOutputs["start"] };
			cancel: { params: void; response: ApiOutputs["cancel"] };
			snapshot: { params: void; response: ApiOutputs["snapshot"] };
			save_text: { params: ApiInputs["save_text"]; response: ApiOutputs["save_text"] };
			save_audio_copy: {
				params: ApiInputs["save_audio_copy"];
				response: ApiOutputs["save_audio_copy"];
			};
			save_settings: {
				params: ApiInputs["save_settings"];
				response: ApiOutputs["save_settings"];
			};
			open_folder: { params: ApiInputs["open_folder"]; response: ApiOutputs["open_folder"] };
			watch_job: { params: ApiInputs["watch_job"]; response: SubscriptionDescriptor };
			/** The consumer's frame handler is installed: start publishing. */
			sub_ready: { params: { id: string }; response: void };
			/** The consumer is gone: stop publishing. */
			sub_cancel: { params: { id: string }; response: void };
		};
		messages: {
			/** The page's listeners are attached; anything held back can be sent. */
			pageReady: void;
		};
	}>;
	webview: RPCSchema<{
		requests: Record<string, never>;
		messages: {
			/** One top-level state value, pushed to the page. */
			state: { key: string; value: unknown };
		};
	}>;
}

/** The namespaced marker the oRPC link turns into an async iterator. */
export interface SubscriptionDescriptor {
	$orpc: "subscription";
	id: string;
}
