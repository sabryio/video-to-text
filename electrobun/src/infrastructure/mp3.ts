/**
 * WAV to MP3, which is the one step of this app that needs ffmpeg and nothing
 * else: PyAV could decode but not encode, and so can the TS version — WAV is the
 * format that always works, MP3 is the small file you get when ffmpeg is there.
 */

import { existsSync, readFileSync, statSync } from "node:fs";
import { mkdir } from "node:fs/promises";
import { dirname } from "node:path";

import { AudioExtractionError, NoFfmpegError } from "../domain/errors";
import { qualityBitrateKbps, type AudioQuality } from "../domain/models";
import type { Mp3Encoder, ProgressSink } from "../domain/ports";
import { progressSeconds } from "./ffmpeg";
import { runProcess } from "./process";
import { which } from "./which";

export const NO_FFMPEG_MESSAGE =
	"MP3 conversion requires ffmpeg. Choose WAV instead, or install ffmpeg " +
	"(winget install Gyan.FFmpeg).";

export class FfmpegMp3Encoder implements Mp3Encoder {
	private readonly ffmpeg: string | null;

	constructor(executable?: string | null) {
		this.ffmpeg = executable === undefined ? which("ffmpeg") : executable;
	}

	get available(): boolean {
		return this.ffmpeg !== null;
	}

	async encode(
		wav: string,
		target: string,
		quality: AudioQuality,
		onProgress?: ProgressSink,
		signal?: AbortSignal,
	): Promise<string> {
		const ffmpeg = this.ffmpeg;
		if (!ffmpeg) {
			throw new NoFfmpegError();
		}
		const bitrate = qualityBitrateKbps(quality);
		const rateArgs = bitrate === null ? ["-q:a", "2"] : ["-b:a", `${bitrate}k`];
		const duration = wavDuration(wav);

		await mkdir(dirname(target), { recursive: true });
		const result = await runProcess(
			ffmpeg,
			[
				"-hide_banner",
				"-nostdin",
				"-y",
				"-i",
				wav,
				"-codec:a",
				"libmp3lame",
				...rateArgs,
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
			throw new AudioExtractionError("MP3 encoding was cancelled");
		}
		if (result.code !== 0) {
			throw new AudioExtractionError(
				`MP3 encoding failed: ${result.stderrTail.trim()}`,
			);
		}
		if (!existsSync(target) || statSync(target).size === 0) {
			throw new AudioExtractionError("MP3 output is empty");
		}
		onProgress?.(1);
		return target;
	}
}

/**
 * A WAV file's length in seconds, read from its own header: the byte rate from
 * `fmt ` and the size of `data`. Chunks are walked rather than assumed, because
 * ffmpeg writes a `LIST` chunk before the audio when the source carried tags.
 */
export function wavDuration(path: string): number {
	let bytes: Buffer;
	try {
		bytes = readFileSync(path);
	} catch {
		return 0;
	}
	if (bytes.byteLength < 12) return 0;
	if (bytes.toString("latin1", 0, 4) !== "RIFF") return 0;
	if (bytes.toString("latin1", 8, 12) !== "WAVE") return 0;

	let offset = 12;
	let byteRate = 0;
	while (offset + 8 <= bytes.byteLength) {
		const id = bytes.toString("latin1", offset, offset + 4);
		const size = bytes.readUInt32LE(offset + 4);
		if (id === "fmt " && offset + 8 + 16 <= bytes.byteLength) {
			byteRate = bytes.readUInt32LE(offset + 8 + 8);
		}
		if (id === "data") {
			const available = Math.min(size, bytes.byteLength - offset - 8);
			return byteRate > 0 ? available / byteRate : 0;
		}
		// Chunks are word-aligned: an odd size is followed by a pad byte.
		offset += 8 + size + (size % 2);
	}
	return 0;
}
