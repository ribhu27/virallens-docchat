import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    // Each test starts its own in-memory Postgres (WASM), which takes a few seconds.
    testTimeout: 20_000,
  },
});
