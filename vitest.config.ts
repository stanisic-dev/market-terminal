import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: ["packages/*/test/**/*.test.ts", "apps/web/src/**/*.test.ts"],
    environment: "node",
    coverage: {
      provider: "v8",
      include: ["packages/*/src/**/*.ts", "apps/web/src/engine/**/*.ts"],
      exclude: ["**/index.ts", "**/*-canvas.ts"],
      reporter: ["text-summary", "lcov"],
      thresholds: { lines: 85, functions: 85, branches: 75 },
    },
  },
});
