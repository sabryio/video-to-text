import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import { resolve } from "node:path";
import { electrobunViteAliases } from "./.hutch/devkit/api/config/electrobun-vite";

// The page is built by Vite from src/mainview into dist/, and electrobun.config.ts
// copies dist/ into the app bundle as views/mainview/. The aliases map the
// `electrobun/view` import to the devkit Hutch projected, so the page and the
// main process share one SDK without a package dependency.
export default defineConfig({
	plugins: [react(), tailwindcss()],
	resolve: {
		alias: electrobunViteAliases(resolve(__dirname, ".hutch/devkit")),
	},
	root: "src/mainview",
	build: {
		outDir: "../../dist",
		emptyOutDir: true,
	},
	server: {
		port: 5173,
		strictPort: true,
	},
});
