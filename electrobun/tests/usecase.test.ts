import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { writeFileSync } from "node:fs";
import { join } from "node:path";

import { CancellationToken } from "../src/application/cancellation";
import { ExtractAudioUseCase } from "../src/application/extractAudio";
import { TranscribeUseCase } from "../src/application/useCase";
import {
	AudioExtractionError,
	JobCancelled,
	MediaNotFoundError,
	TranscriptionError,
	UnsupportedMediaError,
} from "../src/domain/errors";
import {
	EventLog,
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

describe("transcribe use case", () => {
	test("reports the stages in order, then the transcript", async () => {
		const extractor = new FakeExtractor();
		const transcriber = new FakeTranscriber();
		const workspace = new FakeWorkspace();
		const useCase = new TranscribeUseCase(extractor, transcriber, () => workspace);
		const log = new EventLog();

		const transcript = await useCase.run(
			{ source: mediaFile(dir), model: "tiny", language: null },
			new CancellationToken(),
			log,
			"job-1",
		);

		expect(log.stages()[0]).toBe("extracting");
		expect(log.stages()).toContain("loading_model");
		expect(log.stages()).toContain("transcribing");
		expect(log.kinds().at(-1)).toBe("finished");
		expect(transcript.segments).toHaveLength(2);
		expect(workspace.cleaned).toBe(true);
	});

	test("a segment reaches the listener as soon as the engine has it", async () => {
		const useCase = new TranscribeUseCase(
			new FakeExtractor(),
			new FakeTranscriber(),
			() => new FakeWorkspace(),
		);
		const log = new EventLog();

		await useCase.run(
			{ source: mediaFile(dir), model: "tiny", language: "ar" },
			new CancellationToken(),
			log,
		);

		expect(log.segmentTexts()).toEqual(["first words", "second words"]);
		const finished = log.of("finished")[0];
		expect(finished.percent).toBe(100);
		expect(finished.transcript?.language).toBe("ar");
	});

	test("the engine is told the language it was given, and null means detect", async () => {
		const transcriber = new FakeTranscriber();
		const useCase = new TranscribeUseCase(
			new FakeExtractor(),
			transcriber,
			() => new FakeWorkspace(),
		);

		await useCase.run(
			{ source: mediaFile(dir), model: "small", language: "ar" },
			new CancellationToken(),
			new EventLog(),
		);
		await useCase.run(
			{ source: mediaFile(dir), model: "small", language: null },
			new CancellationToken(),
			new EventLog(),
		);

		expect(transcriber.calls[0]?.options.language).toBe("ar");
		expect(transcriber.calls[1]?.options.language).toBeNull();
		expect(transcriber.calls[0]?.options.model).toBe("small");
	});

	test("an unsupported file is refused before anything is extracted", async () => {
		const extractor = new FakeExtractor();
		const useCase = new TranscribeUseCase(
			extractor,
			new FakeTranscriber(),
			() => new FakeWorkspace(),
		);
		const log = new EventLog();
		const source = join(dir, "notes.txt");
		writeFileSync(source, "text");

		await expect(
			useCase.run({ source, model: "tiny", language: null }, new CancellationToken(), log),
		).rejects.toBeInstanceOf(UnsupportedMediaError);
		expect(extractor.calls).toHaveLength(0);
	});

	test("a missing file is reported as not found", async () => {
		const useCase = new TranscribeUseCase(
			new FakeExtractor(),
			new FakeTranscriber(),
			() => new FakeWorkspace(),
		);

		await expect(
			useCase.run(
				{ source: join(dir, "gone.mp4"), model: "tiny", language: null },
				new CancellationToken(),
				new EventLog(),
			),
		).rejects.toBeInstanceOf(MediaNotFoundError);
	});

	test("a cancelled job ends as cancelled, not as a failure", async () => {
		const extractor = new FakeExtractor();
		const useCase = new TranscribeUseCase(
			extractor,
			new FakeTranscriber(),
			() => new FakeWorkspace(),
		);
		const token = new CancellationToken();
		const log = new EventLog();
		// Cancel while extraction is reporting progress.
		extractor.progress.length = 0;
		const original = extractor.extract.bind(extractor);
		extractor.extract = async (source, target, onProgress) => {
			onProgress?.(0.5);
			token.cancel();
			onProgress?.(1);
			return original(source, target, onProgress);
		};

		await expect(
			useCase.run({ source: mediaFile(dir), model: "tiny", language: null }, token, log),
		).rejects.toBeInstanceOf(JobCancelled);
		expect(log.kinds()).toContain("cancelled");
		expect(log.kinds()).not.toContain("finished");
	});

	test("an extraction failure reaches the page as a failure with its message", async () => {
		const extractor = new FakeExtractor();
		extractor.failWith = new AudioExtractionError("Audio extraction failed: no audio");
		const useCase = new TranscribeUseCase(
			extractor,
			new FakeTranscriber(),
			() => new FakeWorkspace(),
		);
		const log = new EventLog();

		await expect(
			useCase.run(
				{ source: mediaFile(dir), model: "tiny", language: null },
				new CancellationToken(),
				log,
			),
		).rejects.toBeInstanceOf(AudioExtractionError);
		expect(log.of("failed")[0]?.error).toBe("Audio extraction failed: no audio");
	});

	test("an unexpected error is wrapped, and the page still hears it", async () => {
		const transcriber = new FakeTranscriber();
		transcriber.failWith = new Error("engine exploded");
		const useCase = new TranscribeUseCase(
			new FakeExtractor(),
			transcriber,
			() => new FakeWorkspace(),
		);
		const log = new EventLog();

		await expect(
			useCase.run(
				{ source: mediaFile(dir), model: "tiny", language: null },
				new CancellationToken(),
				log,
			),
		).rejects.toBeInstanceOf(TranscriptionError);
		expect(log.of("failed")[0]?.error).toContain("engine exploded");
	});
});

describe("audio-only use case", () => {
	test("wav output is the extracted file copied to the target", async () => {
		const extractor = new FakeExtractor();
		const encoder = new FakeEncoder();
		const copier = new FakeCopier();
		const workspace = new FakeWorkspace();
		const useCase = new ExtractAudioUseCase(extractor, encoder, copier, () => workspace);
		const log = new EventLog();
		const target = join(dir, "clip.wav");

		const saved = await useCase.run(
			{ source: mediaFile(dir), target, format: "wav", quality: "standard" },
			new CancellationToken(),
			log,
		);

		expect(saved).toBe(target);
		expect(copier.calls).toHaveLength(1);
		expect(encoder.calls).toHaveLength(0);
		expect(log.of("finished")[0]?.outputPath).toBe(target);
		expect(workspace.cleaned).toBe(true);
	});

	test("mp3 output is encoded at the chosen quality", async () => {
		const encoder = new FakeEncoder();
		const copier = new FakeCopier();
		const useCase = new ExtractAudioUseCase(
			new FakeExtractor(),
			encoder,
			copier,
			() => new FakeWorkspace(),
		);
		const target = join(dir, "clip.mp3");

		await useCase.run(
			{ source: mediaFile(dir), target, format: "mp3", quality: "compact" },
			new CancellationToken(),
			new EventLog(),
		);

		expect(encoder.calls[0]?.quality).toBe("compact");
		expect(copier.calls).toHaveLength(0);
	});

	test("audio-only needs no engine at all", async () => {
		const transcriber = new FakeTranscriber();
		const useCase = new ExtractAudioUseCase(
			new FakeExtractor(),
			new FakeEncoder(),
			new FakeCopier(),
			() => new FakeWorkspace(),
		);

		await useCase.run(
			{ source: mediaFile(dir), target: join(dir, "out.wav"), format: "wav", quality: "best" },
			new CancellationToken(),
			new EventLog(),
		);

		expect(transcriber.calls).toHaveLength(0);
	});
});
