import { describe, expect, test } from "bun:test";

import {
	DEFAULT_MODEL,
	MODELS,
	SUPPORTED_EXTENSIONS,
	emptyTranscript,
	extensionOf,
	formatClock,
	formatExtension,
	formatLabel,
	isSupportedExtension,
	makeSegment,
	qualityBitrateKbps,
	qualityLabel,
	segmentTimestamp,
	transcriptAsText,
	transcriptIsEmpty,
	transcriptText,
} from "../src/domain/models";

describe("file kinds", () => {
	test("reads the extension the way a path spells it", () => {
		expect(extensionOf("C:\\clips\\Lecture.MP4")).toBe(".mp4");
		expect(extensionOf("/home/sabry/audio.wav")).toBe(".wav");
		expect(extensionOf("no-extension")).toBe("");
		expect(extensionOf(".hidden")).toBe("");
	});

	test("accepts video and audio, refuses anything else", () => {
		expect(isSupportedExtension(".mp4")).toBe(true);
		expect(isSupportedExtension(".WAV")).toBe(true);
		expect(isSupportedExtension(".txt")).toBe(false);
		expect(SUPPORTED_EXTENSIONS).toContain(".opus");
	});
});

describe("clock", () => {
	test("mm:ss under an hour, hh:mm:ss past it", () => {
		expect(formatClock(0)).toBe("00:00");
		expect(formatClock(11.9)).toBe("00:11");
		expect(formatClock(61)).toBe("01:01");
		expect(formatClock(3661)).toBe("01:01:01");
	});

	test("a segment carries its own range", () => {
		const segment = makeSegment(0, 3, 11.5, "hello");
		expect(segmentTimestamp(segment)).toBe("00:03 - 00:11");
	});

	test("a segment that ends before it starts is refused", () => {
		expect(() => makeSegment(0, 5, 4, "backwards")).toThrow(
			"Segment end is before its start",
		);
	});
});

describe("transcript", () => {
	const transcript = {
		segments: [
			makeSegment(0, 0, 3, "  first line  "),
			makeSegment(1, 3, 6, "   "),
			makeSegment(2, 6, 9, "second line"),
		],
		language: "ar",
		duration: 9,
	};

	test("plain text drops blank segments and trims", () => {
		expect(transcriptText(transcript)).toBe("first line\nsecond line");
	});

	test("with timestamps each kept line is prefixed", () => {
		expect(transcriptAsText(transcript, true)).toBe(
			"[00:00 - 00:03] first line\n[00:06 - 00:09] second line",
		);
	});

	test("an all-blank transcript is empty", () => {
		expect(transcriptIsEmpty(emptyTranscript())).toBe(true);
		expect(
			transcriptIsEmpty({ segments: [makeSegment(0, 0, 1, " ")], language: null, duration: 0 }),
		).toBe(true);
		expect(transcriptIsEmpty(transcript)).toBe(false);
	});
});

describe("audio output", () => {
	test("the four quality steps keep their bitrates", () => {
		expect(qualityBitrateKbps("best")).toBeNull();
		expect(qualityBitrateKbps("standard")).toBe(128);
		expect(qualityBitrateKbps("compact")).toBe(64);
		expect(qualityBitrateKbps("tiny")).toBe(32);
	});

	test("labels say what the file will be", () => {
		expect(qualityLabel("best")).toBe("~190 kbps VBR");
		expect(qualityLabel("compact")).toBe("64 kbps");
		expect(formatLabel("wav")).toBe("WAV (16 kHz mono)");
		expect(formatExtension("mp3")).toBe(".mp3");
	});
});

describe("models", () => {
	test("the catalog is the five sizes, medium by default", () => {
		expect(MODELS.map((model) => model.id)).toEqual([
			"tiny",
			"base",
			"small",
			"medium",
			"large-v3",
		]);
		expect(DEFAULT_MODEL).toBe("medium");
	});
});
