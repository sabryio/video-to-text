/**
 * The scratch directory for the intermediate WAV.
 *
 * The extracted audio is a means, not a result: it lives in the system's
 * temporary directory under a name derived from the source, and the use case
 * deletes the directory in a finally block, so a failed or cancelled job leaves
 * nothing behind either.
 */

import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { TempWorkspace } from "../domain/ports";

export class TempDirWorkspace implements TempWorkspace {
	private readonly root: string;

	constructor(root?: string) {
		this.root = mkdtempSync(join(root ?? tmpdir(), "video-to-text-"));
	}

	get directory(): string {
		return this.root;
	}

	audioPath(stem: string): string {
		return join(this.root, `${stem}.wav`);
	}

	cleanup(): void {
		rmSync(this.root, { recursive: true, force: true });
	}
}

/** A factory, which is what the use cases take: one scratch directory per job. */
export function tempWorkspaceFactory(root?: string): () => TempWorkspace {
	return () => new TempDirWorkspace(root);
}
