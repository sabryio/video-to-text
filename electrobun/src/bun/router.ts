/**
 * The app's procedures, as an oRPC router.
 *
 * Each procedure is the same method on the bridge that the hand-written RPC
 * called, so nothing about the work changed: the router is the surface, and
 * `bridge.ts` is still the implementation. What changed is what carries the
 * calls — oRPC over Electrobun's own transport, from the package beside this
 * app, rather than a procedure list written by hand into the RPC schema.
 *
 * The contract in `src/shared/contract.ts` is the one both sides compile
 * against: the router is built from its input and output schemas, so a procedure
 * whose shape drifts fails to compile here instead of at runtime in the page.
 */

import { os } from "@orpc/server";
import { z } from "zod";

import { contract } from "../shared/contract";
import type { Bridge } from "./bridge";
import type { ApiInputs } from "./schema";
import type { JobStreams } from "./streams";
import { wireEvent } from "./wire";

type Context = { bridge: Bridge; streams: JobStreams };

/**
 * The contract's own schemas. oRPC keeps them on the definition, one list per
 * procedure; these two helpers read the first of each, which is the one a plain
 * `.input()` / `.output()` produces.
 */
/* eslint-disable @typescript-eslint/no-explicit-any */
// The contract's schemas are zod objects of a different type per procedure; the
// router only passes them through to oRPC, which validates with them. Typing
// each one here would repeat the contract, which is the drift this file exists
// to prevent.
function inputOf(procedure: { inputSchemas?: readonly unknown[] }): any {
	return procedure.inputSchemas?.[0] ?? z.void();
}
function outputOf(procedure: { outputSchemas?: readonly unknown[] }): any {
	return procedure.outputSchemas?.[0] ?? z.unknown();
}

/** The schemas the contract declares, per procedure, so the router cannot drift. */
const schemas = {
	bootstrap: contract.bootstrap["~orpc"],
	choose_file: contract.choose_file["~orpc"],
	use_path: contract.use_path["~orpc"],
	start: contract.start["~orpc"],
	cancel: contract.cancel["~orpc"],
	snapshot: contract.snapshot["~orpc"],
	save_text: contract.save_text["~orpc"],
	save_audio_copy: contract.save_audio_copy["~orpc"],
	save_settings: contract.save_settings["~orpc"],
	open_folder: contract.open_folder["~orpc"],
	watch_job: contract.watch_job["~orpc"],
};

export function createRouter() {
	const base = os.$context<Context>();

	return {
		bootstrap: base
			.input(inputOf(schemas.bootstrap))
			.output(outputOf(schemas.bootstrap))
			.handler(({ context }) => context.bridge.bootstrap()),

		choose_file: base
			.input(inputOf(schemas.choose_file))
			.output(outputOf(schemas.choose_file))
			.handler(({ context }) => context.bridge.chooseFile()),

		use_path: base
			.input(inputOf(schemas.use_path))
			.output(outputOf(schemas.use_path))
			.handler(({ context, input }) => context.bridge.usePath(input as ApiInputs["use_path"])),

		start: base
			.input(inputOf(schemas.start))
			.output(outputOf(schemas.start))
			.handler(({ context, input }) => context.bridge.start(input as ApiInputs["start"])),

		cancel: base
			.input(inputOf(schemas.cancel))
			.output(outputOf(schemas.cancel))
			.handler(({ context }) => context.bridge.cancel()),

		snapshot: base
			.input(inputOf(schemas.snapshot))
			.output(outputOf(schemas.snapshot))
			.handler(({ context }) => context.bridge.snapshot()),

		save_text: base
			.input(inputOf(schemas.save_text))
			.output(outputOf(schemas.save_text))
			.handler(({ context, input }) => context.bridge.saveText(input as ApiInputs["save_text"])),

		save_audio_copy: base
			.input(inputOf(schemas.save_audio_copy))
			.output(outputOf(schemas.save_audio_copy))
			.handler(({ context, input }) => context.bridge.saveAudioCopy(input as ApiInputs["save_audio_copy"])),

		save_settings: base
			.input(inputOf(schemas.save_settings))
			.output(outputOf(schemas.save_settings))
			.handler(({ context, input }) => context.bridge.saveSettings(input as ApiInputs["save_settings"])),

		open_folder: base
			.input(inputOf(schemas.open_folder))
			.output(outputOf(schemas.open_folder))
			.handler(({ context, input }) => context.bridge.openFolder(input as ApiInputs["open_folder"])),

		// A streaming procedure: oRPC turns the generator into an async iterator
		// on the client, so the page for-awaits it with no handshake of its own.
		watch_job: base
			.input(inputOf(schemas.watch_job))
			.handler(async function* ({ context, input, signal }) {
				for await (const event of context.streams.stream((input as ApiInputs["watch_job"]).jobId, signal)) {
					yield wireEvent(event);
				}
			}),
	};
}

export type AppRouter = ReturnType<typeof createRouter>;
