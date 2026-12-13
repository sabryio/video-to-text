/**
 * The job's events, in the shape the contract promises the page.
 *
 * The use cases speak in domain objects; the contract speaks in JSON with a
 * precomputed `timestamp` on each segment. This is the one place that
 * translation happens, so the wire shape is decided once.
 */

import { segmentTimestamp, transcriptText, type Segment } from "../domain/models";
import type { JobEvent } from "../application/models";
import type { ApiOutputs } from "./schema";

type WireJobEvent = ApiOutputs["watch_job"] extends AsyncIterator<infer T> ? T : never;
type WireSegment = Extract<WireJobEvent, { kind: "segment" }>["segment"];

export function wireSegment(segment: Segment): WireSegment {
	return {
		index: segment.index,
		start: segment.start,
		end: segment.end,
		text: segment.text,
		timestamp: segmentTimestamp(segment),
	};
}

export function wireEvent(event: JobEvent): WireJobEvent {
	switch (event.kind) {
		case "stage":
			return {
				kind: "stage",
				jobId: event.jobId,
				stage: event.stage ?? "queued",
				percent: event.percent,
				message: event.message,
			};
		case "segment":
			return {
				kind: "segment",
				jobId: event.jobId,
				segment: wireSegment(
					event.segment ?? { index: 0, start: 0, end: 0, text: "" },
				),
			};
		case "finished": {
			const transcript = event.transcript;
			return {
				kind: "finished",
				jobId: event.jobId,
				stage: "finished",
				percent: 100,
				message: event.message || "Done",
				outputPath: event.outputPath,
				transcript: transcript
					? {
							text: transcriptText(transcript),
							language: transcript.language ?? "",
							duration: transcript.duration,
							segments: transcript.segments.map(wireSegment),
						}
					: undefined,
			};
		}
		case "failed":
			return {
				kind: "failed",
				jobId: event.jobId,
				stage: "failed",
				message: event.message,
				error: event.error || event.message,
			};
		case "cancelled":
			return {
				kind: "cancelled",
				jobId: event.jobId,
				stage: "cancelled",
				message: event.message || "Cancelled",
			};
	}
}

/** True for the events that end a job, which also end its stream. */
export function isTerminal(event: JobEvent): boolean {
	return event.kind === "finished" || event.kind === "failed" || event.kind === "cancelled";
}

export type { WireJobEvent };
