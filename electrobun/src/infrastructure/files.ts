/**
 * The file operations the bridge needs: copying the saved audio, and answering
 * "what is this path" for the page.
 */

import { existsSync, statSync } from "node:fs";
import { copyFile, mkdir } from "node:fs/promises";
import { dirname } from "node:path";

import { MediaNotFoundError } from "../domain/errors";
import type { FileCopier } from "../domain/ports";

export class NodeFileCopier implements FileCopier {
	async copy(source: string, target: string): Promise<string> {
		if (!existsSync(source) || !statSync(source).isFile()) {
			throw new MediaNotFoundError(`File not found: ${source}`);
		}
		await mkdir(dirname(target), { recursive: true });
		await copyFile(source, target);
		return target;
	}
}

/** Size in megabytes, rounded to two decimals, for the page's file chip. */
export function sizeInMb(path: string): number {
	try {
		return Math.round((statSync(path).size / (1024 * 1024)) * 100) / 100;
	} catch {
		return 0;
	}
}
