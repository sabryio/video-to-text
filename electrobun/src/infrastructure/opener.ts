/**
 * Showing a folder in the file manager, per platform, without a shell.
 *
 * Windows: explorer. macOS: open. Linux: xdg-open. `explorer` returns a
 * non-zero exit code even when it succeeds, so the exit code is not read —
 * spawning it is the whole action.
 */

import { spawn } from "node:child_process";
import { existsSync, statSync } from "node:fs";

import { DomainError } from "../domain/errors";
import type { Opener } from "../domain/ports";

export function folderOpenerCommand(
	platform: NodeJS.Platform = process.platform,
): string {
	switch (platform) {
		case "win32":
			return "explorer";
		case "darwin":
			return "open";
		default:
			return "xdg-open";
	}
}

export class SystemOpener implements Opener {
	constructor(private readonly platform: NodeJS.Platform = process.platform) {}

	async openFolder(path: string): Promise<void> {
		if (!existsSync(path)) {
			throw new DomainError("Path does not exist");
		}
		const folder = statSync(path).isDirectory() ? path : parentOf(path);
		if (!existsSync(folder)) {
			throw new DomainError("Path does not exist");
		}
		const child = spawn(folderOpenerCommand(this.platform), [folder], {
			detached: true,
			stdio: "ignore",
			windowsHide: true,
		});
		child.unref();
	}
}

function parentOf(path: string): string {
	const index = Math.max(path.lastIndexOf("/"), path.lastIndexOf("\\"));
	return index > 0 ? path.slice(0, index) : path;
}
