import { describe, expect, test } from "bun:test";

import { JobManager } from "../src/application/jobManager";
import { EventLog } from "./support/fakes";

describe("job manager", () => {
	test("a finished job's snapshot has its numbers, and the transcript is kept", async () => {
		const manager = new JobManager();
		const log = new EventLog();
		manager.addListener(log);

		const jobId = manager.start(async (_token, listener, id) => {
			listener.onEvent({
				kind: "stage",
				jobId: id,
				stage: "transcribing",
				percent: 40,
				message: "Transcribing...",
				outputPath: "",
				error: "",
			});
			listener.onEvent({
				kind: "finished",
				jobId: id,
				stage: "finished",
				percent: 100,
				message: "Done",
				transcript: {
					segments: [{ index: 0, start: 0, end: 2, text: "hello" }],
					language: "en",
					duration: 2,
				},
				outputPath: "",
				error: "",
			});
		});

		expect(jobId).toBe("job-1");
		await Bun.sleep(5);

		const snapshot = manager.snapshot();
		expect(snapshot.running).toBe(false);
		expect(snapshot.stage).toBe("finished");
		expect(snapshot.percent).toBe(100);
		expect(snapshot.segmentCount).toBe(1);
		expect(snapshot.language).toBe("en");
		expect(manager.currentTranscript.segments[0]?.text).toBe("hello");
		expect(log.kinds()).toEqual(["stage", "finished"]);
	});

	test("progress never walks backwards", async () => {
		const manager = new JobManager();
		const jobId = manager.start(async (_token, listener, id) => {
			for (const percent of [30, 20, 60]) {
				listener.onEvent({
					kind: "stage",
					jobId: id,
					stage: "transcribing",
					percent,
					message: "",
					outputPath: "",
					error: "",
				});
			}
		});
		await Bun.sleep(5);
		expect(manager.snapshot().percent).toBe(60);
		expect(jobId).toBe("job-1");
	});

	test("one job at a time", async () => {
		const manager = new JobManager();
		let release = () => {};
		manager.start(async () => {
			await new Promise<void>((resolve) => {
				release = resolve;
			});
		});
		expect(manager.isRunning).toBe(true);
		expect(() => manager.start(async () => {})).toThrow("A job is already running");
		release();
		await Bun.sleep(5);
		expect(manager.isRunning).toBe(false);
	});

	test("cancelling the token stops the runner's own checkpoints", async () => {
		const manager = new JobManager();
		let sawCancel = false;
		manager.start(async (token) => {
			await Bun.sleep(5);
			sawCancel = token.cancelled;
		});
		manager.cancel();
		await Bun.sleep(15);
		expect(sawCancel).toBe(true);
	});

	test("a failing job leaves a failure in the snapshot", async () => {
		const manager = new JobManager();
		manager.start(async (_token, listener, id) => {
			listener.onEvent({
				kind: "failed",
				jobId: id,
				stage: "failed",
				percent: 0,
				message: "no audio",
				outputPath: "",
				error: "no audio",
			});
		});
		await Bun.sleep(5);
		const snapshot = manager.snapshot();
		expect(snapshot.error).toBe("no audio");
		expect(snapshot.stage).toBe("failed");
		expect(snapshot.running).toBe(false);
	});

	test("a runner that throws without reporting still ends the job", async () => {
		const manager = new JobManager();
		manager.start(async () => {
			throw new Error("boom");
		});
		await Bun.sleep(5);
		expect(manager.isRunning).toBe(false);
		expect(manager.snapshot().error).toContain("boom");
	});

	test("a listener that is removed stops hearing events", async () => {
		const manager = new JobManager();
		const log = new EventLog();
		const remove = manager.addListener(log);
		remove();
		manager.start(async (_token, listener, id) => {
			listener.onEvent({
				kind: "finished",
				jobId: id,
				stage: "finished",
				percent: 100,
				message: "Done",
				outputPath: "",
				error: "",
			});
		});
		await Bun.sleep(5);
		expect(log.events).toHaveLength(0);
	});
});
