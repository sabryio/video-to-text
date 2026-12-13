/**
 * The use cases' own vocabulary: what a request is, what the UI is told while
 * it runs, and the state a snapshot reports.
 */

import type { CancellationToken } from "./cancellation";
import type {
	AudioFormat,
	AudioQuality,
	Segment,
	Stage,
	Transcript,
} from "../domain/models";

export interface TranscribeRequest {
	source: string;
	model: string;
	/** null means "let the engine detect it". */
	language: string | null;
}

export interface ExportAudioRequest {
	source: string;
	target: string;
	format: AudioFormat;
	quality: AudioQuality;
}

export type EventKind = "stage" | "segment" | "finished" | "failed" | "cancelled";

/** What is pushed to the UI during a job. */
export interface JobEvent {
	kind: EventKind;
	jobId: string;
	stage?: Stage;
	percent: number;
	message: string;
	segment?: Segment;
	transcript?: Transcript;
	outputPath: string;
	error: string;
}

/** The job's state as read at any point in time. */
export interface JobSnapshot {
	jobId: string;
	running: boolean;
	stage: Stage;
	percent: number;
	message: string;
	language: string | null;
	segmentCount: number;
	duration: number;
	elapsed: number;
	error: string;
	outputPath: string;
}

/** Receives every event a job produces. */
export interface JobListener {
	onEvent(event: JobEvent): void;
}

export type JobRunner = (
	token: CancellationToken,
	listener: JobListener,
	jobId: string,
) => Promise<void>;

/** Re-exported here so a runner's signature reads without a second import. */
export type { CancellationToken } from "./cancellation";
