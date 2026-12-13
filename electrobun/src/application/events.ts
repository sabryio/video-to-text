/**
 * Job event construction: one place that decides the shape of every event, so
 * both use cases report the same way.
 */

import type { Segment, Stage, Transcript } from "../domain/models";
import type { JobListener } from "./models";

export class EventEmitter {
	private lastMessage = "";

	constructor(
		private readonly listener: JobListener,
		private readonly jobId: string,
	) {}

	stage(stage: Stage, percent: number, message = ""): void {
		if (message) {
			this.lastMessage = message;
		}
		this.listener.onEvent({
			kind: "stage",
			jobId: this.jobId,
			stage,
			percent: clampPercent(percent),
			message: this.lastMessage,
			outputPath: "",
			error: "",
		});
	}

	/**
	 * Maps a 0..1 fraction from a child process onto this stage's slice of the
	 * progress bar, so extraction and transcription do not both own 0..100.
	 */
	scaled(stage: Stage, low: number, high: number) {
		const span = high - low;
		return (fraction: number): void => {
			const clamped = Math.min(Math.max(fraction, 0), 1);
			this.stage(stage, low + span * clamped);
		};
	}

	segment(segment: Segment): void {
		// No stage: a segment does not move the progress bar.
		this.listener.onEvent({
			kind: "segment",
			jobId: this.jobId,
			percent: 0,
			message: "",
			segment,
			outputPath: "",
			error: "",
		});
	}

	finished(transcript?: Transcript, outputPath = ""): void {
		this.listener.onEvent({
			kind: "finished",
			jobId: this.jobId,
			stage: "finished",
			percent: 100,
			message: "Done",
			transcript,
			outputPath,
			error: "",
		});
	}

	failed(message: string): void {
		this.listener.onEvent({
			kind: "failed",
			jobId: this.jobId,
			stage: "failed",
			percent: 0,
			message,
			outputPath: "",
			error: message,
		});
	}

	cancelled(): void {
		this.listener.onEvent({
			kind: "cancelled",
			jobId: this.jobId,
			stage: "cancelled",
			percent: 0,
			message: "Cancelled",
			outputPath: "",
			error: "",
		});
	}
}

function clampPercent(percent: number): number {
	return Math.min(Math.max(percent, 0), 100);
}
