import react from "@vitejs/plugin-react";
import { defineConfig } from "vitest/config";

export default defineConfig({
  plugins: [react()],
  server: {
    proxy: { "/api": process.env.API_URL ?? "http://127.0.0.1:8000" },
  },
  build: {
    // MapLibre alone is about 1 MB before compression. It loads after the form.
    chunkSizeWarningLimit: 1200,
  },
  test: {
    environment: "jsdom",
    isolate: false, // one jsdom for all files; each test cleans up after itself
    include: ["src/**/*.test.{ts,tsx}"],
    setupFiles: "src/testSetup.ts",
  },
});
