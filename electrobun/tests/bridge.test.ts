import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { ExtractAudioUseCase } from "../src/application/extractAudio";
import { JobManager } from "../src/application/jobManager";
import { SaveTextUseCase } from "../src/application/saveText";
import { TranscribeUseCase } from "../src/application/useCase";
import { Bridge, type BridgeDeps, type Dialogs } from "../src/bun/bridge";
import { FRAME_STATE_KEY, JobHub } from "../src/bun/hub";
import { Utf8TextWriter } from "../src/infrastructure/textFile";
import type { Settings } from "../src/domain/ports";
import type { Mp3Encoder } from "../src/domain/ports";
import {
	FakeCopier,
	FakeEncoder,
	FakeExtractor,
	FakeTranscriber,
	FakeWorkspace,
	mediaFile,
	scratchDir,
} from "./support/fakes";

let dir: string;
let dispose: () => void;

beforeEach(() => {
	const scratch = scratchDir();
	dir = scratch.dir;
	dispose = scratch.dispose;
});

afterEach(() => {
	dispose();
});

class MemorySettings {
	values: Settings = {};
	load(): Settings {
		return { ...this.values };
	}
	save(values: Settings): void {
		this.values = { ...this.values, ...values };
	}
}

class RecordingDialogs implements Dialogs {
	filePath: string | null = null;
	folderPath: string | null = null;
	readonly asked: Array<string | undefined> = [];

	async chooseFile(): Promise<string | null> {
		return this.filePath;
	}

	async chooseFolder(startingFolder?: string): Promise<string | null> {
		this.asked.push(startingFolder);
		return this.folderPath;
	}
}

interface Harness {
	bridge: Bridge;
	manager: JobManager;
	hub: JobHub;
	frames: Array<{ id: string; seq: number; frame: { event: string; data?: any } }>;
	pushes: Array<{ key: string; value: unknown }>;
	settings: MemorySettings;
	dialogs: RecordingDialogs;
	encoder: Mp3Encoder;
	transcriber: FakeTranscriber;
}

function harness(overrides: Partial<BridgeDeps> = {}, options: { encoder?: Mp3Encoder } = {}): Harness {
	const frames: Harness["frames"] = [];
	const pushes: Harness["pushes"] = [];
	const sink = (key: string, value: unknown): void => {
		if (key === FRAME_STATE_KEY) {
			frames.push(value as Harness["frames"][number]);
		} else {
			pushes.push({ key, value });
		}
	};
	const manager = new JobManager();
	const hub = new JobHub(sink, { history: (jobId) => manager.history(jobId) });
	const extractor = new FakeExtractor();
	const transcriber = new FakeTranscriber();
	const encoder = options.encoder ?? new FakeEncoder();
	const copier = new FakeCopier();
	const settings = new MemorySettings();
	const dialogs = new RecordingDialogs();
	const workspace = new FakeWorkspace();

	const bridge = new Bridge({
		manager,
		settings,
		saver: new SaveTextUseCase(new Utf8TextWriter()),
		transcribe: new TranscribeUseCase(extractor, transcriber, () => workspace),
		exportAudio: new ExtractAudioUseCase(extractor, encoder, copier, () => workspace),
		encoder,
		copier,
		opener: { openFolder: async () => {} },
		hub,
		modelsInstalled: ["tiny"],
		dialogs,
		push: (key, value) => sink(key, value),
		...overrides,
	});

	// The manager reports to the hub exactly as the composition root wires it.
	manager.addListener({ onEvent: (event) => hub.publish(event) });

	return { bridge, manager, hub, frames, pushes, settings, dialogs, encoder, transcriber };
}

describe("bootstrap", () => {
	test("offers every model, and says which are not downloaded here", () => {
		const { bridge } = harness();
		const payload = bridge.bootstrap();
		expect(payload.models).toHaveLength(5);
		const tiny = payload.models.find((model) => model.name === "tiny");
		const medium = payload.models.find((model) => model.name === "medium");
		expect(tiny?.hint).not.toContain("not downloaded");
		expect(medium?.hint).toContain("not downloaded");
	});

	test("starts on a model that is actually here, not the preferred one", () => {
		const { bridge } = harness();
		// medium is the default and is not installed; tiny is.
		expect(bridge.bootstrap().defaultModel).toBe("tiny");
	});

	test("a saved model wins when it is installed", () => {
		const { bridge, settings } = harness();
		settings.values = { model_size: "tiny", language: "ar" };
		const payload = bridge.bootstrap();
		expect(payload.defaultModel).toBe("tiny");
		expect(payload.settings["language"]).toBe("ar");
	});

	test("MP3 is offered only when ffmpeg can encode it", () => {
		const unavailable: Mp3Encoder = {
			available: false,
			encode: async () => {
				throw new Error("unreachable");
			},
		};
		const { bridge } = harness({}, { encoder: unavailable });
		const formats = bridge.bootstrap().formats;
		expect(formats.find((format) => format.name === "wav")?.available).toBe(true);
		expect(formats.find((format) => format.name === "mp3")?.available).toBe(false);
	});

	test("the four quality steps carry their labels", () => {
		const { bridge } = harness();
		expect(bridge.bootstrap().qualities.map((quality) => quality.name)).toEqual([
			"best",
			"standard",
			"compact",
			"tiny",
		]);
		expect(bridge.bootstrap().qualities[0]?.label).toBe("Best — ~190 kbps VBR");
	});
});

describe("choosing a file", () => {
	test("a dismissed dialog is a cancellation, not an error", async () => {
		const { bridge } = harness();
		expect(await bridge.chooseFile()).toEqual({ cancelled: true });
	});

	test("a chosen file comes back with its name and size", async () => {
		const { bridge, dialogs } = harness();
		dialogs.filePath = mediaFile(dir);
		const info = await bridge.chooseFile();
		expect("path" in info && info.path.endsWith("clip.mp4")).toBe(true);
		expect("sizeMb" in info && typeof info.sizeMb).toBe("number");
	});

	test("a path is refused when the file is missing or the kind is wrong", () => {
		const { bridge } = harness();
		expect(() => bridge.usePath({ path: join(dir, "gone.mp4") })).toThrow("File not found");
		const text = join(dir, "notes.txt");
		require("node:fs").writeFileSync(text, "x");
		expect(() => bridge.usePath({ path: text })).toThrow("Unsupported format");
	});
});

describe("starting a job", () => {
	test("transcribe returns a job id and streams its events to a subscriber", async () => {
		const { bridge, frames, hub } = harness();
		const started = await bridge.start({
			path: mediaFile(dir),
			mode: "transcribe",
			model_size: "tiny",
			language: "auto",
		});
		expect("jobId" in started && started.mode).toBe("transcribe");

		const subscription = bridge.watchJob({ jobId: "job-1" });
		hub.ready(subscription.id);
		await Bun.sleep(20);

		const messages = frames.filter((frame) => frame.frame.event === "message");
		expect(messages.length).toBeGreaterThan(0);
		expect(messages.at(-1)?.frame.data.kind).toBe("finished");
		expect(frames.at(-1)?.frame.event).toBe("close");
		// Monotonic, gapless sequence numbers.
		expect(frames.map((frame) => frame.seq)).toEqual(
			frames.map((_, index) => index + 1),
		);
	});

	test("frames are held until the page says it is listening", async () => {
		const { bridge, frames, hub } = harness();
		await bridge.start({ path: mediaFile(dir), mode: "transcribe", model_size: "tiny" });
		await Bun.sleep(20);
		expect(frames).toHaveLength(0);
		const subscription = bridge.watchJob({ jobId: "job-1" });
		hub.ready(subscription.id);
		expect(frames.length).toBeGreaterThan(0);
	});

	test("a segment frame carries the timestamp the page renders", async () => {
		const { bridge, frames, hub } = harness();
		await bridge.start({ path: mediaFile(dir), mode: "transcribe", model_size: "tiny" });
		const subscription = bridge.watchJob({ jobId: "job-1" });
		hub.ready(subscription.id);
		await Bun.sleep(20);
		const segment = frames
			.filter((frame) => frame.frame.event === "message")
			.map((frame) => frame.frame.data)
			.find((data) => data.kind === "segment");
		expect(segment?.segment.timestamp).toBe("00:00 - 00:03");
	});

	test("one job at a time is enforced with a sentence the page can show", async () => {
		const { bridge } = harness();
		await bridge.start({ path: mediaFile(dir), mode: "transcribe", model_size: "tiny" });
		await expect(
			bridge.start({ path: mediaFile(dir), mode: "transcribe", model_size: "tiny" }),
		).rejects.toThrow("A job is already running");
	});

	test("audio mode asks for a folder and writes the suggested name into it", async () => {
		const { bridge, dialogs } = harness();
		dialogs.folderPath = join(dir, "exports");
		const started = await bridge.start({
			path: mediaFile(dir),
			mode: "audio",
			format: "wav",
			quality: "standard",
		});
		expect("outputPath" in started && started.outputPath).toBe(
			join(dir, "exports", "clip.wav"),
		);
		expect(dialogs.asked[0]).toBe(dir);
	});

	test("a dismissed folder chooser cancels an audio job", async () => {
		const { bridge } = harness();
		const started = await bridge.start({
			path: mediaFile(dir),
			mode: "audio",
			format: "wav",
		});
		expect(started).toEqual({ cancelled: true });
	});

	test("MP3 without ffmpeg is refused before anything starts", async () => {
		const unavailable: Mp3Encoder = {
			available: false,
			encode: async () => {
				throw new Error("unreachable");
			},
		};
		const { bridge } = harness({}, { encoder: unavailable });
		await expect(
			bridge.start({ path: mediaFile(dir), mode: "audio", format: "mp3", target: join(dir, "x.mp3") }),
		).rejects.toThrow("MP3 conversion requires ffmpeg");
	});

	test("cancel reaches the running job's token", async () => {
		const { bridge } = harness();
		await bridge.start({ path: mediaFile(dir), mode: "transcribe", model_size: "tiny" });
		expect(bridge.cancel()).toEqual({ cancelling: true });
		await Bun.sleep(20);
		expect(bridge.snapshot().running).toBe(false);
	});
});

describe("saving", () => {
	test("text saved to a chosen path is UTF-8 with a BOM and CRLF", async () => {
		const { bridge } = harness();
		await bridge.start({ path: mediaFile(dir), mode: "transcribe", model_size: "tiny" });
		await Bun.sleep(20);
		const target = join(dir, "out.txt");
		const result = await bridge.saveText({ path: target, timestamps: false });
		expect(result).toEqual({ path: target });
		const bytes = readFileSync(target);
		expect([...bytes.subarray(0, 3)]).toEqual([0xef, 0xbb, 0xbf]);
		expect(bytes.toString("utf8").slice(1)).toBe("first words\r\nsecond words");
	});

	test("with timestamps, each line carries its range", async () => {
		const { bridge } = harness();
		await bridge.start({ path: mediaFile(dir), mode: "transcribe", model_size: "tiny" });
		await Bun.sleep(20);
		const target = join(dir, "ts.txt");
		await bridge.saveText({ path: target, timestamps: true });
		expect(readFileSync(target, "utf8").slice(1)).toContain("[00:00 - 00:03] first words");
	});

	test("without a path it asks for a folder and uses the source's name", async () => {
		const { bridge, dialogs } = harness();
		await bridge.start({ path: mediaFile(dir), mode: "transcribe", model_size: "tiny" });
		await Bun.sleep(20);
		dialogs.folderPath = dir;
		const result = await bridge.saveText({ timestamps: false, source: "/media/lecture.mp4" });
		expect(result).toEqual({ path: join(dir, "lecture.txt") });
		expect(existsSync(join(dir, "lecture.txt"))).toBe(true);
	});

	test("an empty transcript is refused rather than written as an empty file", async () => {
		const { bridge, transcriber } = harness();
		transcriber.lines = [];
		await bridge.start({ path: mediaFile(dir), mode: "transcribe", model_size: "tiny" });
		await Bun.sleep(20);
		await expect(bridge.saveText({ path: join(dir, "empty.txt") })).rejects.toThrow(
			"Nothing to save",
		);
	});

	test("saving an audio copy needs a file that exists", async () => {
		const { bridge } = harness();
		await expect(bridge.saveAudioCopy({})).rejects.toThrow(
			"No audio file has been saved yet",
		);
	});
});

describe("settings", () => {
	test("values are merged and returned as stored", () => {
		const { bridge, settings } = harness();
		const result = bridge.saveSettings({ model_size: "small", quality: "compact" });
		expect(result.saved).toBe(true);
		expect(settings.values).toEqual({ model_size: "small", quality: "compact" });
		expect(result.settings["model_size"]).toBe("small");
	});

	test("an unknown quality is refused", () => {
		const { bridge } = harness();
		expect(() => bridge.saveSettings({ quality: "lossless" })).toThrow(
			"Unknown audio quality",
		);
	});
});

describe("pushed files", () => {
	test("a good path is pushed to the page as a chosen file", () => {
		const { bridge, pushes } = harness();
		bridge.pushFile(mediaFile(dir));
		expect(pushes).toHaveLength(1);
		expect(pushes[0]?.key).toBe("vtt_file");
		expect((pushes[0]?.value as { name: string }).name).toBe("clip.mp4");
	});

	test("a bad path is pushed as an error instead of thrown at a closed window", () => {
		const { bridge, pushes } = harness();
		bridge.pushFile(join(dir, "nope.mp4"));
		expect(pushes[0]?.key).toBe("vtt_error");
		expect(pushes[0]?.value).toBe("File not found");
	});
});

describe("open folder", () => {
	test("a missing path is refused", async () => {
		const { bridge } = harness();
		await expect(bridge.openFolder({ path: join(dir, "missing", "x.txt") })).rejects.toThrow(
			"Path does not exist",
		);
	});
});
