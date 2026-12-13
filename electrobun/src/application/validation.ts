/**
 * Shared input validation, before any work starts. The file has to be there, it
 * has to be a kind this app reads, and it has to have something in it.
 */

import { statSync } from "node:fs";

import { MediaNotFoundError, UnsupportedMediaError } from "../domain/errors";
import { extensionOf, isSupportedExtension } from "../domain/models";

export function validateSource(source: string): void {
	const extension = extensionOf(source);
	if (!isSupportedExtension(extension)) {
		throw new UnsupportedMediaError(
			`Unsupported file format: ${extension || "(no extension)"}`,
		);
	}
	let size: number;
	try {
		const stats = statSync(source);
		if (!stats.isFile()) {
			throw new MediaNotFoundError(`Not a file: ${nameOf(source)}`);
		}
		size = stats.size;
	} catch {
		throw new MediaNotFoundError(`File not found: ${nameOf(source)}`);
	}
	if (size === 0) {
		throw new MediaNotFoundError("File is empty (zero bytes)");
	}
}

function nameOf(path: string): string {
	return path.split(/[\\/]/).pop() ?? path;
}
