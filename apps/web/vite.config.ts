import { defineConfig } from "vite";

// Relative base so the same build works on GitHub Pages (/market-terminal/) and at a root.
export default defineConfig({
  base: "./",
  worker: { format: "es" },
  build: { target: "es2022", sourcemap: true, chunkSizeWarningLimit: 600 },
  preview: { port: 4173, strictPort: true },
});
