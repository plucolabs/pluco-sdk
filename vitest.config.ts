import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    testTimeout: 30000,
    hookTimeout: 30000,
    coverage: {
      provider: "v8",
      reporter: ["text", "json-summary"],
      include: ["src/**/*.ts"],
      // Generated ABI, type-only module and the re-export barrel carry no logic.
      exclude: ["src/abi.ts", "src/abi.generated.ts", "src/index.ts", "src/types.ts"],
      thresholds: {
        lines: 95,
        statements: 93,
        functions: 100,
        branches: 90,
      },
    },
  },
});
