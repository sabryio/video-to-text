/**
 * Transcribe use case: validate, extract the audio, transcribe it, and report
 * every step as it happens. The order of the work lives here; how each step is
 * done lives in the infrastructure.
 */

import {
	DomainError,
	JobCancelled,
	TranscriptionError,
} from "../domain/errors";
import type { Segment, Transcript } from "../domain/models";
import type {
	AudioExtractor,
	ProgressSink,
	SegmentSink,
	TempWorkspace,
	Transcriber,
} from "../domain/ports";
import { CancellationToken } from "./cancellation";
import { EventEmitter } from "./events";
import type { JobListener, TranscribeRequest } from "./models";
import { scratchStem } from "./naming";
import { validateSource } from "./validation";

const EXTRACT_LOW = 2;
const EXTRACT_HIGH = 15;
const TRANSCRIBE_LOW = 25;
const TRANSCRIBE_HIGH = 99;

export class TranscribeUseCase {
	constructor(
		private readonly extractor: AudioExtractor,
		private readonly transcriber: Transcriber,
		private readonly workspaceFactory: () => TempWorkspace,
	) {}

	async run(
		request: TranscribeRequest,
		token: CancellationToken,
		listener: JobListener,
		jobId = "",
	): Promise<Transcript> {
		const emit = new EventEmitter(listener, jobId);
		validateSource(request.source);
		const workspace = this.workspaceFactory();
		const audioPath = workspace.audioPath(scratchStem(request.source));

		try {
			emit.stage("extracting", EXTRACT_LOW, "Extracting audio from file...");
			await this.extractor.extract(
				request.source,
				audioPath,
				emit.scaled("extracting", EXTRACT_LOW, EXTRACT_HIGH),
			);
			token.throwIfCancelled();

			emit.stage(
				"loading_model",
				EXTRACT_HIGH,
				`Loading model ${request.model}`,
			);
			token.throwIfCancelled();

			emit.stage("transcribing", TRANSCRIBE_LOW, "Transcribing...");

			const onSegment: SegmentSink = (segment: Segment) => {
				token.throwIfCancelled();
				emit.segment(segment);
			};
			const onProgress: ProgressSink = emit.scaled(
				"transcribing",
				TRANSCRIBE_LOW,
				TRANSCRIBE_HIGH,
			);

			const transcript = await this.transcriber.transcribe(audioPath, {
				model: request.model,
				language: request.language,
				onSegment,
				onProgress,
				signal: token.signal,
			});
			token.throwIfCancelled();
			emit.finished(transcript);
			return transcript;
		} catch (error) {
			if (error instanceof JobCancelled) {
				emit.cancelled();
				throw error;
			}
			if (error instanceof DomainError) {
				emit.failed(error.message);
				throw error;
			}
			const message = `Unexpected error: ${String(error)}`;
			emit.failed(message);
			throw new TranscriptionError(message);
		} finally {
			workspace.cleanup();
		}
	}
}
