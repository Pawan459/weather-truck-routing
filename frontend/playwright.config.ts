import { defineConfig, devices } from "@playwright/test";

/** Runs against the real Django server on recorded weather. See "Tests" in the README. */
export default defineConfig({
  testDir: "e2e",
  // Without a graphics card the map is slow and uses every core, so the tests run one at a
  // time and wait longer than usual.
  workers: 1,
  timeout: 180_000,
  expect: { timeout: 30_000 },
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
