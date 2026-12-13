import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { chmodSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import {
	AudioExtractionError,
	ModelNotInstalledError,
	NoAudioTrackError,
	NoFfmpegError,
} from "../src/domain/errors";
import { FfmpegAudioExtractor, progressSeconds } from "../src/infrastructure/ffmpeg";
import { NodeFileCopier, sizeInMb } from "../src/infrastructure/files";
import { FfmpegMp3Encoder, wavDuration } from "../src/infrastructure/mp3";
import { SystemOpener, folderOpenerCommand } from "../src/infrastructure/opener";
import { LineSplitter, captureProcess, runProcess } from "../src/infrastructure/process";
import { JsonSettingsStore, defaultConfigDir } from "../src/infrastructure/settings";
import { Utf8TextWriter } from "../src/infrastructure/textFile";
import { which, windowsExtensions } from "../src/infrastructure/which";
import {
	WhisperCpp,
	defaultModelDirs,
	parseProgressLine,
	parseSegmentLine,
	parseStamp,
	requireEngine,
} from "../src/infrastructure/whisper";
import { TempDirWorkspace } from "../src/infrastructure/workspace";
import { scratchDir } from "./support/fakes";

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

const ffmpeg = which("ffmpeg");

describe("which", () => {
	test("finds a tool that is on PATH and refuses one that is not", () => {
		expect(ffmpeg).not.toBeNull();
		expect(which("definitely-not-a-real-tool-xyz")).toBeNull();
	});

	test("Windows tries the PATHEXT suffixes, and is told which they are", () => {
		expect(windowsExtensions({ PATHEXT: ".EXE;.CMD" })).toEqual([".EXE", ".CMD"]);
		const tool = join(dir, "whisper-cli.EXE");
		writeFileSync(tool, "");
		chmodSync(tool, 0o755);
		const found = which(
			"whisper-cli",
			{ PATH: dir, PATHEXT: ".EXE" },
			"win32",
		);
		expect(found).toBe(tool);
	});

	test("a POSIX box does not append suffixes", () => {
		const tool = join(dir, "plain-tool");
		writeFileSync(tool, "");
		chmodSync(tool, 0o755);
		expect(which("plain-tool", { PATH: dir }, "linux")).toBe(tool);
		expect(which("plain-tool", { PATH: dir, PATHEXT: ".EXE" }, "linux")).toBe(tool);
	});
});

describe("process lines", () => {
	test("a line split across chunks is delivered once, whole", () => {
		const splitter = new LineSplitter();
		expect(splitter.push("out_time_us=10")).toEqual([]);
		expect(splitter.push("0000\nout_time_us=2000000\n")).toEqual([
			"out_time_us=100000",
			"out_time_us=2000000",
		]);
		expect(splitter.flush()).toEqual([]);
	});

	test("a trailing line without a newline is still delivered", () => {
		const splitter = new LineSplitter();
		splitter.push("last line");
		expect(splitter.flush()).toEqual(["last line"]);
	});

	test("an aborted run stops the child and says so", async () => {
		const controller = new AbortController();
		// A child that is guaranteed to still be alive when the abort lands:
		// ffmpeg would finish a short tone in a few milliseconds on this box.
		const running = runProcess(
			process.execPath,
			["-e", "setTimeout(() => {}, 5000)"],
			{ signal: controller.signal },
		);
		setTimeout(() => controller.abort(), 200);
		const result = await running;
		expect(result.aborted).toBe(true);
		expect(result.code).not.toBe(0);
	});
});

describe("ffmpeg audio extraction", () => {
	test("a real tone becomes mono 16 kHz WAV, and progress is reported", async () => {
		if (!ffmpeg) return;
		const source = join(dir, "tone.wav");
		await captureProcess(ffmpeg, [
			"-hide_banner", "-f", "lavfi", "-i", "sine=frequency=440:duration=1.2",
			"-ac", "2", "-ar", "44100", "-y", source,
		]);
		const extractor = new FfmpegAudioExtractor();
		const target = join(dir, "out.wav");
		const seen: number[] = [];

		await extractor.extract(source, target, (fraction) => seen.push(fraction));

		expect(existsSync(target)).toBe(true);
		expect(wavDuration(target)).toBeCloseTo(1.2, 1);
		expect(seen.at(-1)).toBe(1);
	});

	test("the probe reads duration and whether there is an audio track", async () => {
		if (!ffmpeg) return;
		const source = join(dir, "tone.wav");
		await captureProcess(ffmpeg, [
			"-hide_banner", "-f", "lavfi", "-i", "sine=frequency=440:duration=2", "-y", source,
		]);
		const info = await new FfmpegAudioExtractor().probe(source);
		expect(info.hasAudio).toBe(true);
		expect(info.duration).toBeCloseTo(2, 0);
	});

	test("a file with no audio track is refused by name", async () => {
		if (!ffmpeg) return;
		const source = join(dir, "silent.mp4");
		await captureProcess(ffmpeg, [
			"-hide_banner", "-f", "lavfi", "-i", "color=c=black:s=64x64:d=1",
			"-an", "-y", source,
		]);
		await expect(
			new FfmpegAudioExtractor().extract(source, join(dir, "out.wav")),
		).rejects.toBeInstanceOf(NoAudioTrackError);
	});

	test("without ffmpeg it says ffmpeg is missing instead of failing obscurely", async () => {
		const extractor = new FfmpegAudioExtractor({ ffmpeg: null, ffprobe: null });
		expect(extractor.available).toBe(false);
		await expect(
			extractor.extract(join(dir, "anything.mp4"), join(dir, "out.wav")),
		).rejects.toBeInstanceOf(NoFfmpegError);
	});

	test("the progress line is read in seconds from either key", () => {
		expect(progressSeconds("out_time_us=1500000")).toBe(1.5);
		expect(progressSeconds("out_time_ms=2000000")).toBe(2);
		expect(progressSeconds("frame=12")).toBeNull();
	});
});

describe("mp3 encoding", () => {
	test("a WAV becomes a smaller MP3 at the chosen quality", async () => {
		if (!ffmpeg) return;
		const wav = join(dir, "tone.wav");
		await captureProcess(ffmpeg, [
			"-hide_banner", "-f", "lavfi", "-i", "sine=frequency=440:duration=1.5",
			"-ac", "1", "-ar", "16000", "-y", wav,
		]);
		const target = join(dir, "tone.mp3");
		const encoder = new FfmpegMp3Encoder();

		await encoder.encode(wav, target, "compact");

		expect(existsSync(target)).toBe(true);
		expect(readFileSync(target).byteLength).toBeGreaterThan(1000);
	});

	test("without ffmpeg it refuses and names the alternative", async () => {
		const encoder = new FfmpegMp3Encoder(null);
		expect(encoder.available).toBe(false);
		await expect(
			encoder.encode(join(dir, "x.wav"), join(dir, "x.mp3"), "best"),
		).rejects.toBeInstanceOf(NoFfmpegError);
	});

	test("a WAV's own header gives its length", async () => {
		if (!ffmpeg) return;
		const wav = join(dir, "two.wav");
		await captureProcess(ffmpeg, [
			"-hide_banner", "-f", "lavfi", "-i", "sine=frequency=440:duration=2",
			"-ac", "1", "-ar", "16000", "-y", wav,
		]);
		expect(wavDuration(wav)).toBeCloseTo(2, 1);
		expect(wavDuration(join(dir, "not-a-wav.txt"))).toBe(0);
	});
});

describe("whisper.cpp", () => {
	test("a segment line is read with its range and its words", () => {
		const parsed = parseSegmentLine("[00:00:03.500 --> 00:00:11.000]   مرحبا بالعالم");
		expect(parsed).toEqual({ start: 3.5, end: 11, text: "مرحبا بالعالم" });
	});

	test("a stamp accepts a comma fraction and hours", () => {
		expect(parseStamp("01:02:03,500")).toBe(3723.5);
		expect(parseStamp("00:00:11.000")).toBe(11);
		expect(parseStamp("nonsense")).toBeNull();
	});

	test("anything that is not a segment line is ignored", () => {
		expect(parseSegmentLine("whisper_init_from_file_with_params_no_state: loading model")).toBeNull();
		expect(parseSegmentLine("[00:00:00.000] no arrow")).toBeNull();
	});

	test("the progress line becomes a fraction, once per value", () => {
		expect(parseProgressLine("whisper_print_progress_callback: progress = 25%")).toBe(0.25);
		expect(parseProgressLine("whisper_print_progress_callback: progress = 100%")).toBe(1);
		expect(parseProgressLine("no progress here")).toBeNull();
	});

	test("model directories: the env override wins, then per-platform defaults", () => {
		const linux = defaultModelDirs({ V2T_MODELS: "/models", TMPDIR: "/tmp" }, "linux", "/home/sabry");
		expect(linux[0]).toBe("/models");
		expect(linux).toContain("/home/sabry/.cache/whisper.cpp");
		expect(linux).toContain("/home/sabry/.local/share/whisper.cpp");

		const windows = defaultModelDirs(
			{ LOCALAPPDATA: "C:\\Users\\sabry\\AppData\\Local", TMP: "C:\\Temp" },
			"win32",
			"C:\\Users\\sabry",
		);
		expect(windows[0]).toBe(join("C:\\Users\\sabry\\AppData\\Local", "whisper.cpp", "models"));
		expect(windows).toContain(join("C:\\Users\\sabry", ".cache", "whisper.cpp"));
	});

	test("a model that is not downloaded is named, with the folder it was looked in", async () => {
		const engine = new WhisperCpp({
			binary: "/usr/bin/whisper-cli",
			modelsDir: dir,
			searched: [dir],
		});
		expect(engine.modelsInstalled(["tiny", "small"])).toEqual([]);
		await expect(
			engine.transcribe(join(dir, "audio.wav"), {
				model: "medium",
				language: null,
				onSegment: () => {},
			}),
		).rejects.toBeInstanceOf(ModelNotInstalledError);
	});

	test("an installed model is found, and discovery without a binary is null", () => {
		writeFileSync(join(dir, "ggml-tiny.bin"), "");
		const engine = new WhisperCpp({ binary: "/usr/bin/whisper-cli", modelsDir: dir, searched: [dir] });
		expect(engine.modelPath("tiny")).toBe(join(dir, "ggml-tiny.bin"));
		expect(engine.modelsInstalled(["tiny", "base"])).toEqual(["tiny"]);
		expect(WhisperCpp.discover({ binary: null })).toBeNull();
		expect(() => requireEngine(null)).toThrow("whisper.cpp is not installed");
	});
});

describe("text file", () => {
	test("the saved text carries a BOM and CRLF endings", async () => {
		const target = join(dir, "transcript.txt");
		await new Utf8TextWriter().write(target, "سطر أول\nsecond line\n");
		const bytes = readFileSync(target);
		expect([...bytes.subarray(0, 3)]).toEqual([0xef, 0xbb, 0xbf]);
		const text = bytes.toString("utf8").slice(1);
		expect(text).toBe("سطر أول\r\nsecond line\r\n");
	});

	test("a nested target folder is created", async () => {
		const target = join(dir, "a", "b", "out.txt");
		await new Utf8TextWriter().write(target, "x");
		expect(existsSync(target)).toBe(true);
	});
});

describe("scratch workspace", () => {
	test("the audio path lives inside the scratch folder, and cleanup removes it", () => {
		const workspace = new TempDirWorkspace(dir);
		const audio = workspace.audioPath("clip");
		expect(audio.startsWith(workspace.directory)).toBe(true);
		expect(audio.endsWith("clip.wav")).toBe(true);
		workspace.cleanup();
		expect(existsSync(workspace.directory)).toBe(false);
	});
});

describe("files", () => {
	test("a copy lands where it was asked to, and size is reported in MB", async () => {
		const source = join(dir, "src.wav");
		writeFileSync(source, "0123456789");
		const target = join(dir, "nested", "copy.wav");
		await new NodeFileCopier().copy(source, target);
		expect(readFileSync(target, "utf8")).toBe("0123456789");
		expect(sizeInMb(source)).toBe(0);
	});
});

describe("settings", () => {
	test("saved values are merged over what was already there", () => {
		const store = new JsonSettingsStore(join(dir, "settings.json"));
		store.save({ model_size: "small", language: "ar" });
		store.save({ quality: "compact" });
		expect(store.load()).toEqual({
			model_size: "small",
			language: "ar",
			quality: "compact",
		});
	});

	test("a missing or broken file is an empty settings object, not a crash", () => {
		const store = new JsonSettingsStore(join(dir, "settings.json"));
		expect(store.load()).toEqual({});
		writeFileSync(store.path, "{not json");
		expect(store.load()).toEqual({});
	});

	test("the config directory follows the platform", () => {
		expect(
			defaultConfigDir({ APPDATA: "C:\\Users\\sabry\\AppData\\Roaming" }, "win32", "C:\\Users\\sabry"),
		).toContain("Roaming");
		expect(defaultConfigDir({ XDG_CONFIG_HOME: "/xdg" }, "linux", "/home/sabry")).toBe(
			"/xdg/video-to-text",
		);
		expect(defaultConfigDir({}, "darwin", "/Users/sabry")).toBe(
			"/Users/sabry/Library/Application Support/video-to-text",
		);
	});
});

describe("opener", () => {
	test("each platform gets its own file-manager command", () => {
		expect(folderOpenerCommand("win32")).toBe("explorer");
		expect(folderOpenerCommand("darwin")).toBe("open");
		expect(folderOpenerCommand("linux")).toBe("xdg-open");
	});

	test("a path that is not there is refused before anything is spawned", async () => {
		await expect(
			new SystemOpener("linux").openFolder(join(dir, "missing", "file.txt")),
		).rejects.toBeInstanceOf(Error);
	});
});

describe("extraction errors stay named", () => {
	test("a file that is not media at all is refused, not half-processed", async () => {
		const extractor = new FfmpegAudioExtractor({ ffmpeg, ffprobe: which("ffprobe") });
		const source = join(dir, "broken.mp4");
		writeFileSync(source, "not a video");
		await expect(
			extractor.extract(source, join(dir, "out.wav")),
		).rejects.toBeInstanceOf(AudioExtractionError);
	});
});
