/**
 * Finding an executable the way a shell would, on the platform we are on.
 *
 * Windows needs two things a POSIX box does not: the `PATHEXT` suffixes
 * (whisper-cli is whisper-cli.exe there) and the ";" separator. Both are read
 * from the environment rather than assumed, so the same function answers
 * correctly on the box this was written on and on the Windows machine it has to
 * run on.
 */

import { accessSync, constants, statSync } from "node:fs";
import { delimiter, join } from "node:path";

const DEFAULT_PATHEXT = ".COM;.EXE;.BAT;.CMD";

export interface WhichEnvironment {
	PATH?: string;
	PATHEXT?: string;
}

/** The suffixes Windows appends to a bare command name. */
export function windowsExtensions(env: WhichEnvironment): string[] {
	return (env.PATHEXT ?? DEFAULT_PATHEXT)
		.split(";")
		.map((suffix) => suffix.trim())
		.filter((suffix) => suffix.length > 0);
}

/**
 * The full path of an executable, or null. A name that already carries a
 * separator is checked as given; anything else is searched on PATH.
 */
export function which(
	name: string,
	env: WhichEnvironment = process.env as WhichEnvironment,
	platform: NodeJS.Platform = process.platform,
): string | null {
	if (!name) return null;
	const isWindows = platform === "win32";
	const candidates = isWindows
		? [name, ...windowsExtensions(env).map((suffix) => `${name}${suffix}`)]
		: [name];

	const hasSeparator = name.includes("/") || name.includes("\\");
	const directories = hasSeparator
		? [""]
		: (env.PATH ?? "").split(delimiter).filter((dir) => dir.length > 0);

	for (const directory of directories) {
		for (const candidate of candidates) {
			const full = directory ? join(directory, candidate) : candidate;
			if (isExecutable(full)) return full;
		}
	}
	return null;
}

function isExecutable(path: string): boolean {
	try {
		const stats = statSync(path);
		if (!stats.isFile()) return false;
		accessSync(path, constants.X_OK);
		return true;
	} catch {
		return false;
	}
}
