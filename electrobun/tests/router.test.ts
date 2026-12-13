/**
 * The app's procedures, called the way the page calls them: through the shared
 * contract, over the oRPC package, on a pair of ports that stands in for the
 * window boundary.
 *
 * This is the test that keeps the claim honest. The page does not have its own
 * link any more; if these pass, the app's own procedures really are served by
 * oRPC rather than by a hand-written bridge beside it.
 */

import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import type { RouterContractClient } from "@orpc/contract";
import {
	DEFAULT_CHANNEL_NAMES,
	createElectrobunClient,
	loopbackPorts,
	serveOverElectrobun,
	type ElectrobunRpcLike,
} from "orpc-electrobun";

import { ExtractAudioUseCase } from "../src/application/extractAudio";
import { JobManager } from "../src/application/jobManager";
import { SaveTextUseCase } from "../src/application/saveText";
import { TranscribeUseCase } from "../src/application/useCase";
import { Bridge, type Dialogs } from "../src/bun/bridge";
import { createRouter } from "../src/bun/router";
import { JobStreams } from "../src/bun/streams";
import { Utf8TextWriter } from "../src/infrastructure/textFile";
import { contract } from "../src/shared/contract";
import type { Settings } from "../src/domain/ports";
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

class FixedDialogs implements Dialogs {
	filePath: string | null = null;
	folderPath: string | null = null;
	async chooseFile(): Promise<string | null> {
		return this.filePath;
	}
	async chooseFolder(): Promise<string | null> {
		return this.folderPath;
	}
}

function rpcOver(port: {
	postMessage(data: unknown): void;
	addEventListener(type: "message", listener: (event: { data: unknown }) => void): void;
}, incoming: string, outgoing: string): ElectrobunRpcLike {
	const listeners: Array<(payload: unknown) => void> = [];
	port.addEventListener("message", (event) => {
		for (const listener of listeners) listener(event.data);
	});
	return {
		send: { [outgoing]: (payload: unknown) => port.postMessage(payload) },
		addMessageListener(name, listener) {
			if (name === incoming) listeners.push(listener);
		},
	};
}

function appOverLoopback() {
	const [bunPort, pagePort] = loopbackPorts();
	const manager = new JobManager();
	const bridge = new Bridge({
		manager,
		settings: new MemorySettings(),
		saver: new SaveTextUseCase(new Utf8TextWriter()),
		transcribe: new TranscribeUseCase(
			new FakeExtractor(),
			new FakeTranscriber(),
			() => new FakeWorkspace(),
		),
		exportAudio: new ExtractAudioUseCase(
			new FakeExtractor(),
			new FakeEncoder(),
			new FakeCopier(),
			() => new FakeWorkspace(),
		),
		encoder: new FakeEncoder(),
		copier: new FakeCopier(),
		opener: { openFolder: async () => {} },
		modelsInstalled: ["tiny"],
		dialogs: new FixedDialogs(),
		push: () => {},
	});
	const streams = new JobStreams(manager);
	const served = serveOverElectrobun({
		router: createRouter(),
		rpc: rpcOver(bunPort, DEFAULT_CHANNEL_NAMES.webviewToBun, DEFAULT_CHANNEL_NAMES.bunToWebview),
		context: { bridge, streams },
	});
	const { client } = createElectrobunClient<RouterContractClient<typeof contract>>({
		contract,
		rpc: rpcOver(pagePort, DEFAULT_CHANNEL_NAMES.bunToWebview, DEFAULT_CHANNEL_NAMES.webviewToBun),
	});
	return { client, manager, served };
}

describe("the app's procedures over oRPC", () => {
	test("bootstrap comes back through the contract, from the app's own bridge", async () => {
		const { client, served } = appOverLoopback();

		const payload = await client.bootstrap();

		expect(payload.models.map((model) => model.name)).toEqual([
			"tiny",
			"base",
			"small",
			"medium",
			"large-v3",
		]);
		expect(payload.defaultModel).toBe("tiny");
		expect(payload.formats.find((format) => format.name === "wav")?.available).toBe(true);
		served.close();
	});

	test("an error thrown in the bridge reaches the page as a rejection", async () => {
		const { client, served } = appOverLoopback();

		await expect(client.use_path({ path: `${dir}/missing.mp4` })).rejects.toThrow();
		served.close();
	});

	test("watch_job streams the job's events, in order, ending at finished", async () => {
		const { client, served } = appOverLoopback();
		const started = await client.start({
			path: mediaFile(dir),
			mode: "transcribe",
			model_size: "tiny",
		});
		expect("jobId" in started).toBe(true);
		const jobId = "jobId" in started ? started.jobId : "";

		const stream = await client.watch_job({ jobId });
		const kinds: string[] = [];
		const texts: string[] = [];
		for await (const event of stream) {
			kinds.push(event.kind);
			if (event.kind === "segment") texts.push(event.segment.text);
		}

		expect(kinds[0]).toBe("stage");
		expect(kinds.at(-1)).toBe("finished");
		expect(texts).toEqual(["first words", "second words"]);
		served.close();
	});

	test("a subscription that starts after the job ended still gets the whole transcript", async () => {
		const { client, served } = appOverLoopback();
		await client.start({ path: mediaFile(dir), mode: "transcribe", model_size: "tiny" });
		await Bun.sleep(20);

		const stream = await client.watch_job({ jobId: "job-1" });
		const kinds: string[] = [];
		for await (const event of stream) {
			kinds.push(event.kind);
		}

		expect(kinds).toContain("segment");
		expect(kinds.at(-1)).toBe("finished");
		served.close();
	});

	test("snapshot answers with the job's state, not with a promise the page has to poll", async () => {
		const { client, served } = appOverLoopback();
		await client.start({ path: mediaFile(dir), mode: "transcribe", model_size: "tiny" });
		await Bun.sleep(20);

		const snapshot = await client.snapshot();

		expect(snapshot.jobId).toBe("job-1");
		expect(snapshot.running).toBe(false);
		expect(snapshot.segmentCount).toBe(2);
		served.close();
	});
});
