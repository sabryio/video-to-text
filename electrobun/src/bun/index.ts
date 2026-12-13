/**
 * The composition root: pick the tools this machine has, wire the layers, serve
 * the procedures, and open the window.
 *
 * Everything platform-specific is decided here and nowhere else — which ffmpeg,
 * whether whisper.cpp exists, where the models are, where the settings file
 * lives. The layers below take what they are given.
 *
 * Two things cross the window boundary, and they are deliberately different:
 *   - calls go through oRPC, over Electrobun's own transport, from the
 *     `orpc-electrobun` package beside this app;
 *   - pushes stay on Electrobun's messages, because a pushed value is not a call
 *     and putting it through a request/response contract would be worse for the
 *     app than for the README.
 */

import { BrowserView, BrowserWindow, Utils } from "electrobun/main";
import { serveOverElectrobun } from "orpc-electrobun";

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
import { Bridge, type Dialogs } from "./bridge";
import { createRouter } from "./router";
import type { AppRPC } from "./schema";
import { JobStreams } from "./streams";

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
// the webview is still starting.
let pageReady = false;
const held: Array<{ key: string; value: unknown }> = [];

const bridge = new Bridge({
	manager,
	settings,
	saver,
	transcribe,
	exportAudio,
	encoder,
	copier,
	opener: new SystemOpener(),
	modelsInstalled: installedModels,
	dialogs,
	push: (key, value) => sendState(key, value),
});
const streams = new JobStreams(manager);
const router = createRouter();

const rpc = BrowserView.defineRPC<AppRPC>({
	maxRequestTime: Number.POSITIVE_INFINITY,
	handlers: { requests: {}, messages: {} },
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

const webviewRpc = mainWindow.webview.rpc;
if (!webviewRpc) {
	throw new Error("the window has no RPC object; nothing could reach the page");
}

function sendState(key: string, value: unknown): void {
	if (!pageReady) {
		held.push({ key, value });
		return;
	}
	webviewRpc?.send.state({ key, value });
}

// The procedures, over Electrobun's transport, from the package beside the app.
serveOverElectrobun({
	router,
	rpc: webviewRpc,
	context: { bridge, streams },
	onError: (error) => console.error("orpc:", error),
});

// The page tells us when its listeners are attached.
webviewRpc.addMessageListener("pageReady", () => {
	pageReady = true;
	for (const item of held.splice(0)) {
		webviewRpc.send.state({ key: item.key, value: item.value });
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
