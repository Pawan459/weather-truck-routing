import { AxeBuilder } from "@axe-core/playwright";
import { expect, type Page, test } from "@playwright/test";

/** Map tiles come from another site, so the test uses an empty map. Our own layers are real. */
test.beforeEach(async ({ page }) => {
  await page.route("https://tiles.openfreemap.org/**", (route) =>
    route.fulfill({ json: { version: 8, sources: {}, layers: [] } }),
  );
});

async function pick(page: Page, field: string, text: string, option: string) {
  await page.getByRole("combobox", { name: field }).fill(text);
  await page.getByRole("option", { name: option, exact: true }).click();
}

async function planTrip(page: Page) {
  await page.goto("/");
  await pick(page, "Origin", "cheyenne", "Cheyenne, Wyoming");
  await pick(page, "Destination", "laramie", "Laramie, Wyoming");
  await page.getByRole("radio", { name: "10 mi" }).check({ force: true });
  await page.getByRole("button", { name: "Compare routes" }).click();
  await expect(page.getByRole("heading", { name: /^Take Route/ })).toBeVisible();
  await expect(page.getByRole("slider")).toBeEnabled();
}

test("plan a trip, read a checkpoint and move through the forecast", async ({ page }) => {
  const problems: string[] = [];
  page.on("pageerror", (error) => problems.push(error.message));
  page.on("console", (message) => {
    // Chromium says this about any plain-HTTP address other than localhost.
    if (message.text().startsWith("The Cross-Origin-Opener-Policy header has been ignored")) return;
    if (message.type() === "error") problems.push(message.text());
  });

  await planTrip(page);
  await expect(page.getByRole("article")).toHaveCount(3);
  await expect(page.getByText("Recommended")).toHaveCount(1);

  await page.getByRole("button", { name: "Show mile 20 on the map" }).click();
  const popup = page.locator(".maplibregl-popup");
  await expect(popup).toContainText("mile 20");
  await expect(popup).toContainText(/Arrives \w+, \w+ \d+, \d+:\d\d [AP]M MST/);
  await expect(popup).toContainText("Wind");
  await popup.getByRole("button", { name: "Close popup" }).click();
  await expect(popup).toHaveCount(0);

  // Moving the slider must redraw the map without asking the server for anything.
  const requests: string[] = [];
  page.on("request", (request) => requests.push(request.url()));
  await page.getByRole("radio", { name: "Wind" }).check({ force: true });
  const map = page.locator(".maplibregl-canvas");
  const before = await map.screenshot();
  const slider = page.getByRole("slider");
  await slider.focus();
  for (let i = 0; i < 24; i++) await slider.press("ArrowRight");
  await expect(slider).toHaveAttribute("aria-valuetext", /24 hours after departure/);
  await page.waitForTimeout(1000);
  expect((await map.screenshot()).equals(before)).toBe(false);
  expect(requests).toEqual([]);
  expect(problems).toEqual([]);
});

for (const theme of ["light", "dark"] as const) {
  test(`has no accessibility violations or sideways scroll in ${theme}`, async ({ page }) => {
    await page.emulateMedia({ colorScheme: theme });
    await page.goto("/");
    expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);
    await planTrip(page);
    expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);
    const overflow = await page.evaluate(
      () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
    );
    expect(overflow).toBe(0);
  });
}

test("explains a place it cannot find", async ({ page }) => {
  await page.goto("/");
  await page.route("**/api/plan", (route) =>
    route.fulfill({
      status: 422,
      json: { code: "place_not_found", message: "No such place.", field: "origin", retry_after: null },
    }),
  );
  await page.getByRole("combobox", { name: "Origin" }).fill("nowhere at all");
  await page.getByRole("combobox", { name: "Destination" }).fill("laramie");
  await page.getByRole("button", { name: "Compare routes" }).click();
  await expect(page.getByText("No such place.")).toBeVisible();
  await expect(page.getByRole("combobox", { name: "Origin" })).toHaveAttribute("aria-invalid", "true");
});
