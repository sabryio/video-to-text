/**
 * A contract and a router of the package's own, used by its tests and by the
 * README's ten-second check. Nothing here comes from the video app: the package
 * has to be liftable, so its example has to be self-contained too.
 */

import { asyncIteratorObject, oc } from "@orpc/contract";
import { os } from "@orpc/server";
import { z } from "zod";

export const GreetInput = z.object({ name: z.string().min(1) });
export const Greeting = z.object({
	message: z.string(),
	length: z.number(),
});
export const ExplodeInput = z.object({ why: z.string() });
export const CountInput = z.object({ to: z.number().int().min(1).max(10) });
export const Tick = z.object({ index: z.number(), at: z.string() });

export const contract = {
	greet: oc.input(GreetInput).output(Greeting),
	explode: oc.input(ExplodeInput),
	// asyncIteratorObject is what makes the client type this procedure as a stream.
	count: oc.input(CountInput).output(asyncIteratorObject(Tick)),
};

export const router = {
	greet: os
		.input(GreetInput)
		.output(Greeting)
		.handler(({ input }) => ({
			message: `hello ${input.name}`,
			length: input.name.length,
		})),
	explode: os.input(ExplodeInput).handler(({ input }) => {
		throw new Error(`refused: ${input.why}`);
	}),
	count: os.input(CountInput).handler(async function* ({ input }) {
		for (let index = 1; index <= input.to; index += 1) {
			yield { index, at: new Date(0).toISOString() };
		}
	}),
};
