/**
 * The composition root: pick the tools this machine has, wire the layers, and
 * open the window.
 *
 * Everything platform-specific is decided here and nowhere else — which ffmpeg,
 * whether whisper.cpp exists, where the models are, where the settings file
 * lives. The layers below take what they are given.
 */

import { BrowserView, BrowserWindow, Utils } from "electrobun/main";

import { ExtractAudioUseCase } from "../application/extractAudio";
import { JobManager } from "../application/jobManager";
import { SaveTextUseCase } from "../application/saveText";
import { TranscribeUseCase } from "../application/useCase";
import { MODELS, extensionOf, isSupportedExtension } from "../domain/models";
import { FfmpegAudioExtractor } from "../infrastructure/ffmpeg";
import { NodeFileCopier } from "../infrastructure/files";
import { FfmpegMp3Encoder } from "../infrastructure/mp3";
import { SystemOpener } from "../infrastructure/opener";
import { JsonSettingsStore } from "../infrastructure/settings";
import { Utf8TextWriter } from "../infrastructure/textFile";
import { NoEngine, WhisperCpp } from "../infrastructure/whisper";
import { tempWorkspaceFactory } from "../infrastructure/workspace";
import { Bridge, hubListener, type Dialogs } from "./bridge";
import { JobHub } from "./hub";
import type { AppRPC } from "./schema";

const WINDOW_WIDTH = 1040;
const WINDOW_HEIGHT = 780;

// ── the tools this machine has ───────────────────────────────────────────────

const ffmpeg = new FfmpegAudioExtractor();
const encoder = new FfmpegMp3Encoder();
const engine = WhisperCpp.discover();
const installedModels = engine
	? engine.modelsInstalled(MODELS.map((model) => model.id))
	: [];

console.log(
	`ffmpeg: ${ffmpeg.executable ?? "not found (audio extraction and MP3 are unavailable)"}`,
);
console.log(
	engine
		? `whisper.cpp: ${engine.executable}, models in ${engine.modelsDir} (${installedModels.join(", ") || "none downloaded"})`
		: "whisper.cpp: whisper-cli not found on PATH (transcription unavailable; audio-only still works)",
);

// ── the app, wired ───────────────────────────────────────────────────────────

const manager = new JobManager();
const settings = new JsonSettingsStore();
const copier = new NodeFileCopier();
const workspaceFactory = tempWorkspaceFactory();

const transcribe = new TranscribeUseCase(ffmpeg, engine ?? new NoEngine(), workspaceFactory);
const exportAudio = new ExtractAudioUseCase(ffmpeg, encoder, copier, workspaceFactory);
const saver = new SaveTextUseCase(new Utf8TextWriter());

const dialogs: Dialogs = {
	async chooseFile() {
		const chosen = await Utils.openFileDialog({
			startingFolder: process.env.HOME ?? process.env.USERPROFILE ?? "~/",
			canChooseFiles: true,
			canChooseDirectory: false,
			allowsMultipleSelection: false,
		});
		return chosen.find((path) => path.length > 0) ?? null;
	},
	async chooseFolder(startingFolder) {
		const chosen = await Utils.openFileDialog({
			startingFolder: startingFolder ?? process.env.HOME ?? "~/",
			canChooseFiles: false,
			canChooseDirectory: true,
			allowsMultipleSelection: false,
		});
		return chosen.find((path) => path.length > 0) ?? null;
	},
};

// Values the page is sent before it has attached its listeners are held here and
// flushed on pageReady, so a file named on the command line is not lost while
// the webview is still starting. `send` is assigned once the window exists; a
// job cannot start before then, so nothing is dropped in the gap.
let send: (key: string, value: unknown) => void = () => {};

const hub = new JobHub((key, value) => send(key, value), {
	history: (jobId) => manager.history(jobId),
});
manager.addListener(hubListener(hub));

const bridge = new Bridge({
	manager,
	settings,
	saver,
	transcribe,
	exportAudio,
	encoder,
	copier,
	opener: new SystemOpener(),
	hub,
	modelsInstalled: installedModels,
	dialogs,
	push: (key, value) => send(key, value),
});

const rpc = BrowserView.defineRPC<AppRPC>({
	// A folder chooser can stay open as long as the person needs; a request that
	// waits on one must not be given up on.
	maxRequestTime: Number.POSITIVE_INFINITY,
	handlers: {
		requests: {
			bootstrap: () => bridge.bootstrap(),
			choose_file: () => bridge.chooseFile(),
			use_path: (params) => bridge.usePath(params),
			start: (params) => bridge.start(params),
			cancel: () => bridge.cancel(),
			snapshot: () => bridge.snapshot(),
			save_text: (params) => bridge.saveText(params),
			save_audio_copy: (params) => bridge.saveAudioCopy(params),
			save_settings: (params) => bridge.saveSettings(params),
			open_folder: (params) => bridge.openFolder(params),
			watch_job: (params) => bridge.watchJob(params),
			sub_ready: (params) => hub.ready(params.id),
			sub_cancel: (params) => hub.cancel(params.id),
		},
		messages: {},
	},
});

const mainWindow = new BrowserWindow({
	title: "Video & Audio to Text",
	url: "views://mainview/index.html",
	frame: {
		width: WINDOW_WIDTH,
		height: WINDOW_HEIGHT,
		x: 120,
		y: 80,
	},
	rpc,
});

let pageReady = false;
const held: Array<{ key: string; value: unknown }> = [];

send = (key, value) => {
	if (!pageReady) {
		held.push({ key, value });
		return;
	}
	mainWindow.webview.rpc?.send.state({ key, value });
};

// The page tells us when its listeners are attached.
rpc.addMessageListener("pageReady", () => {
	pageReady = true;
	for (const item of held.splice(0)) {
		mainWindow.webview.rpc?.send.state({ key: item.key, value: item.value });
	}
});

// A file named on the command line is loaded as if it had been chosen; it is
// also how the app is driven without a mouse.
const fromCommandLine = process.argv
	.slice(2)
	.find((argument) => isSupportedExtension(extensionOf(argument)));
if (fromCommandLine) {
	bridge.pushFile(fromCommandLine);
}

console.log("video-to-text (Electrobun) started");
