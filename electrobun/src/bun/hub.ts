/**
 * The job-event stream, over one-way messages.
 *
 * The page asks for `watch_job` and gets a namespaced descriptor; the frames
 * then travel as `state` messages with key `orpc_frame`, one envelope per frame:
 * `{ id, seq, frame }`. That is the same envelope the Python transport wrote
 * into pywebview's shared state, which is why the page can keep the oRPC link it
 * already had — only the thing underneath it changed.
 *
 * Three rules matter here:
 *   - nothing is published before the consumer says it is listening
 *     (`sub_ready`), so a fast job cannot outrun the page's subscription;
 *     frames that arrive first are held, in order, up to a bound.
 *   - a job that ended before the page subscribed is replayed from the job's own
 *     history, so a page that subscribes late still gets the transcript and the
 *     close instead of waiting forever.
 *   - `seq` is monotonic per subscription, so two identical payloads in a row
 *     are still two frames and a missing one is detectable at the other end.
 */

import type { JobEvent } from "../application/models";
import type { SubscriptionDescriptor } from "./schema";
import { isTerminal, wireEvent, type WireJobEvent } from "./wire";

/** The channel a frame is written to; the page listens on this key. */
export const FRAME_STATE_KEY = "orpc_frame";

export const MAX_BUFFERED_FRAMES = 1024;

export type FrameFrame =
	| { event: "message"; data: WireJobEvent }
	| { event: "close" };

export interface FrameEnvelope {
	id: string;
	seq: number;
	frame: FrameFrame;
}

/** Writes one state value to the page. */
export type StateSink = (key: string, value: unknown) => void;

interface Subscription {
	id: string;
	jobId: string;
	seq: number;
	ready: boolean;
	/** True once a terminal frame has been queued: nothing more will arrive. */
	ended: boolean;
	held: FrameFrame[];
}

export interface JobHubOptions {
	/**
	 * The events a job has already produced, so a subscription opened after the
	 * job ended still sees what happened. The composition root passes the job
	 * manager's history.
	 */
	history?: (jobId: string) => JobEvent[];
}

export class JobHub {
	private counter = 0;
	private readonly subscriptions = new Map<string, Subscription>();

	constructor(
		private readonly sink: StateSink,
		private readonly options: JobHubOptions = {},
	) {}

	/** Opens a stream for one job and returns the descriptor the link looks for. */
	open(jobId: string): SubscriptionDescriptor {
		this.counter += 1;
		const id = `sub-${this.counter}`;
		const subscription: Subscription = {
			id,
			jobId,
			seq: 0,
			ready: false,
			ended: false,
			held: [],
		};
		this.subscriptions.set(id, subscription);

		for (const event of this.options.history?.(jobId) ?? []) {
			this.deliver(subscription, { event: "message", data: wireEvent(event) });
			if (isTerminal(event)) {
				this.deliver(subscription, { event: "close" });
				subscription.ended = true;
			}
		}
		return { $orpc: "subscription", id };
	}

	/** The consumer's handler is installed: flush what was held, then stream. */
	ready(id: string): void {
		const subscription = this.subscriptions.get(id);
		if (!subscription) return;
		subscription.ready = true;
		for (const frame of subscription.held.splice(0)) {
			this.write(subscription, frame);
		}
		if (subscription.ended) {
			this.subscriptions.delete(id);
		}
	}

	/** The consumer is gone. */
	cancel(id: string): void {
		this.subscriptions.delete(id);
	}

	/** True while a stream for this id is still open — used by the tests. */
	has(id: string): boolean {
		return this.subscriptions.has(id);
	}

	/** Every event the job manager reports arrives here. */
	publish(event: JobEvent): void {
		for (const subscription of this.subscriptions.values()) {
			if (subscription.jobId !== event.jobId) continue;
			if (subscription.ended) continue;
			this.deliver(subscription, { event: "message", data: wireEvent(event) });
			if (isTerminal(event)) {
				this.deliver(subscription, { event: "close" });
				subscription.ended = true;
				if (subscription.ready) this.subscriptions.delete(subscription.id);
			}
		}
	}

	private deliver(subscription: Subscription, frame: FrameFrame): void {
		if (subscription.ready) {
			this.write(subscription, frame);
			return;
		}
		if (subscription.held.length >= MAX_BUFFERED_FRAMES) {
			// A page that never subscribes must not grow this without bound: the
			// stream is dropped rather than silently truncated, and a page that
			// reloads asks the job manager for a snapshot instead.
			this.subscriptions.delete(subscription.id);
			return;
		}
		subscription.held.push(frame);
	}

	private write(subscription: Subscription, frame: FrameFrame): void {
		subscription.seq += 1;
		const envelope: FrameEnvelope = {
			id: subscription.id,
			seq: subscription.seq,
			frame,
		};
		this.sink(FRAME_STATE_KEY, envelope);
	}
}
