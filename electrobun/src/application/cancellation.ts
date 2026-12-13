/**
 * One token per job. The use case checks it between steps and the
 * infrastructure hands its signal to the child processes it spawns, so a cancel
 * stops the engine instead of waiting for it to finish.
 */

import { JobCancelled } from "../domain/errors";

export class CancellationToken {
	private readonly controller = new AbortController();

	get signal(): AbortSignal {
		return this.controller.signal;
	}

	get cancelled(): boolean {
		return this.controller.signal.aborted;
	}

	cancel(): void {
		this.controller.abort();
	}

	/** The checkpoint every step passes through. */
	throwIfCancelled(): void {
		if (this.cancelled) {
			throw new JobCancelled();
		}
	}
}
