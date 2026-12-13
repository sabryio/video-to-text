/**
 * The ports the use cases talk to. Everything here is an interface: the use
 * cases name what they need (probe a file, extract audio, transcribe, write
 * text, hold a scratch directory) and the infrastructure decides how.
 */

import type { AudioQuality, Segment, Transcript } from "./models";

/** A fraction from 0 to 1. */
export type ProgressSink = (fraction: number) => void;

/** Called once per finished segment, as soon as it is ready. */
export type SegmentSink = (segment: Segment) => void;

export interface MediaInfo {
	/** Seconds; 0 when the file's duration could not be read. */
	duration: number;
	hasAudio: boolean;
}

/** Reads a media file's duration and whether it carries an audio track. */
export interface Prober {
	probe(source: string): Promise<MediaInfo>;
}

/** Converts any video or audio file to mono 16 kHz PCM WAV. */
export interface AudioExtractor {
	readonly available: boolean;
	extract(
		source: string,
		target: string,
		onProgress?: ProgressSink,
		signal?: AbortSignal,
	): Promise<string>;
}

export interface TranscribeOptions {
	/** Model id, e.g. "tiny"; the engine maps it to its own model file. */
	model: string;
	/** Language code, or null to let the engine detect it. */
	language: string | null;
	onSegment: SegmentSink;
	onProgress?: ProgressSink;
	/** Aborting stops the engine rather than waiting for it. */
	signal?: AbortSignal;
}

export interface Transcriber {
	transcribe(audio: string, options: TranscribeOptions): Promise<Transcript>;
}

/** Converts WAV to MP3 at the requested quality. Needs ffmpeg. */
export interface Mp3Encoder {
	readonly available: boolean;
	encode(
		wav: string,
		target: string,
		quality: AudioQuality,
		onProgress?: ProgressSink,
		signal?: AbortSignal,
	): Promise<string>;
}

/** Saves text to a file on disk. */
export interface TextWriter {
	write(target: string, text: string): Promise<void>;
}

/** Copies a file from one place to another. */
export interface FileCopier {
	copy(source: string, target: string): Promise<string>;
}

/** A scratch directory for the intermediate audio file. */
export interface TempWorkspace {
	audioPath(stem: string): string;
	cleanup(): void;
}

/** Shows a folder in the operating system's file manager. */
export interface Opener {
	openFolder(path: string): Promise<void>;
}

/** The settings that survive a restart. */
export interface Settings {
	model_size?: string;
	language?: string;
	timestamps?: boolean;
	quality?: string;
}

export interface SettingsStore {
	load(): Settings;
	save(values: Settings): void;
}
