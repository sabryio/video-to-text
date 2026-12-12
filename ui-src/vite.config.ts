import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import { defineConfig, type Plugin } from "vite";

/**
 * pywebview serves these files from disk and WebView2 may keep a cached copy of
 * a previous build. The entry filename is fixed (single-chunk output), so the
 * cache is busted with a query string instead. Bump the version on every
 * release of the bundle.
 */
const CACHE_BUST_VERSION = "2";
const cacheBust: Plugin = {
  name: "cache-bust-entry",
  transformIndexHtml(html: string): string {
    return html.replace(
      'src="/app.js"',
      `src="/app.js?v=${CACHE_BUST_VERSION}"`,
    );
  },
};

// Output goes straight to the folder pywebview already serves.
export default defineConfig({
  plugins: [react(), tailwindcss(), cacheBust],
  build: {
    outDir: new URL(
      "../src/video_to_text/presentation/ui",
      import.meta.url,
    ).pathname.slice(1),
    emptyOutDir: true,
    // Single chunk — pywebview loads a local file, no HTTP/2 benefit from splitting.
    rollupOptions: {
      output: {
        manualChunks: undefined,
        entryFileNames: "app.js",
        chunkFileNames: "app.js",
        assetFileNames: (info) =>
          info.name?.endsWith(".css") ? "style.css" : (info.name ?? "asset"),
      },
    },
  },
});
