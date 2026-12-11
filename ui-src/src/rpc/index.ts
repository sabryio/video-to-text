/**
 * Public entry point for the RPC layer.
 *
 * Import `orpc` anywhere in the app to call bridge.py procedures with full
 * type-safety derived from the contract:
 *
 *   import { orpc } from "@/rpc";
 *
 *   // with @orpc/tanstack-query:
 *   const { data } = useQuery(orpc.bootstrap.queryOptions());
 *   const mutation = useMutation(orpc.start.mutationOptions());
 *
 *   // plain async call:
 *   const info = await orpc.choose_file();
 */

import { createORPCClient } from "@orpc/client";
import type { RouterContractClient } from "@orpc/contract";

import { contract } from "./contract";
import { PywebviewLink } from "./link";

export { contract } from "./contract";

export const orpc: RouterContractClient<typeof contract> = createORPCClient(
  new PywebviewLink(),
);
