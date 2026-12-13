import { describe, expect, test } from "bun:test";

import {
	parentOf,
	scratchStem,
	stemOf,
	suggestedTextFilename,
} from "../src/application/naming";

describe("output names", () => {
	test("the transcript takes the source's name", () => {
		expect(suggestedTextFilename("/media/lecture 01.mp4")).toBe("lecture 01.txt");
		expect(suggestedTextFilename("C:\\clips\\interview.mkv")).toBe("interview.txt");
	});

	test("characters Windows refuses are replaced, not dropped silently", () => {
		expect(suggestedTextFilename('a:c*d?e"f<g>h|i.mp4')).toBe("a_c_d_e_f_g_h_i.txt");
	});

	test("a name that is only separators still yields a file", () => {
		expect(suggestedTextFilename("/media/...mp4")).toBe("transcript.txt");
	});

	test("the scratch audio name is short and plain", () => {
		expect(scratchStem("/media/محاضرة عن الصيدلة.mp4")).toBe("audio");
		expect(scratchStem("/media/lecture-01.mp4")).toBe("lecture-01");
		expect(scratchStem(`/media/${"x".repeat(80)}.mp4`)).toHaveLength(40);
	});

	test("stem and parent split either separator", () => {
		expect(stemOf("/a/b/c.wav")).toBe("c");
		expect(parentOf("/a/b/c.wav")).toBe("/a/b");
		expect(parentOf("C:\\a\\c.wav")).toBe("C:\\a");
	});
});
