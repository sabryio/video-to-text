/**
 * Saving the transcript: the text the writer puts on disk, and the refusal when
 * there is nothing worth saving.
 */

import { DomainError } from "../domain/errors";
import { transcriptAsText, transcriptIsEmpty, type Transcript } from "../domain/models";
import type { TextWriter } from "../domain/ports";

export class SaveTextUseCase {
	constructor(private readonly writer: TextWriter) {}

	async save(
		transcript: Transcript,
		target: string,
		timestamps = false,
	): Promise<string> {
		if (transcriptIsEmpty(transcript)) {
			throw new DomainError("Nothing to save — transcript is empty");
		}
		await this.writer.write(target, transcriptAsText(transcript, timestamps));
		return target;
	}
}
