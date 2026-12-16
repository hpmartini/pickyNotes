import { expect, test, type Page } from "@playwright/test";
import { mockTauri } from "./helpers";

const SHOTS = "e2e-artifacts/ac6";
const dialog = (page: Page) => page.getByRole("dialog", { name: "Einstellungen" });
const token = (page: Page, name: string) => page.evaluate((n) => getComputedStyle(document.documentElement).getPropertyValue(n).trim(), name);
const openSettings = async (page: Page) => {
  await expect(page.getByRole("tab")).toBeVisible();
  await page.keyboard.press("Control+,");
  await expect(dialog(page)).toBeVisible();
};
const setColor = (page: Page, label: string, value: string) => dialog(page).getByLabel(new RegExp(`^${label}`)).evaluate((el, v) => {
  const input = el as HTMLInputElement;
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, v);
  input.dispatchEvent(new Event("input", { bubbles: true }));
  input.dispatchEvent(new Event("change", { bubbles: true }));
}, value);

for (const scheme of ["light", "dark"] as const) {
  test(`${scheme}: accent colour changes live, persists across reload, resets`, async ({ page }) => {
    await page.emulateMedia({ colorScheme: scheme });
    await mockTauri(page, { start: { ok: false } });
    await page.goto("/");
    await openSettings(page);
    const before = await token(page, "--accent");
    await expect(page.locator("html")).toHaveAttribute("data-theme", scheme);
    await page.screenshot({ path: `${SHOTS}/nachher-${scheme}.png` });

    await setColor(page, "Akzentfarbe", "#ff6600");
    await expect.poll(() => token(page, "--accent")).toBe("#ff6600");
    expect(before).not.toBe("#ff6600");
    await page.screenshot({ path: `${SHOTS}/nachher-${scheme}-akzent.png` });
    await dialog(page).getByRole("button", { name: "Farben auf Standard" }).scrollIntoViewIfNeeded();
    await page.screenshot({ path: `${SHOTS}/einstellungen-farben-${scheme}.png` });

    await page.reload();
    await expect(page.getByRole("tab")).toBeVisible();
    expect(await token(page, "--accent")).toBe("#ff6600");

    await openSettings(page);
    await dialog(page).getByRole("button", { name: "Farben auf Standard" }).click();
    await expect.poll(() => token(page, "--accent")).toBe(before);
    await page.reload();
    await expect(page.getByRole("tab")).toBeVisible();
    expect(await token(page, "--accent")).toBe(before);
  });
}

test("theme choice overrides the OS and survives reload", async ({ page }) => {
  await page.emulateMedia({ colorScheme: "dark" });
  await mockTauri(page, { start: { ok: false } });
  await page.goto("/");
  await openSettings(page);
  const darkBg = await token(page, "--bg");
  await dialog(page).getByRole("radio", { name: "Hell" }).check();
  await expect(page.locator("html")).toHaveAttribute("data-theme", "light");
  expect(await token(page, "--bg")).toBe("#ffffff");
  await page.reload();
  await expect(page.locator("html")).toHaveAttribute("data-theme", "light");
  expect(await token(page, "--bg")).not.toBe(darkBg);
});

test("a colour with too little contrast shows the measured ratio but is still applied", async ({ page }) => {
  await page.emulateMedia({ colorScheme: "dark" });
  await mockTauri(page, { start: { ok: false } });
  await page.goto("/");
  await openSettings(page);
  await expect(dialog(page).locator(".contrast-warning")).toHaveCount(0);
  await setColor(page, "Text", "#2a2a30");
  await expect(dialog(page).locator(".contrast-warning")).toContainText(/Text auf Hintergrund \d\.\d\d:1/);
  expect(await token(page, "--fg")).toBe("#2a2a30");
});
