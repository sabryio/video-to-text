/**
 * The layering rule, enforced rather than described.
 *
 * The point is not tidiness: the domain and the use cases are the two layers
 * that are tested with no ffmpeg, no engine and no window, and they stay that way
 * only if nothing in them can reach for a process, a toolkit or a file system
 * implementation. The infrastructure may be dirty; it just may not know about the
 * window.
 */

import { describe, expect, test } from "bun:test";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";

const SRC = join(import.meta.dir, "..", "src");

function filesUnder(directory: string): string[] {
	const found: string[] = [];
	for (const entry of readdirSync(directory)) {
		const path = join(directory, entry);
		if (statSync(path).isDirectory()) {
			found.push(...filesUnder(path));
		} else if (path.endsWith(".ts") || path.endsWith(".tsx")) {
			found.push(path);
		}
	}
	return found;
}

/** Every module specifier a file imports, static or type-only. */
function importsOf(path: string): string[] {
	const source = readFileSync(path, "utf8");
	const specifiers: string[] = [];
	const pattern = /(?:^|\n)\s*(?:import|export)[\s\S]*?from\s+["']([^"']+)["']/g;
	let match: RegExpExecArray | null;
	while ((match = pattern.exec(source)) !== null) {
		if (match[1]) specifiers.push(match[1]);
	}
	// Bare `import "x";` side-effect imports.
	const bare = /(?:^|\n)\s*import\s+["']([^"']+)["']/g;
	while ((match = bare.exec(source)) !== null) {
		if (match[1]) specifiers.push(match[1]);
	}
	return specifiers;
}

function relative(path: string): string {
	return path.slice(SRC.length + 1);
}

describe("the layers", () => {
	test("the domain imports nothing but its own files", () => {
		const offenders: string[] = [];
		for (const path of filesUnder(join(SRC, "domain"))) {
			for (const specifier of importsOf(path)) {
				if (!specifier.startsWith(".")) {
					offenders.push(`${relative(path)} imports ${specifier}`);
					continue;
				}
				const target = join(path, "..", specifier);
				if (!target.startsWith(join(SRC, "domain"))) {
					offenders.push(`${relative(path)} imports ${specifier}`);
				}
			}
		}
		expect(offenders).toEqual([]);
	});

	test("the use cases spawn nothing and know nothing about the window", () => {
		const forbidden = ["node:child_process", "electrobun", "electrobun/main", "electrobun/view"];
		const offenders: string[] = [];
		for (const path of filesUnder(join(SRC, "application"))) {
			for (const specifier of importsOf(path)) {
				if (forbidden.includes(specifier)) {
					offenders.push(`${relative(path)} imports ${specifier}`);
				}
				if (specifier.includes("infrastructure")) {
					offenders.push(`${relative(path)} reaches into ${specifier}`);
				}
			}
		}
		expect(offenders).toEqual([]);
	});

	test("the infrastructure never imports the toolkit", () => {
		const offenders: string[] = [];
		for (const path of filesUnder(join(SRC, "infrastructure"))) {
			for (const specifier of importsOf(path)) {
				if (specifier.startsWith("electrobun")) {
					offenders.push(`${relative(path)} imports ${specifier}`);
				}
			}
		}
		expect(offenders).toEqual([]);
	});

	test("the window is the only place that imports Electrobun's main process SDK", () => {
		const importers = filesUnder(SRC).filter((path) =>
			importsOf(path).some(
				(specifier) => specifier === "electrobun/main" || specifier === "electrobun",
			),
		);
		expect(importers.map(relative).sort()).toEqual(["bun/index.ts", "bun/schema.ts"]);
	});

	test("the page talks to the main process through the transport, not around it", () => {
		const importers = filesUnder(join(SRC, "mainview")).filter((path) =>
			importsOf(path).some((specifier) => specifier === "electrobun/view"),
		);
		expect(importers.map(relative)).toEqual(["mainview/rpc/transport.ts"]);
	});
});
