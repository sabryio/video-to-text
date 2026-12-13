/**
 * Stand-ins for the ports, so the use cases can be tested with no ffmpeg, no
 * engine, and no window — the same way the Python original's tests run.
 */

import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type {
	AudioExtractor,
	FileCopier,
	MediaInfo,
	Mp3Encoder,
	ProgressSink,
	Prober,
	SegmentSink,
	TempWorkspace,
	Transcriber,
	TranscribeOptions,
} from "../../src/domain/ports";
import {
	makeSegment,
	type AudioQuality,
	type Transcript,
} from "../../src/domain/models";
import type { JobEvent, JobListener } from "../../src/application/models";

/** A directory that removes itself when the test is done. */
export function scratchDir(): { dir: string; dispose: () => void } {
	const dir = mkdtempSync(join(tmpdir(), "vtt-test-"));
	return { dir, dispose: () => rmSync(dir, { recursive: true, force: true }) };
}

/** Writes a small file with a supported extension and returns its path. */
export function mediaFile(dir: string, name = "clip.mp4"): string {
	const path = join(dir, name);
	writeFileSync(path, "not really a video, but a file that exists");
	return path;
}

export class FakeProber implements Prober {
	constructor(private readonly info: MediaInfo = { duration: 12, hasAudio: true }) {}

	async probe(): Promise<MediaInfo> {
		return this.info;
	}
}

export class FakeExtractor implements AudioExtractor {
	available = true;
	readonly calls: Array<{ source: string; target: string }> = [];
	readonly progress: number[] = [];
	failWith: Error | null = null;

	async extract(
		source: string,
		target: string,
		onProgress?: ProgressSink,
	): Promise<string> {
		this.calls.push({ source, target });
		for (const fraction of [0, 0.5, 1]) {
			this.progress.push(fraction);
			onProgress?.(fraction);
		}
		if (this.failWith) throw this.failWith;
		return target;
	}
}

export class FakeTranscriber implements Transcriber {
	readonly calls: Array<{ audio: string; options: TranscribeOptions }> = [];
	lines: string[] = ["first words", "second words"];
	language: string | null = "ar";
	duration = 12;
	failWith: Error | null = null;

	async transcribe(
		audio: string,
		options: TranscribeOptions,
	): Promise<Transcript> {
		this.calls.push({ audio, options });
		const segments = [];
		for (const [index, text] of this.lines.entries()) {
			const segment = makeSegment(index, index * 3, index * 3 + 3, text);
			segments.push(segment);
			options.onSegment(segment);
			options.onProgress?.((index + 1) / this.lines.length);
		}
		if (this.failWith) throw this.failWith;
		return { segments, language: this.language, duration: this.duration };
	}
}

export class FakeEncoder implements Mp3Encoder {
	available = true;
	readonly calls: Array<{ wav: string; target: string; quality: AudioQuality }> = [];

	async encode(
		wav: string,
		target: string,
		quality: AudioQuality,
		onProgress?: ProgressSink,
	): Promise<string> {
		this.calls.push({ wav, target, quality });
		onProgress?.(1);
		return target;
	}
}

export class FakeCopier implements FileCopier {
	readonly calls: Array<{ source: string; target: string }> = [];

	async copy(source: string, target: string): Promise<string> {
		this.calls.push({ source, target });
		return target;
	}
}

export class FakeWorkspace implements TempWorkspace {
	readonly audioPaths: string[] = [];
	cleaned = false;

	constructor(private readonly root = "/tmp/vtt-fake-workspace") {}

	audioPath(stem: string): string {
		const path = `${this.root}/${stem}.wav`;
		this.audioPaths.push(path);
		return path;
	}

	cleanup(): void {
		this.cleaned = true;
	}
}

/** Collects every event a job reports, in order. */
export class EventLog implements JobListener {
	readonly events: JobEvent[] = [];

	onEvent(event: JobEvent): void {
		this.events.push(event);
	}

	kinds(): string[] {
		return this.events.map((event) => event.kind);
	}

	stages(): string[] {
		return this.events
			.filter((event) => event.kind === "stage")
			.map((event) => event.stage ?? "");
	}

	of(kind: JobEvent["kind"]): JobEvent[] {
		return this.events.filter((event) => event.kind === kind);
	}

	/** The segments that arrived, in the order they arrived. */
	segmentTexts(): string[] {
		return this.of("segment").map((event) => event.segment?.text ?? "");
	}
}

export { type SegmentSink };
