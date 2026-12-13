/**
 * Audio-only use case: extract the audio and save it, with no engine involved.
 * This is the mode that still works on a machine with no whisper.cpp at all.
 */

import {
	DomainError,
	JobCancelled,
	TranscriptionError,
} from "../domain/errors";
import type {
	AudioExtractor,
	FileCopier,
	Mp3Encoder,
	TempWorkspace,
} from "../domain/ports";
import { CancellationToken } from "./cancellation";
import { EventEmitter } from "./events";
import type { ExportAudioRequest, JobListener } from "./models";
import { scratchStem } from "./naming";
import { validateSource } from "./validation";

const EXTRACT_LOW = 2;
const EXTRACT_HIGH = 90;
const ENCODE_LOW = 90;
const ENCODE_HIGH = 99;

export class ExtractAudioUseCase {
	constructor(
		private readonly extractor: AudioExtractor,
		private readonly encoder: Mp3Encoder,
		private readonly copier: FileCopier,
		private readonly workspaceFactory: () => TempWorkspace,
	) {}

	async run(
		request: ExportAudioRequest,
		token: CancellationToken,
		listener: JobListener,
		jobId = "",
	): Promise<string> {
		const emit = new EventEmitter(listener, jobId);
		validateSource(request.source);
		const target = request.target;
		const workspace = this.workspaceFactory();
		const tempWav = workspace.audioPath(scratchStem(request.source));

		try {
			emit.stage("extracting", EXTRACT_LOW, "Extracting audio from file...");
			await this.extractor.extract(
				request.source,
				tempWav,
				emit.scaled("extracting", EXTRACT_LOW, EXTRACT_HIGH),
			);
			token.throwIfCancelled();

			if (request.format === "mp3") {
				emit.stage(
					"extracting",
					ENCODE_LOW,
					"Converting audio to MP3...",
				);
				await this.encoder.encode(
					tempWav,
					target,
					request.quality,
					emit.scaled("extracting", ENCODE_LOW, ENCODE_HIGH),
				);
			} else {
				emit.stage("extracting", ENCODE_LOW, "Saving audio file...");
				await this.copier.copy(tempWav, target);
			}

			token.throwIfCancelled();
			emit.finished(undefined, target);
			return target;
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
