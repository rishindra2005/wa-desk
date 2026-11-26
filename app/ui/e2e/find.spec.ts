import { test, expect, type Page } from "@playwright/test";
import type { MockBackend } from "../src/lib/mock/backend";
import type { app as AppState } from "../src/lib/state/app.svelte";

declare global {
  interface Window {
    __waMock?: MockBackend;
    __waApp?: typeof AppState;
  }
}

async function boot(page: Page, query = "quiet&fast") {
  await page.goto(`/?${query}`);
  await expect(page.getByTestId("chat-row").first()).toBeVisible();
  await expect(page.getByTestId("bridge-pill")).toContainText("Connected");
}

test.describe("text preview find", () => {
  test("Ctrl+F opens find bar in text preview, navigates hits, and closes on Escape", async ({ page }) => {
    await boot(page);
    await page.getByTestId("nav-docs").click();
    await page.getByTestId("docs-filter").fill("notes.txt");
    const row = page.getByTestId("doc-row").filter({ hasText: "notes.txt" }).filter({ hasText: "Local" }).first();
    await expect(row).toBeVisible();
    await row.click();

    const preview = page.getByTestId("text-preview");
    await expect(preview).toBeVisible();
    await preview.click();

    await page.keyboard.press("Control+f");
    await expect(page.getByTestId("find-bar")).toBeVisible();
    await expect(page.getByTestId("search-input")).toHaveCount(0);

    const input = page.getByTestId("find-input");
    await expect(input).toBeFocused();
    await input.fill("e");

    await expect(page.getByTestId("find-count")).toContainText("of");
    await expect(page.getByTestId("find-count")).toHaveText("1 of 3");
    await expect(preview.locator("mark.find-current")).toBeVisible();

    await input.press("Enter");
    await expect(page.getByTestId("find-count")).toHaveText("2 of 3");
    await expect(preview.locator("mark.find-current")).toBeVisible();

    await input.press("Escape");
    await expect(page.getByTestId("find-bar")).toHaveCount(0);
    await expect(preview.locator("mark.find-hit")).toHaveCount(0);
  });

  test("Escape in the find bar inside a preview dialog closes only the find bar", async ({ page }) => {
    await boot(page);
    const found = await page.evaluate(() => {
      for (const c of window.__waMock!.chats) {
        const m = c.messages.find(
          (x) => x.media?.kind === "document" && x.media.filename?.endsWith(".txt") && x.media.url,
        );
        if (m) return { jid: c.jid, id: m.id };
      }
      return null;
    });
    expect(found).not.toBeNull();

    await page.evaluate((t) => window.__waApp!.jumpTo(t.jid, t.id), found!);
    const card = page.locator(`[data-testid="message"][data-id="${found!.id}"]`);
    await expect(card).toBeVisible();
    await card.getByTestId("doc-preview").click();

    const dialog = page.locator('[role="dialog"]');
    await expect(dialog).toBeVisible();
    await expect(dialog.getByTestId("text-preview")).toBeVisible();

    await page.keyboard.press("Control+f");
    await expect(dialog.getByTestId("find-bar")).toBeVisible();
    await expect(page.getByTestId("search-input")).toHaveCount(0);

    await expect(dialog.getByTestId("find-input")).toBeFocused();
    await page.keyboard.type("e");
    await page.keyboard.press("Escape");

    await expect(page.getByTestId("find-bar")).toHaveCount(0);
    await expect(dialog).toBeVisible();

    await page.keyboard.press("Escape");
    await expect(dialog).toHaveCount(0);
  });
});
