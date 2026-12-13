/**
 * What this app works with, and nothing about how it is done: the file kinds it
 * accepts, the audio formats and quality steps it can write, the stages a job
 * passes through, and the transcript itself.
 *
 * No toolkit, no process, no file system — the same rule the Python original's
 * domain layer keeps, so the layers above it can be tested without ffmpeg, an
 * engine, or a window.
 */

export const VIDEO_EXTENSIONS = [
	".mp4",
	".mkv",
	".mov",
	".avi",
	".webm",
	".m4v",
	".wmv",
	".flv",
	".mpeg",
	".mpg",
	".ts",
	".3gp",
	".ogv",
] as const;

export const AUDIO_EXTENSIONS = [
	".mp3",
	".wav",
	".m4a",
	".aac",
	".flac",
	".ogg",
	".opus",
	".wma",
	".amr",
	".aiff",
	".aif",
] as const;

export const SUPPORTED_EXTENSIONS: readonly string[] = [
	...VIDEO_EXTENSIONS,
	...AUDIO_EXTENSIONS,
];

/** True when the extension (with its dot) is one this app can read. */
export function isSupportedExtension(extension: string): boolean {
	return SUPPORTED_EXTENSIONS.includes(extension.toLowerCase());
}

/** The extension of a path, lower-cased, or "" when it has none. */
export function extensionOf(path: string): string {
	const name = path.split(/[\\/]/).pop() ?? "";
	const dot = name.lastIndexOf(".");
	return dot > 0 ? name.slice(dot).toLowerCase() : "";
}

// ─── Audio output ─────────────────────────────────────────────────────────────

export type AudioFormat = "wav" | "mp3";

export const AUDIO_FORMATS: readonly AudioFormat[] = ["wav", "mp3"];

export function formatExtension(format: AudioFormat): string {
	return `.${format}`;
}

export function formatLabel(format: AudioFormat): string {
	return format === "wav" ? "WAV (16 kHz mono)" : "MP3";
}

/** Compression steps for MP3. WAV is always PCM 16 kHz mono. */
export type AudioQuality = "best" | "standard" | "compact" | "tiny";

export const AUDIO_QUALITIES: readonly AudioQuality[] = [
	"best",
	"standard",
	"compact",
	"tiny",
];

/** Target MP3 bitrate in kbps; null means near-transparent VBR. */
export function qualityBitrateKbps(quality: AudioQuality): number | null {
	switch (quality) {
		case "best":
			return null;
		case "standard":
			return 128;
		case "compact":
			return 64;
		case "tiny":
			return 32;
	}
}

export function qualityLabel(quality: AudioQuality): string {
	const bitrate = qualityBitrateKbps(quality);
	return bitrate === null ? "~190 kbps VBR" : `${bitrate} kbps`;
}

// ─── Stages ───────────────────────────────────────────────────────────────────

export type Stage =
	| "queued"
	| "extracting"
	| "loading_model"
	| "transcribing"
	| "finished"
	| "failed"
	| "cancelled";

// ─── Transcript ───────────────────────────────────────────────────────────────

/** Seconds to mm:ss, or hh:mm:ss past the first hour. */
export function formatClock(seconds: number): string {
	const total = Math.floor(Math.max(seconds, 0));
	const hours = Math.floor(total / 3600);
	const minutes = Math.floor((total % 3600) / 60);
	const rest = total % 60;
	const pad = (value: number) => String(value).padStart(2, "0");
	return hours > 0
		? `${pad(hours)}:${pad(minutes)}:${pad(rest)}`
		: `${pad(minutes)}:${pad(rest)}`;
}

export interface Segment {
	index: number;
	start: number;
	end: number;
	text: string;
}

/** A segment, with the one invariant the engine's output must keep. */
export function makeSegment(
	index: number,
	start: number,
	end: number,
	text: string,
): Segment {
	if (end < start) {
		throw new Error("Segment end is before its start");
	}
	return { index, start, end, text };
}

/** "00:03 - 00:11" — the label the transcript pane shows beside a line. */
export function segmentTimestamp(segment: Segment): string {
	return `${formatClock(segment.start)} - ${formatClock(segment.end)}`;
}

export interface Transcript {
	segments: Segment[];
	/** Language the engine detected or was told, when it reported one. */
	language: string | null;
	duration: number;
}

export function emptyTranscript(): Transcript {
	return { segments: [], language: null, duration: 0 };
}

/** The transcript as plain lines, blank segments dropped. */
export function transcriptText(transcript: Transcript): string {
	return transcript.segments
		.map((segment) => segment.text.trim())
		.filter((text) => text.length > 0)
		.join("\n");
}

export function transcriptIsEmpty(transcript: Transcript): boolean {
	return transcript.segments.every((segment) => segment.text.trim().length === 0);
}

/** The text as saved to disk, optionally with each line's time range. */
export function transcriptAsText(
	transcript: Transcript,
	timestamps = false,
): string {
	const lines = transcript.segments.filter(
		(segment) => segment.text.trim().length > 0,
	);
	return lines
		.map((segment) =>
			timestamps
				? `[${segmentTimestamp(segment)}] ${segment.text.trim()}`
				: segment.text.trim(),
		)
		.join("\n");
}

// ─── Models ───────────────────────────────────────────────────────────────────

export interface ModelInfo {
	/** The id whisper.cpp's model files are named after: ggml-<id>.bin */
	id: string;
	/** Approximate first-download size in megabytes. */
	sizeMb: number;
	hint: string;
}

export const MODELS: readonly ModelInfo[] = [
	{ id: "tiny", sizeMb: 75, hint: "Fastest, lower accuracy" },
	{ id: "base", sizeMb: 145, hint: "Fast, moderate accuracy" },
	{ id: "small", sizeMb: 484, hint: "Balanced speed and accuracy" },
	{ id: "medium", sizeMb: 1530, hint: "Default: higher accuracy, much slower" },
	{ id: "large-v3", sizeMb: 3090, hint: "Best accuracy, slowest" },
];

export const DEFAULT_MODEL = "medium";

export function isKnownModel(id: string): boolean {
	return MODELS.some((model) => model.id === id);
}
