/**
 * The bridge: every call the page can make, in one place, with the business
 * logic staying in the inner layers.
 *
 * It is the same surface the Python original exposed through pywebview.api —
 * bootstrap, choose_file, use_path, start, cancel, snapshot, save_text,
 * save_audio_copy, save_settings, open_folder, watch_job — so the React page
 * that talks to it is the app's own page, not a rewrite.
 *
 * One difference the platform forces: Electrobun's core has an open dialog and
 * no save dialog. Where the Python opened a save dialog, this asks for a folder
 * and writes the suggested file name into it. The page still gets a path back,
 * and a dismissal is still `{ cancelled: true }`.
 */

import { existsSync, statSync } from "node:fs";
import { basename, extname, join } from "node:path";

import type { ExportAudioRequest, JobListener, TranscribeRequest } from "../application/models";
import type { JobManager } from "../application/jobManager";
import { parentOf, stemOf, suggestedTextFilename } from "../application/naming";
import type { SaveTextUseCase } from "../application/saveText";
import type { ExtractAudioUseCase } from "../application/extractAudio";
import type { TranscribeUseCase } from "../application/useCase";
import {
	AUDIO_QUALITIES,
	DEFAULT_MODEL,
	MODELS,
	SUPPORTED_EXTENSIONS,
	extensionOf,
	formatExtension,
	isSupportedExtension,
	qualityLabel,
	type AudioFormat,
	type AudioQuality as Quality,
} from "../domain/models";
import type {
	FileCopier,
	Mp3Encoder,
	Opener,
	Settings,
	SettingsStore,
} from "../domain/ports";
import { NO_FFMPEG_MESSAGE } from "../infrastructure/mp3";
import type { ApiInputs, ApiOutputs, SubscriptionDescriptor } from "./schema";
import type { JobHub } from "./hub";

const MODE_TRANSCRIBE = "transcribe";
const MODE_AUDIO = "audio";

const QUALITY_NOTES: Record<Quality, string> = {
	best: "Largest MP3 files — keeps everything audible.",
	standard: "Good balance of size and fidelity.",
	compact: "Much smaller files; fine for speech.",
	tiny: "Smallest files — speech only.",
};

/** The two native dialogs this app needs, as functions so tests can stand in. */
export interface Dialogs {
	/** An open dialog filtered to media files; null when dismissed. */
	chooseFile(): Promise<string | null>;
	/** A folder chooser; null when dismissed. */
	chooseFolder(startingFolder?: string): Promise<string | null>;
}

export interface BridgeDeps {
	manager: JobManager;
	settings: SettingsStore;
	saver: SaveTextUseCase;
	transcribe: TranscribeUseCase;
	exportAudio: ExtractAudioUseCase;
	encoder: Mp3Encoder;
	copier: FileCopier;
	opener: Opener;
	hub: JobHub;
	/** The model ids this machine actually has downloaded. */
	modelsInstalled: string[];
	dialogs: Dialogs;
	/** Writes one state value to the page (used for drag-and-drop pushes). */
	push: (key: string, value: unknown) => void;
}

export interface FileInfo {
	path: string;
	name: string;
	sizeMb: number;
}

export class Bridge {
	private current: FileInfo | null = null;
	private lastOutput = "";

	constructor(private readonly deps: BridgeDeps) {}

	// ── the page's procedures ───────────────────────────────────────────────

	bootstrap(): ApiOutputs["bootstrap"] {
		const settings = this.deps.settings.load();
		const installed = this.deps.modelsInstalled;
		const preferred = this.preferredModel(settings.model_size, installed);
		const mp3Ready = this.deps.encoder.available;

		return {
			models: MODELS.map((model) => ({
				name: model.id,
				sizeMb: model.sizeMb,
				hint: installed.includes(model.id)
					? model.hint
					: `${model.hint} — not downloaded`,
			})),
			defaultModel: preferred,
			settings: asRecord(settings),
			supportedExtensions: [...SUPPORTED_EXTENSIONS],
			running: this.deps.manager.isRunning,
			modes: [
				{ name: MODE_TRANSCRIBE, label: "Transcribe" },
				{ name: MODE_AUDIO, label: "Audio only" },
			],
			formats: [
				{
					name: "wav",
					label: "WAV — 16 kHz mono",
					available: true,
					note: "Uncompressed — pick MP3 for a much smaller file",
				},
				{
					name: "mp3",
					label: "MP3",
					available: mp3Ready,
					note: mp3Ready
						? "Choose a quality below to control the file size"
						: "Requires ffmpeg (winget install Gyan.FFmpeg); WAV is used without it",
				},
			],
			qualities: AUDIO_QUALITIES.map((quality) => ({
				name: quality,
				label: `${quality.charAt(0).toUpperCase()}${quality.slice(1)} — ${qualityLabel(quality)}`,
				note: QUALITY_NOTES[quality],
			})),
		};
	}

	async chooseFile(): Promise<ApiOutputs["choose_file"]> {
		const path = await this.deps.dialogs.chooseFile();
		if (!path) return { cancelled: true };
		const info = this.fileInfo(path);
		this.current = info;
		return info;
	}

	usePath(input: ApiInputs["use_path"]): ApiOutputs["use_path"] {
		const info = this.fileInfo(input.path);
		this.current = info;
		return info;
	}

	async start(input: ApiInputs["start"]): Promise<ApiOutputs["start"]> {
		if (this.deps.manager.isRunning) {
			throw new Error("A job is already running");
		}
		const source = input.path;
		this.fileInfo(source); // refuses a file this app cannot read, before any work

		if (input.mode === MODE_AUDIO) {
			return this.startAudio(input);
		}
		return this.startTranscribe(input);
	}

	cancel(): ApiOutputs["cancel"] {
		this.deps.manager.cancel();
		return { cancelling: true };
	}

	snapshot(): ApiOutputs["snapshot"] {
		const state = this.deps.manager.snapshot();
		return {
			jobId: state.jobId,
			running: state.running,
			stage: state.stage,
			percent: state.percent,
			message: state.message,
			language: state.language ?? "",
			segmentCount: state.segmentCount,
			duration: state.duration,
			elapsed: state.elapsed,
			error: state.error,
			outputPath: state.outputPath,
		};
	}

	async saveText(input: ApiInputs["save_text"]): Promise<ApiOutputs["save_text"]> {
		const transcript = this.deps.manager.currentTranscript;
		let target = input.path ?? "";
		if (!target) {
			const source = input.source || this.current?.path || "transcript";
			const folder = await this.deps.dialogs.chooseFolder(parentOf(source));
			if (!folder) return { cancelled: true };
			target = join(folder, suggestedTextFilename(source));
		}
		const saved = await this.deps.saver.save(transcript, target, input.timestamps ?? false);
		return { path: saved };
	}

	async saveAudioCopy(
		input: ApiInputs["save_audio_copy"],
	): Promise<ApiOutputs["save_audio_copy"]> {
		const source = input.path || this.lastOutput;
		if (!source) throw new Error("No audio file has been saved yet");
		if (!existsSync(source)) throw new Error("Audio file not found");
		const folder = await this.deps.dialogs.chooseFolder(parentOf(source));
		if (!folder) return { cancelled: true };
		const copied = await this.deps.copier.copy(source, join(folder, basename(source)));
		return { path: copied };
	}

	saveSettings(input: ApiInputs["save_settings"]): ApiOutputs["save_settings"] {
		if (input.quality !== undefined && !isQuality(input.quality)) {
			throw new Error("Unknown audio quality");
		}
		const values: Settings = {};
		if (input.model_size !== undefined) values.model_size = input.model_size;
		if (input.language !== undefined) values.language = input.language;
		if (input.timestamps !== undefined) values.timestamps = input.timestamps;
		if (input.quality !== undefined) values.quality = input.quality;
		this.deps.settings.save(values);
		return { saved: true, settings: asRecord(this.deps.settings.load()) };
	}

	async openFolder(input: ApiInputs["open_folder"]): Promise<ApiOutputs["open_folder"]> {
		if (!existsSync(input.path)) {
			throw new Error("Path does not exist");
		}
		await this.deps.opener.openFolder(input.path);
		const folder = statSync(input.path).isDirectory() ? input.path : parentOf(input.path);
		return { opened: folder };
	}

	watchJob(input: ApiInputs["watch_job"]): SubscriptionDescriptor {
		return this.deps.hub.open(input.jobId);
	}

	// ── pushes towards the page ─────────────────────────────────────────────

	/**
	 * A path that arrived from outside the page (a file named on the command
	 * line). The page shows it exactly as if it had been chosen.
	 */
	pushFile(path: string): void {
		try {
			const info = this.fileInfo(path);
			this.current = info;
			this.deps.push("vtt_file", info);
		} catch (error) {
			this.deps.push("vtt_error", error instanceof Error ? error.message : String(error));
		}
	}

	// ── internals ───────────────────────────────────────────────────────────

	private startTranscribe(input: ApiInputs["start"]): ApiOutputs["start"] {
		const language = input.language && input.language !== "auto" ? input.language : null;
		const request: TranscribeRequest = {
			source: input.path,
			model: input.model_size || this.preferredModel(this.deps.settings.load().model_size, this.deps.modelsInstalled),
			language,
		};
		const useCase = this.deps.transcribe;

		this.lastOutput = "";
		const jobId = this.deps.manager.start(async (token, listener, id) => {
			await useCase.run(request, token, listener, id);
		});
		return { jobId, mode: MODE_TRANSCRIBE };
	}

	private async startAudio(input: ApiInputs["start"]): Promise<ApiOutputs["start"]> {
		const format = (input.format || "wav") as AudioFormat;
		if (format !== "wav" && format !== "mp3") {
			throw new Error("Unknown audio format");
		}
		const quality = (input.quality || "standard") as Quality;
		if (!isQuality(quality)) {
			throw new Error("Unknown audio quality");
		}
		if (format === "mp3" && !this.deps.encoder.available) {
			throw new Error(NO_FFMPEG_MESSAGE);
		}

		let target = input.target ?? "";
		if (!target) {
			const folder = await this.deps.dialogs.chooseFolder(parentOf(input.path));
			if (!folder) return { cancelled: true };
			target = join(folder, `${stemOf(input.path)}${formatExtension(format)}`);
		}
		if (extname(target).toLowerCase() !== formatExtension(format)) {
			target = `${target.slice(0, target.length - extname(target).length)}${formatExtension(format)}`;
		}

		const request: ExportAudioRequest = {
			source: input.path,
			target,
			format,
			quality,
		};
		const useCase = this.deps.exportAudio;

		this.lastOutput = target;
		const jobId = this.deps.manager.start(async (token, listener, id) => {
			await useCase.run(request, token, listener, id);
		});
		return { jobId, mode: MODE_AUDIO, outputPath: target };
	}

	/** The model to start on: what was saved, else the default, else one that is here. */
	private preferredModel(saved: string | undefined, installed: string[]): string {
		if (saved && installed.includes(saved)) return saved;
		if (installed.includes(DEFAULT_MODEL)) return DEFAULT_MODEL;
		return installed[0] ?? saved ?? DEFAULT_MODEL;
	}

	private fileInfo(path: string): FileInfo {
		if (!existsSync(path) || !statSync(path).isFile()) {
			throw new Error("File not found");
		}
		const extension = extensionOf(path);
		if (!isSupportedExtension(extension)) {
			throw new Error(`Unsupported format: ${extension || "(no extension)"}`);
		}
		const size = statSync(path).size;
		return {
			path,
			name: basename(path),
			sizeMb: Math.round((size / (1024 * 1024)) * 100) / 100,
		};
	}
}

/** The settings as the wire sees them: a plain record of what is set. */
function asRecord(settings: Settings): Record<string, unknown> {
	const out: Record<string, unknown> = {};
	for (const [key, value] of Object.entries(settings)) {
		if (value !== undefined) out[key] = value;
	}
	return out;
}

function isQuality(value: string): value is Quality {
	return (AUDIO_QUALITIES as readonly string[]).includes(value);
}

/** The listener that forwards a job's events into the subscription hub. */
export function hubListener(hub: JobHub): JobListener {
	return { onEvent: (event) => hub.publish(event) };
}
