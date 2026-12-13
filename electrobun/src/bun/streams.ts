/**
 * The job's events as a stream.
 *
 * A procedure that yields is how oRPC carries a stream, so this is an async
 * iterable rather than a subscription handshake: the router's `watch_job`
 * generator pulls from here and the transport does the framing. That is the one
 * place the app benefits from the contract directly — the page for-awaits a
 * typed iterator instead of the app hand-rolling sequence numbers and a close
 * frame.
 *
 * Two rules still live here, because they are about the job and not about the
 * transport:
 *   - a job that ended before the page subscribed is replayed from its own
 *     history, so a late subscriber still gets the transcript;
 *   - an aborted request ends the iterator, so a page that gives up does not
 *     leave a generator waiting on a job nobody is listening to.
 */

import type { JobEvent } from "../application/models";
import type { JobManager } from "../application/jobManager";

/** True for the events that end a job, and therefore end its stream. */
export function isTerminal(event: JobEvent): boolean {
	return event.kind === "finished" || event.kind === "failed" || event.kind === "cancelled";
}

export class JobStreams {
	constructor(private readonly manager: JobManager) {}

	/**
	 * Every event of one job, oldest first, then live ones until the job ends.
	 *
	 * The listener is attached before the history is read and events are deduped
	 * by identity, so nothing is delivered twice and nothing that arrived while
	 * the stream was starting is lost.
	 */
	async *stream(jobId: string, signal?: AbortSignal): AsyncGenerator<JobEvent> {
		const seen = new Set<JobEvent>();
		const queue: JobEvent[] = [];
		let wake: (() => void) | null = null;
		let aborted = signal?.aborted ?? false;

		const push = (event: JobEvent): void => {
			if (seen.has(event)) return;
			seen.add(event);
			queue.push(event);
			wake?.();
		};

		const unsubscribe = this.manager.addListener({
			onEvent: (event) => {
				if (event.jobId === jobId) push(event);
			},
		});
		const onAbort = (): void => {
			aborted = true;
			wake?.();
		};
		signal?.addEventListener("abort", onAbort, { once: true });

		try {
			for (const event of this.manager.history(jobId)) {
				if (aborted) return;
				if (!seen.has(event)) seen.add(event);
				yield event;
				if (isTerminal(event)) return;
			}

			while (!aborted) {
				const next = queue.shift();
				if (next) {
					yield next;
					if (isTerminal(next)) return;
					continue;
				}
				await new Promise<void>((resolve) => {
					wake = resolve;
				});
				wake = null;
			}
		} finally {
			unsubscribe();
			signal?.removeEventListener("abort", onAbort);
		}
	}
}
