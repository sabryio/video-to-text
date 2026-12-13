/**
 * The text file: UTF-8 with a byte order mark and CRLF line endings.
 *
 * That pair is not decoration. Notepad on Windows reads a BOM-less UTF-8 file in
 * the system code page, which turns Arabic into question marks; the BOM is what
 * makes the saved transcript readable when it is opened by double-clicking. The
 * Python original does exactly this, and so does this version.
 */

import { mkdir, writeFile } from "node:fs/promises";
import { dirname } from "node:path";

import type { TextWriter } from "../domain/ports";

export const BOM = "\uFEFF";

export class Utf8TextWriter implements TextWriter {
	async write(target: string, text: string): Promise<void> {
		await mkdir(dirname(target), { recursive: true });
		const normalised = text.replace(/\r?\n/g, "\r\n");
		await writeFile(target, BOM + normalised, "utf8");
	}
}
