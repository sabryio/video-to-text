/**
 * Running a child process without a shell, and reading what it says a line at a
 * time.
 *
 * Both tools this app drives (ffmpeg and whisper-cli) talk while they work:
 * ffmpeg prints `key=value` progress, whisper.cpp prints a segment the moment
 * it has one. Waiting for the process to exit and reading everything after
 * would throw that away, so the line callback is the interface.
 *
 * No shell, ever: arguments go to the executable as an array, so a file name
 * with a space, a quote or a `&` in it cannot become a command.
 */

import { spawn } from "node:child_process";

export interface RunOptions {
	/** Aborting kills the process instead of waiting for it. */
	signal?: AbortSignal;
	/** Called for every complete line, from either stream. */
	onLine?: (line: string, stream: "stdout" | "stderr") => void;
}

export interface RunResult {
	/** Exit code, or null when the process was killed by a signal. */
	code: number | null;
	/** The last 800 characters of stderr, the way the Python original kept them. */
	stderrTail: string;
	/** True when the run ended because the caller aborted it. */
	aborted: boolean;
}

/** Splits a byte stream into lines, keeping partial lines until they complete. */
export class LineSplitter {
	private pending = "";

	push(chunk: string): string[] {
		this.pending += chunk;
		const parts = this.pending.split(/\r?\n/);
		this.pending = parts.pop() ?? "";
		return parts;
	}

	/** Whatever is left when the stream closes, if it is not blank. */
	flush(): string[] {
		const rest = this.pending;
		this.pending = "";
		return rest.trim().length > 0 ? [rest] : [];
	}
}

export function runProcess(
	command: string,
	args: string[],
	options: RunOptions = {},
): Promise<RunResult> {
	return new Promise<RunResult>((resolve, reject) => {
		const child = spawn(command, args, {
			windowsHide: true,
			stdio: ["ignore", "pipe", "pipe"],
		});

		const stderr = new TailBuffer(800);
		const stdoutLines = new LineSplitter();
		const stderrLines = new LineSplitter();
		let aborted = false;
		let settled = false;

		const onAbort = (): void => {
			aborted = true;
			child.kill();
		};
		if (options.signal) {
			if (options.signal.aborted) {
				onAbort();
			} else {
				options.signal.addEventListener("abort", onAbort, { once: true });
			}
		}

		const emit = (lines: string[], stream: "stdout" | "stderr"): void => {
			if (!options.onLine) return;
			for (const line of lines) {
				options.onLine(line, stream);
			}
		};

		child.stdout?.setEncoding("utf8");
		child.stderr?.setEncoding("utf8");
		child.stdout?.on("data", (chunk: string) => emit(stdoutLines.push(chunk), "stdout"));
		child.stderr?.on("data", (chunk: string) => {
			stderr.append(chunk);
			emit(stderrLines.push(chunk), "stderr");
		});

		child.on("error", (error) => {
			if (settled) return;
			settled = true;
			options.signal?.removeEventListener("abort", onAbort);
			reject(error);
		});

		child.on("close", (code) => {
			if (settled) return;
			settled = true;
			options.signal?.removeEventListener("abort", onAbort);
			emit(stdoutLines.flush(), "stdout");
			emit(stderrLines.flush(), "stderr");
			resolve({ code, stderrTail: stderr.value(), aborted });
		});
	});
}

/** Runs a process and returns everything it wrote, for one-shot commands. */
export async function captureProcess(
	command: string,
	args: string[],
	options: { timeoutMs?: number; signal?: AbortSignal } = {},
): Promise<{ code: number | null; stdout: string; stderr: string }> {
	const controller = new AbortController();
	const onAbort = (): void => controller.abort();
	options.signal?.addEventListener("abort", onAbort, { once: true });
	const timer =
		options.timeoutMs === undefined
			? undefined
			: setTimeout(() => controller.abort(), options.timeoutMs);

	try {
		const child = spawn(command, args, {
			windowsHide: true,
			stdio: ["ignore", "pipe", "pipe"],
			signal: controller.signal,
		});
		const stdout: string[] = [];
		const stderr: string[] = [];
		child.stdout?.setEncoding("utf8");
		child.stderr?.setEncoding("utf8");
		child.stdout?.on("data", (chunk: string) => stdout.push(chunk));
		child.stderr?.on("data", (chunk: string) => stderr.push(chunk));
		const code = await new Promise<number | null>((resolve, reject) => {
			child.on("error", reject);
			child.on("close", (value) => resolve(value));
		});
		return { code, stdout: stdout.join(""), stderr: stderr.join("") };
	} finally {
		if (timer !== undefined) clearTimeout(timer);
		options.signal?.removeEventListener("abort", onAbort);
	}
}

/** Keeps the last N characters written to it. */
class TailBuffer {
	private text = "";

	constructor(private readonly limit: number) {}

	append(chunk: string): void {
		this.text = (this.text + chunk).slice(-this.limit);
	}

	value(): string {
		return this.text;
	}
}
