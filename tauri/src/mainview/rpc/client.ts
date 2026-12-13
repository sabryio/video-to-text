/**
 * The page's typed client: oRPC over Tauri's commands and events.
 *
 * `orpc-tauri` builds the link from the contract, so every call in App.tsx is
 * checked against the same schema the Rust side serves. This file is the whole
 * of the page's side of the boundary.
 */

import { createORPCClient } from "@orpc/client";
import type { RouterContractClient } from "@orpc/contract";

import { contract } from "../../shared/contract";
import { link } from "./transport";

export const orpc: RouterContractClient<typeof contract> = createORPCClient(
	link,
) as RouterContractClient<typeof contract>;
