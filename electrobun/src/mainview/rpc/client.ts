/**
 * The page's typed client: oRPC over Electrobun's transport.
 *
 * `orpc-electrobun` builds the link and the client from the contract, so every
 * call in App.tsx is checked against the same schema the Bun side serves. This
 * file is the whole of the page's side of the boundary.
 */

import type { RouterContractClient } from "@orpc/contract";
import { createElectrobunClient } from "orpc-electrobun";

import { contract } from "../../shared/contract";
import { rpc } from "./transport";

export const orpc: RouterContractClient<typeof contract> = createElectrobunClient<
	RouterContractClient<typeof contract>
>({ contract, rpc }).client;
