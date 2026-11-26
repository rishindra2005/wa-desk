import { test, expect, type Page } from "@playwright/test";

async function boot(page: Page) {
  await page.goto("/?quiet&fast");
  await expect(page.getByTestId("chat-row").first()).toBeVisible();
  await expect(page.getByTestId("bridge-pill")).toContainText("Connected");
}

test("PDF text selection via mouse drag keeps selection and toggles selecting class", async ({ page }) => {
  await boot(page);
  await page.getByTestId("nav-docs").click();
  await page.getByRole("tab", { name: "PDF" }).click();
  await page.getByTestId("doc-row").filter({ hasText: "Local" }).first().click();

  const panel = page.getByTestId("doc-panel");
  const layer = panel.locator('[data-testid="pdf-text-layer"][data-ready="true"]').first();
  await expect(layer).toBeVisible();
  await expect(layer.locator(".endOfContent")).toHaveCount(1);

  const firstSpan = layer.locator("span").first();
  await expect(firstSpan).toBeVisible();
  const box = await firstSpan.boundingBox();
  expect(box).not.toBeNull();
  const x0 = box!.x;
  const y0 = box!.y;
  const h = box!.height;

  await page.mouse.move(x0 + 2, y0 + h / 2);
  await page.mouse.down();
  await page.mouse.move(x0 + 2 + 200, y0 + h / 2 + 60, { steps: 5 });
  await expect(layer).toHaveClass(/\bselecting\b/);
  await page.mouse.up();

  const selectedLen = await page.evaluate(() => getSelection()!.toString().length);
  expect(selectedLen).toBeGreaterThan(3);
  await expect(layer).not.toHaveClass(/\bselecting\b/);
});

test("PDF find bar opens with Ctrl+F and toolbar button, highlights and clears", async ({ page }) => {
  await boot(page);
  await page.getByTestId("nav-docs").click();
  await page.getByRole("tab", { name: "PDF" }).click();
  await page.getByTestId("doc-row").filter({ hasText: "Local" }).first().click();

  const viewer = page.getByTestId("pdf-viewer");
  const layer = viewer.locator('[data-testid="pdf-text-layer"][data-ready="true"]').first();
  await expect(layer).toBeVisible();

  await layer.click();
  await page.keyboard.press("Control+f");
  await expect(page.getByTestId("find-bar")).toBeVisible();
  await expect(page.getByTestId("search-input")).toHaveCount(0);

  const findInput = page.getByTestId("find-input");
  await findInput.fill("sample");
  await expect(page.getByTestId("find-count")).toHaveText(/of \d+/);
  await expect(viewer.locator("mark.find-current")).toBeVisible();

  await findInput.press("Escape");
  await expect(page.getByTestId("find-bar")).toHaveCount(0);
  await expect(viewer.locator("mark.find-hit")).toHaveCount(0);

  await viewer.getByRole("button", { name: "Find in document" }).click();
  await expect(page.getByTestId("find-bar")).toBeVisible();
});
