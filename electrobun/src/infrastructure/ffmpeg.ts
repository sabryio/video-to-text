/**
 * Audio extraction with ffmpeg, and the probe that comes before it.
 *
 * ffmpeg is asked for mono 16 kHz PCM WAV — the only shape whisper.cpp wants —
 * and it is asked with `-progress pipe:1`, which prints a `key=value` line per
 * update while the work happens. That is what makes the progress bar move
 * during a long file instead of jumping from 2% to 15% at the end.
 */

import { existsSync, statSync } from "node:fs";
import { mkdir } from "node:fs/promises";
import { dirname } from "node:path";

import {
	AudioExtractionError,
	NoAudioTrackError,
	NoFfmpegError,
} from "../domain/errors";
import type { AudioExtractor, MediaInfo, Prober, ProgressSink } from "../domain/ports";
import { captureProcess, runProcess } from "./process";
import { which } from "./which";

export const SAMPLE_RATE = 16_000;

export interface FfmpegOptions {
	/** Path to ffmpeg; discovered on PATH when omitted. */
	ffmpeg?: string | null;
	/** Path to ffprobe; discovered on PATH when omitted. */
	ffprobe?: string | null;
	sampleRate?: number;
}

export class FfmpegAudioExtractor implements AudioExtractor, Prober {
	private readonly ffmpeg: string | null;
	private readonly ffprobe: string | null;
	private readonly sampleRate: number;

	constructor(options: FfmpegOptions = {}) {
		this.ffmpeg = options.ffmpeg === undefined ? which("ffmpeg") : options.ffmpeg;
		this.ffprobe = options.ffprobe === undefined ? which("ffprobe") : options.ffprobe;
		this.sampleRate = options.sampleRate ?? SAMPLE_RATE;
	}

	get available(): boolean {
		return this.ffmpeg !== null;
	}

	get executable(): string | null {
		return this.ffmpeg;
	}

	async probe(source: string): Promise<MediaInfo> {
		if (!this.ffprobe) {
			// Without a probe there is nothing to say; extraction still tries and
			// reports ffmpeg's own error if the file has no audio.
			return { duration: 0, hasAudio: true };
		}
		try {
			const result = await captureProcess(
				this.ffprobe,
				[
					"-v",
					"error",
					"-print_format",
					"json",
					"-show_format",
					"-show_streams",
					source,
				],
				{ timeoutMs: 60_000 },
			);
			const data = JSON.parse(result.stdout || "{}") as {
				streams?: Array<{ codec_type?: string; duration?: string }>;
				format?: { duration?: string };
			};
			const streams = data.streams ?? [];
			const audio = streams.filter((stream) => stream.codec_type === "audio");
			const candidates: Array<string | undefined> = [
				data.format?.duration,
				...audio.map((stream) => stream.duration),
			];
			let duration = 0;
			for (const candidate of candidates) {
				const value = Number.parseFloat(candidate ?? "");
				if (Number.isFinite(value) && value > 0) {
					duration = value;
					break;
				}
			}
			// A file the probe could read no streams from at all is not evidence of
			// "no audio track" — it is a file ffmpeg should be allowed to complain
			// about itself, so its own message reaches the page.
			return { duration, hasAudio: streams.length === 0 || audio.length > 0 };
		} catch {
			return { duration: 0, hasAudio: true };
		}
	}

	async extract(
		source: string,
		target: string,
		onProgress?: ProgressSink,
		signal?: AbortSignal,
	): Promise<string> {
		const ffmpeg = this.ffmpeg;
		if (!ffmpeg) {
			throw new NoFfmpegError();
		}
		const { duration, hasAudio } = await this.probe(source);
		if (!hasAudio) {
			throw new NoAudioTrackError("File has no audio track");
		}

		await mkdir(dirname(target), { recursive: true });
		const result = await runProcess(
			ffmpeg,
			[
				"-hide_banner",
				"-nostdin",
				"-y",
				"-i",
				source,
				"-vn",
				"-ac",
				"1",
				"-ar",
				String(this.sampleRate),
				"-c:a",
				"pcm_s16le",
				"-f",
				"wav",
				"-progress",
				"pipe:1",
				"-nostats",
				target,
			],
			{
				signal,
				onLine: (line) => {
					if (!onProgress || duration <= 0) return;
					const seconds = progressSeconds(line);
					if (seconds === null) return;
					onProgress(Math.min(Math.max(seconds / duration, 0), 1));
				},
			},
		);

		if (result.aborted) {
			throw new AudioExtractionError("Audio extraction was cancelled");
		}
		if (result.code !== 0) {
			throw new AudioExtractionError(
				`Audio extraction failed: ${result.stderrTail.trim()}`,
			);
		}
		if (!existsSync(target) || statSync(target).size <= 44) {
			throw new AudioExtractionError("Extracted audio is empty");
		}
		onProgress?.(1);
		return target;
	}
}

/**
 * ffmpeg's progress line, in seconds: `out_time_us=1500000` or the older
 * `out_time_ms`, which is also microseconds despite its name.
 */
export function progressSeconds(line: string): number | null {
	const [key, value] = line.trim().split("=", 2);
	if (key !== "out_time_us" && key !== "out_time_ms") return null;
	const microseconds = Number.parseInt(value ?? "", 10);
	return Number.isFinite(microseconds) ? microseconds / 1_000_000 : null;
}
