import { expect, test } from "@playwright/test";
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { TEST_VAULT } from "../playwright.wiki.config";

const dir = join(TEST_VAULT, "wiki", "Notizen");
const mdFiles = () => (existsSync(dir) ? readdirSync(dir).filter((f) => f.endsWith(".md")) : []);

test.beforeAll(() => {
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(dir, { recursive: true });
});

// AC-1: typing alone (no save click) puts the note into wiki/Notizen/<slug>.md within 2 s; a restart shows the file's content.
test("AC-1 note lands in wiki/Notizen/<slug>.md within 2 s and survives a restart", async ({ page }) => {
  await page.goto("/");
  await page.locator(".cm-content").click();
  await page.keyboard.type("Einkauf Woche\nMilch und Brot", { delay: 10 });
  const typed = Date.now();
  await expect.poll(() => mdFiles(), { timeout: 2000, intervals: [100] }).toEqual(["einkauf-woche.md"]);
  await expect.poll(() => readFileSync(join(dir, "einkauf-woche.md"), "utf8"), { timeout: 2000 - (Date.now() - typed), intervals: [100] }).toBe("Einkauf Woche\nMilch und Brot");

  // a change goes into the same file, not a new one
  await page.keyboard.type(" und Käse", { delay: 10 });
  await expect.poll(() => readFileSync(join(dir, "einkauf-woche.md"), "utf8"), { timeout: 2000, intervals: [100] }).toBe("Einkauf Woche\nMilch und Brot und Käse");
  expect(mdFiles()).toEqual(["einkauf-woche.md"]);

  // restart: same content; then an outside edit of the file wins over the cached tab
  await page.reload();
  await expect(page.locator(".cm-content")).toContainText("Milch und Brot und Käse");
  writeFileSync(join(dir, "einkauf-woche.md"), "Einkauf Woche\nextern geändert");
  await page.reload();
  await expect(page.locator(".cm-content")).toContainText("extern geändert");
  expect(mdFiles()).toEqual(["einkauf-woche.md"]);
});

// AC-1 slug collision: a second note with the same first line gets -2, the first file stays untouched.
test("AC-1 same title gets -2", async ({ page }) => {
  await page.goto("/");
  await page.getByRole("button", { name: "Neue Notiz" }).click();
  await page.locator(".cm-content").click();
  await page.keyboard.type("Einkauf Woche\nzweite", { delay: 10 });
  await expect.poll(() => mdFiles().sort(), { timeout: 2000, intervals: [100] }).toEqual(["einkauf-woche-2.md", "einkauf-woche.md"]);
  expect(readFileSync(join(dir, "einkauf-woche.md"), "utf8")).toBe("Einkauf Woche\nextern geändert");
});
