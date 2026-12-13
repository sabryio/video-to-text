/**
 * The settings that survive a restart: model size, language, whether saved text
 * carries timestamps, and the MP3 quality step.
 *
 * One JSON file in the platform's own config directory — %APPDATA% on Windows,
 * ~/Library/Application Support on macOS, $XDG_CONFIG_HOME or ~/.config on
 * Linux — so a fixed path that only exists on one of them is not baked in.
 */

import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

import type { Settings, SettingsStore } from "../domain/ports";

export const APP_DIR_NAME = "video-to-text";

/** The directory the settings file lives in, per platform. */
export function defaultConfigDir(
	env: NodeJS.ProcessEnv = process.env,
	platform: NodeJS.Platform = process.platform,
	home: string = homedir(),
): string {
	if (platform === "win32") {
		const appData = env.APPDATA;
		return join(appData && appData.length > 0 ? appData : join(home, "AppData", "Roaming"), APP_DIR_NAME);
	}
	if (platform === "darwin") {
		return join(home, "Library", "Application Support", APP_DIR_NAME);
	}
	const xdg = env.XDG_CONFIG_HOME;
	return join(xdg && xdg.length > 0 ? xdg : join(home, ".config"), APP_DIR_NAME);
}

export class JsonSettingsStore implements SettingsStore {
	constructor(private readonly file = join(defaultConfigDir(), "settings.json")) {}

	get path(): string {
		return this.file;
	}

	load(): Settings {
		try {
			if (!existsSync(this.file)) return {};
			const parsed: unknown = JSON.parse(readFileSync(this.file, "utf8"));
			if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
			const settings: Settings = {};
			const source = parsed as Record<string, unknown>;
			if (typeof source["model_size"] === "string") settings.model_size = source["model_size"];
			if (typeof source["language"] === "string") settings.language = source["language"];
			if (typeof source["timestamps"] === "boolean") settings.timestamps = source["timestamps"];
			if (typeof source["quality"] === "string") settings.quality = source["quality"];
			return settings;
		} catch {
			// A settings file that cannot be read is not a reason to refuse to start.
			return {};
		}
	}

	save(values: Settings): void {
		const merged: Settings = { ...this.load() };
		for (const [key, value] of Object.entries(values)) {
			if (value === undefined) continue;
			(merged as Record<string, unknown>)[key] = value;
		}
		mkdirSync(join(this.file, ".."), { recursive: true });
		writeFileSync(this.file, `${JSON.stringify(merged, null, 2)}\n`, "utf8");
	}
}
