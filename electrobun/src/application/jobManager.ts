/**
 * One job at a time, with a state snapshot the page can read at any moment.
 *
 * The Python original ran the job on a worker thread and kept the same snapshot
 * under a lock. Bun is single-threaded but the job is all async I/O, so the job
 * is a promise here; the snapshot is what makes a page that reloads mid-job see
 * where the job actually is instead of starting over.
 */

import { DomainError, JobCancelled } from "../domain/errors";
import type { Segment, Stage, Transcript } from "../domain/models";
import { emptyTranscript } from "../domain/models";
import { CancellationToken } from "./cancellation";
import type { JobEvent, JobListener, JobRunner, JobSnapshot } from "./models";

class StateRelay implements JobListener {
	constructor(private readonly manager: JobManager) {}

	onEvent(event: JobEvent): void {
		this.manager.apply(event);
		this.manager.forward(event);
	}
}

export class JobManager {
	private readonly listeners = new Set<JobListener>();
	private counter = 0;
	private jobId = "";
	private token: CancellationToken | null = null;
	private running = false;
	private stage: Stage = "queued";
	private percent = 0;
	private message = "";
	private error = "";
	private language: string | null = null;
	private segments: Segment[] = [];
	private transcript: Transcript = emptyTranscript();
	private duration = 0;
	private outputPath = "";
	private startedAt = 0;
	private finishedAt = 0;
	/** Everything the current job has reported, for a late or reloaded subscriber. */
	private events: JobEvent[] = [];

	/** The page's subscription to job events; the bridge adds and removes it. */
	addListener(listener: JobListener): () => void {
		this.listeners.add(listener);
		return () => this.listeners.delete(listener);
	}

	start(runner: JobRunner): string {
		if (this.running) {
			throw new Error("A job is already running");
		}
		this.counter += 1;
		this.jobId = `job-${this.counter}`;
		this.token = new CancellationToken();
		this.running = true;
		this.stage = "queued";
		this.percent = 0;
		this.message = "Queued";
		this.error = "";
		this.language = null;
		this.segments = [];
		this.transcript = emptyTranscript();
		this.duration = 0;
		this.outputPath = "";
		this.startedAt = Date.now();
		this.finishedAt = 0;
		this.events = [];

		const jobId = this.jobId;
		const token = this.token;
		const relay = new StateRelay(this);

		void (async () => {
			try {
				await runner(token, relay, jobId);
			} catch (error) {
				// The use cases have already reported a failure or a cancellation;
				// nothing is swallowed here that the page was not told about.
				if (!(error instanceof JobCancelled) && !(error instanceof DomainError)) {
					relay.onEvent({
						kind: "failed",
						jobId,
						stage: "failed",
						percent: 0,
						message: String(error),
						outputPath: "",
						error: String(error),
					});
				}
			} finally {
				this.running = false;
				this.finishedAt = Date.now();
			}
		})();

		return jobId;
	}

	cancel(): void {
		this.token?.cancel();
	}

	get isRunning(): boolean {
		return this.running;
	}

	get currentJobId(): string {
		return this.jobId;
	}

	get currentTranscript(): Transcript {
		return this.transcript;
	}

	snapshot(): JobSnapshot {
		const end = this.finishedAt || Date.now();
		return {
			jobId: this.jobId,
			running: this.running,
			stage: this.stage,
			percent: Math.round(this.percent * 10) / 10,
			message: this.message,
			language: this.language,
			segmentCount: this.segments.length,
			duration: Math.round(this.duration * 10) / 10,
			elapsed: this.startedAt ? Math.round((end - this.startedAt) / 100) / 10 : 0,
			error: this.error,
			outputPath: this.outputPath,
		};
	}

	/** @internal — the relay calls this before forwarding. */
	forward(event: JobEvent): void {
		for (const listener of this.listeners) {
			listener.onEvent(event);
		}
	}

	/** The current job's events, oldest first. Empty for any other job id. */
	history(jobId: string): JobEvent[] {
		return jobId === this.jobId ? [...this.events] : [];
	}

	/** @internal — the relay calls this before forwarding. */
	apply(event: JobEvent): void {
		if (this.events.length < 20_000) {
			this.events.push(event);
		}
		if (event.stage) {
			this.stage = event.stage;
		}
		this.percent = Math.max(this.percent, event.percent);
		if (event.message) {
			this.message = event.message;
		}
		if (event.kind === "segment" && event.segment) {
			this.segments.push(event.segment);
		}
		if (event.kind === "finished") {
			if (event.transcript) {
				this.transcript = event.transcript;
				// The full transcript is authoritative: a segment the stream
				// dropped still counts here, so a page that reloads mid-job reads
				// the number the transcript actually has.
				this.segments = event.transcript.segments;
				this.language = event.transcript.language;
				this.duration = event.transcript.duration;
			}
			this.outputPath = event.outputPath;
			this.percent = 100;
		}
		if (event.kind === "failed") {
			this.error = event.error || event.message;
			this.running = false;
			this.finishedAt = Date.now();
		}
		if (event.kind === "cancelled") {
			this.running = false;
			this.finishedAt = Date.now();
		}
	}
}
