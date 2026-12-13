import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";

// Tauri's convention: the dev server on a fixed port (tauri.conf.json's devUrl
// points at it), and the built page in dist/, which tauri.conf.json's
// frontendDist points at. Nothing here knows about Tauri beyond those two paths.
export default defineConfig({
	plugins: [react(), tailwindcss()],
	root: "src/mainview",
	build: {
		outDir: "../../dist",
		emptyOutDir: true,
	},
	clearScreen: false,
	server: {
		port: 1420,
		strictPort: true,
	},
});
