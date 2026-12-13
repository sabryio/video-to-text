/**
 * Errors the app shows a person. Every one carries the sentence the UI puts in
 * the status line, so no layer above has to translate a failure into words.
 */

export class DomainError extends Error {
	constructor(message: string) {
		super(message);
		this.name = new.target.name;
	}
}

export class UnsupportedMediaError extends DomainError {}

export class MediaNotFoundError extends DomainError {}

export class NoAudioTrackError extends DomainError {}

export class AudioExtractionError extends DomainError {}

export class TranscriptionError extends DomainError {}

/** The user asked to stop. Not a failure; the job ends as cancelled. */
export class JobCancelled extends DomainError {
	constructor(message = "Cancelled") {
		super(message);
	}
}

/** ffmpeg is not on this machine, so nothing can be extracted. */
export class NoFfmpegError extends AudioExtractionError {
	constructor() {
		super(
			"ffmpeg is not installed or not on PATH. Install it and start again " +
				"(Windows: winget install Gyan.FFmpeg).",
		);
	}
}

/** whisper.cpp is not on this machine, so nothing can be transcribed. */
export class NoEngineError extends TranscriptionError {
	constructor() {
		super(
			"whisper.cpp is not installed: whisper-cli was not found on PATH. " +
				"Audio-only mode still works without it.",
		);
	}
}

/** The engine is here, but the chosen model file has not been downloaded. */
export class ModelNotInstalledError extends TranscriptionError {
	constructor(model: string, where: string) {
		super(
			`Model ${model} is not downloaded. Put ggml-${model}.bin in ${where} ` +
				"or pick a model that is already there.",
		);
	}
}
