import { expect, test, type Page } from "@playwright/test";
import { mockTauri } from "./helpers";

// AC-5: tabs optionally run vertically (setting), scroll, and a click into the scroll track jumps there.
const SHOTS = "e2e-artifacts/ac5";
const COUNT = 30;

async function seedTabs(page: Page) {
  await page.addInitScript((count) => {
    if (localStorage.getItem("picky.notes")) return;
    const notes = Array.from({ length: count }, (_, i) => ({ id: `n${i + 1}`, text: `Notiz ${i + 1}\nInhalt` }));
    localStorage.setItem("picky.notes", JSON.stringify({ active: "n1", notes }));
  }, COUNT);
  await mockTauri(page, { start: { ok: false } });
}

const tablist = (page: Page) => page.getByRole("tablist", { name: "Notizen" });
const track = (page: Page) => page.getByRole("scrollbar", { name: "Tabs scrollen" });
const tab = (page: Page, n: number) => page.getByRole("tab", { name: `Notiz ${n}`, exact: true });

/** Clicks the track at `fraction` of its length along its axis. */
async function clickTrack(page: Page, fraction: number, axis: "x" | "y") {
  const box = (await track(page).boundingBox())!;
  const pos = axis === "x" ? { x: box.width * fraction, y: box.height / 2 } : { x: box.width / 2, y: box.height * fraction };
  await track(page).click({ position: pos });
}

async function chooseVertical(page: Page, vertical: boolean) {
  await page.keyboard.press("Control+,");
  const dialog = page.getByRole("dialog", { name: "Einstellungen" });
  await dialog.getByRole("radio", { name: vertical ? "Links (senkrecht)" : "Oben (waagrecht)" }).check();
  await dialog.getByRole("button", { name: "Einstellungen schließen" }).click();
}

test("horizontal (default): many tabs scroll, a click into the track jumps there", async ({ page }) => {
  await page.setViewportSize({ width: 900, height: 600 });
  await seedTabs(page);
  await page.goto("/");
  await expect(tablist(page)).toHaveAttribute("aria-orientation", "horizontal");
  await expect(tab(page, 1)).toBeInViewport();
  await expect(tab(page, COUNT)).not.toBeInViewport();
  await page.screenshot({ path: `${SHOTS}/waagrecht.png` });

  await clickTrack(page, 0.98, "x");
  await expect(tab(page, COUNT)).toBeInViewport();
  await expect(tab(page, 1)).not.toBeInViewport();
  await page.screenshot({ path: `${SHOTS}/waagrecht-gesprungen.png` });
  await clickTrack(page, 0.02, "x");
  await expect(tab(page, 1)).toBeInViewport();
});

test("vertical setting: tabs in a scrollable left column, track click jumps, choice survives reload", async ({ page }) => {
  await page.setViewportSize({ width: 900, height: 600 });
  await seedTabs(page);
  await page.goto("/");
  await chooseVertical(page, true);
  await expect(tablist(page)).toHaveAttribute("aria-orientation", "vertical");
  const list = (await tablist(page).boundingBox())!;
  const editor = (await page.locator(".cm-editor").first().boundingBox())!;
  expect(list.x + list.width).toBeLessThanOrEqual(editor.x);
  expect(list.height).toBeGreaterThan(300);
  await expect(tab(page, COUNT)).not.toBeInViewport();
  await page.screenshot({ path: `${SHOTS}/senkrecht.png` });

  await clickTrack(page, 0.98, "y");
  await expect(tab(page, COUNT)).toBeInViewport();
  await page.screenshot({ path: `${SHOTS}/senkrecht-gesprungen.png` });
  await tab(page, COUNT).click();
  await expect(tab(page, COUNT)).toHaveAttribute("aria-selected", "true");

  await page.reload();
  await expect(tablist(page)).toHaveAttribute("aria-orientation", "vertical");
  await page.setViewportSize({ width: 420, height: 600 });
  await expect(tablist(page)).toBeVisible();
  await page.screenshot({ path: `${SHOTS}/senkrecht-schmal.png` });

  await page.setViewportSize({ width: 900, height: 600 });
  await chooseVertical(page, false);
  await expect(tablist(page)).toHaveAttribute("aria-orientation", "horizontal");
  await page.reload();
  await expect(tablist(page)).toHaveAttribute("aria-orientation", "horizontal");
});

test("no track while the tabs fit", async ({ page }) => {
  await mockTauri(page, { start: { ok: false } });
  await page.goto("/");
  await expect(page.getByRole("tab")).toBeVisible();
  await expect(track(page)).toHaveCount(0);
});
