/**
 * The RPC schema: only the two things Electrobun's own transport carries.
 *
 * The procedures are not here any more. They are oRPC procedures, typed by the
 * shared contract and served by the router, so this schema carries two message
 * names for oRPC's packets and nothing else. What stays on Electrobun's messages
 * is what is not a call: the state values the main process pushes to the page
 * (a file that arrived from outside it) and the page's readiness signal.
 */

import type {
	InferContractRouterInputs,
	InferContractRouterOutputs,
} from "@orpc/contract";
import type { RPCSchema } from "electrobun/main";

import type { contract } from "../shared/contract";

/** What each procedure takes, straight from the shared contract. */
export type ApiInputs = InferContractRouterInputs<typeof contract>;
/** What each procedure returns, straight from the shared contract. */
export type ApiOutputs = InferContractRouterOutputs<typeof contract>;

/** The two names oRPC's packets travel on, from each side's point of view. */
export const ORPC_MESSAGE_NAMES = {
	/** The page sends, the Bun side listens. */
	webviewToBun: "orpc:client",
	/** The Bun side sends, the page listens. */
	bunToWebview: "orpc:server",
} as const;

/** One oRPC packet, as the package's channel carries it. */
export interface OrpcPacket {
	data: unknown;
}

/** What the main process receives from the page. */
export interface AppRPC {
	bun: RPCSchema<{
		requests: Record<string, never>;
		messages: {
			[ORPC_MESSAGE_NAMES.webviewToBun]: OrpcPacket;
			/** The page's listeners are attached; anything held back can be sent. */
			pageReady: void;
		};
	}>;
	webview: RPCSchema<{
		requests: Record<string, never>;
		messages: {
			[ORPC_MESSAGE_NAMES.bunToWebview]: OrpcPacket;
			/** One top-level state value, pushed to the page. */
			state: { key: string; value: unknown };
		};
	}>;
}
