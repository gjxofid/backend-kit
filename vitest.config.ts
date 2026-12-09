import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: ["modules/**/*.test.ts"],
    testTimeout: 20_000,
  },
});
