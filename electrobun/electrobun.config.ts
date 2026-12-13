import type { ElectrobunConfig } from "electrobun";

export default {
	app: {
		name: "video-to-text",
		identifier: "io.sabry.video-to-text",
		version: "0.1.0",
	},
	build: {
		// The privileged side of this app is TypeScript on Bun: it spawns
		// ffmpeg and whisper.cpp and owns the files. The page only draws.
		mainProcess: "bun",
		bun: {
			entrypoint: "src/bun/index.ts",
		},
		// Vite writes the page to dist/, and the bundle carries it into
		// views/mainview/, which is what views://mainview/index.html resolves to.
		copy: {
			"dist/index.html": "views/mainview/index.html",
			"dist/assets": "views/mainview/assets",
		},
		// Vite owns the page; Electrobun's watcher only watches the main process.
		watchIgnore: ["dist/**"],
		mac: {
			bundleCEF: false,
		},
		linux: {
			bundleCEF: false,
		},
		win: {
			bundleCEF: false,
		},
	},
} satisfies ElectrobunConfig;
