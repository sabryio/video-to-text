/**
 * whisper.cpp, run as `whisper-cli` — the same engine the Go and Rust rewrites
 * use, so all three native versions transcribe with one thing instead of three
 * (the Python original used faster-whisper, which is a CTranslate2 build of the
 * same model family; that difference is in the README).
 *
 * The engine talks while it works, and that is the whole point: a segment line
 * is pushed to the page the moment whisper.cpp prints it, and the progress lines
 * it prints during a window move the bar.
 */

import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

import {
	ModelNotInstalledError,
	NoEngineError,
	TranscriptionError,
} from "../domain/errors";
import {
	makeSegment,
	type Segment,
	type Transcript,
} from "../domain/models";
import type { Transcriber, TranscribeOptions } from "../domain/ports";
import { runProcess } from "./process";
import { which } from "./which";

/** Binary names, in the order they are looked for. */
export const ENGINE_NAMES = ["whisper-cli", "whisper-cpp"] as const;

export interface EngineLocation {
	binary: string;
	/** Where ggml-<id>.bin files are looked for. */
	modelsDir: string;
	/** Every directory searched, in order — for the "put the model here" message. */
	searched: string[];
}

/**
 * The directories a model may live in, most specific first:
 *   V2T_MODELS, then a per-user cache, then a per-user data dir, then a temp dir.
 * On Windows the per-user cache is under the profile too, so one list serves
 * every platform without a fixed path that only works on one of them.
 */
export function defaultModelDirs(
	env: NodeJS.ProcessEnv = process.env,
	platform: NodeJS.Platform = process.platform,
	home: string = homedir(),
): string[] {
	const dirs: string[] = [];
	const override = env.V2T_MODELS;
	if (override && override.trim().length > 0) {
		dirs.push(override);
	}
	if (platform === "win32") {
		const localAppData = env.LOCALAPPDATA;
		if (localAppData) dirs.push(join(localAppData, "whisper.cpp", "models"));
		dirs.push(join(home, ".cache", "whisper.cpp"));
		dirs.push(join(home, "AppData", "Local", "whisper.cpp", "models"));
	} else {
		dirs.push(join(home, ".cache", "whisper.cpp"));
		dirs.push(join(home, ".local", "share", "whisper.cpp"));
	}
	dirs.push(join(env.TMPDIR ?? env.TEMP ?? "/tmp", "whisper.cpp", "models"));
	return [...new Set(dirs)];
}

export class WhisperCpp implements Transcriber {
	constructor(private readonly location: EngineLocation) {}

	/**
	 * Finds the engine and its model directory, or null when this machine has no
	 * whisper.cpp. The directory is created only in the message a missing model
	 * produces; nothing is written here.
	 */
	static discover(
		options: { binary?: string | null; modelsDirs?: string[] } = {},
	): WhisperCpp | null {
		const binary =
			options.binary === undefined
				? (ENGINE_NAMES.map((name) => which(name)).find((path) => path !== null) ??
					null)
				: options.binary;
		if (!binary) return null;
		const searched = options.modelsDirs ?? defaultModelDirs();
		const existing = searched.find((dir) => existsSync(dir));
		return new WhisperCpp({
			binary,
			modelsDir: existing ?? searched[0] ?? ".",
			searched,
		});
	}

	get executable(): string {
		return this.location.binary;
	}

	get modelsDir(): string {
		return this.location.modelsDir;
	}

	get searchedDirs(): string[] {
		return [...this.location.searched];
	}

	/** The model file for an id, or null when it is not downloaded. */
	modelPath(id: string): string | null {
		for (const dir of this.location.searched) {
			const path = join(dir, `ggml-${id}.bin`);
			if (existsSync(path)) return path;
		}
		return null;
	}

	/** Which of the offered models are actually here. */
	modelsInstalled(ids: readonly string[]): string[] {
		return ids.filter((id) => this.modelPath(id) !== null);
	}

	async transcribe(
		audio: string,
		options: TranscribeOptions,
	): Promise<Transcript> {
		const modelPath = this.modelPath(options.model);
		if (!modelPath) {
			throw new ModelNotInstalledError(options.model, this.location.modelsDir);
		}

		const args = [
			"-m",
			modelPath,
			"-f",
			audio,
			// -ml and -sow stop the engine folding a whole 30 second window into
			// one block, which is how the original's faster-whisper reads.
			"-pp",
			"-otxt",
			"-ml",
			"64",
			"-sow",
		];
		if (options.language && options.language !== "auto") {
			args.push("-l", options.language);
		}

		const segments: Segment[] = [];
		let lastPercent = -1;
		const result = await runProcess(this.location.binary, args, {
			signal: options.signal,
			onLine: (line) => {
				const percent = parseProgressLine(line);
				if (percent !== null) {
					if (percent !== lastPercent) {
						lastPercent = percent;
						options.onProgress?.(percent);
					}
					return;
				}
				const parsed = parseSegmentLine(line);
				if (!parsed) return;
				const segment = makeSegment(segments.length, parsed.start, parsed.end, parsed.text);
				segments.push(segment);
				options.onSegment(segment);
			},
		});

		if (result.aborted) {
			throw new TranscriptionError("Transcription was cancelled");
		}
		if (result.code !== 0) {
			throw new TranscriptionError(
				`The engine stopped before it finished: ${result.stderrTail.trim()}`,
			);
		}
		options.onProgress?.(1);

		const duration =
			segments.length > 0 ? Math.max(...segments.map((segment) => segment.end)) : 0;
		return {
			segments,
			// whisper.cpp prints the detected language only in its banner, which it
			// prints on stderr before the segments; the caller asked for one or
			// left it to the engine, and the transcript reports what was asked.
			language: options.language && options.language !== "auto" ? options.language : null,
			duration,
		};
	}
}

/**
 * A segment line: `[00:00:00.000 --> 00:00:11.000]   the words`.
 * whisper.cpp prints these to stdout as it goes, and the same shape appears in
 * the .txt file it writes when -otxt is set.
 */
export function parseSegmentLine(line: string): {
	start: number;
	end: number;
	text: string;
} | null {
	const trimmed = line.trim();
	if (!trimmed.startsWith("[")) return null;
	const close = trimmed.indexOf("]");
	if (close < 0) return null;
	const range = trimmed.slice(1, close);
	const arrow = range.indexOf("-->");
	if (arrow < 0) return null;
	const start = parseStamp(range.slice(0, arrow).trim());
	const end = parseStamp(range.slice(arrow + 3).trim());
	if (start === null || end === null) return null;
	return { start, end, text: trimmed.slice(close + 1).trim() };
}

/** hh:mm:ss.mmm (or a comma for the fraction, as SRT writes it). */
export function parseStamp(stamp: string): number | null {
	const parts = stamp.split(/[:,.]/);
	if (parts.length < 3) return null;
	const [hours, minutes, seconds, fraction] = parts;
	const h = Number.parseFloat(hours ?? "");
	const m = Number.parseFloat(minutes ?? "");
	const s = Number.parseFloat(seconds ?? "");
	const f = fraction === undefined ? 0 : Number.parseFloat(fraction);
	if (![h, m, s, f].every((value) => Number.isFinite(value))) return null;
	return h * 3600 + m * 60 + s + f / 1000;
}

/**
 * whisper.cpp's progress line, as a 0..1 fraction:
 * `whisper_print_progress_callback: progress = 25%`.
 */
export function parseProgressLine(line: string): number | null {
	const marker = "progress =";
	const at = line.indexOf(marker);
	if (at < 0) return null;
	const rest = line.slice(at + marker.length).trim();
	const digits = /^\d+/.exec(rest);
	if (!digits) return null;
	const percent = Number.parseInt(digits[0], 10);
	if (!Number.isFinite(percent)) return null;
	return Math.min(Math.max(percent / 100, 0), 1);
}

/**
 * The engine this machine does not have. A transcribe request reaches it and
 * fails with the sentence that says what to install, instead of the app
 * refusing to start: audio-only mode works without whisper.cpp.
 */
export class NoEngine implements Transcriber {
	async transcribe(): Promise<Transcript> {
		throw new NoEngineError();
	}
}

/** Throws the "no engine" error a transcribe request would hit. */
export function requireEngine(engine: WhisperCpp | null): WhisperCpp {
	if (!engine) throw new NoEngineError();
	return engine;
}
