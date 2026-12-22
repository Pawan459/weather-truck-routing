import { defineConfig, devices } from "@playwright/test";

/** Runs against the real Django server on recorded weather. See "Tests" in the README. */
export default defineConfig({
  testDir: "e2e",
  // The map is slow without a graphics card, most of all at a phone's pixel density.
  timeout: 90_000,
  use: {
    baseURL: process.env.BASE_URL ?? "http://127.0.0.1:8000",
    // Containers have no graphics card, so WebGL is drawn in software.
    launchOptions: { args: ["--enable-unsafe-swiftshader"] },
  },
  projects: [
    { name: "desktop", use: { ...devices["Desktop Chrome"], viewport: { width: 1440, height: 900 } } },
    { name: "phone", use: { ...devices["Pixel 7"], viewport: { width: 390, height: 844 } } },
  ],
});
