import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import { defineConfig } from "vite";

// Output goes straight to the folder pywebview already serves.
export default defineConfig({
  plugins: [react(), tailwindcss()],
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
