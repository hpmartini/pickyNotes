import { expect, test } from "@playwright/test";
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { TEST_VAULT } from "../playwright.wiki.config";

const dir = join(TEST_VAULT, "wiki", "Notizen");
/** File text, or null while it does not exist yet (expect.poll stops at a throw). */
const read = (name: string) => (existsSync(join(dir, name)) ? readFileSync(join(dir, name), "utf8") : null);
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
  const startRead = page.waitForResponse("**/__picky/notes/einkauf-woche.md");
  await page.reload();
  await expect(page.locator(".cm-content")).toContainText("Milch und Brot und Käse");
  await startRead; // the start-up read of the file is done, so the outside edit below is only seen by the next start
  writeFileSync(join(dir, "einkauf-woche.md"), "Einkauf Woche\nextern geändert");
  // the file answers late, so the editor has already mounted the cached text and must take the file's text afterwards
  let held = 0;
  await page.route("**/__picky/notes/einkauf-woche.md", async (r) => (held++, await new Promise((f) => setTimeout(f, 800)), r.continue()));
  await page.reload();
  await expect(page.locator(".cm-content")).toContainText("Milch und Brot und Käse"); // cached text is on screen first
  await expect(page.locator(".cm-content")).toContainText("extern geändert");
  expect(held).toBe(1);
  expect(mdFiles()).toEqual(["einkauf-woche.md"]);
});

// AC-1 slug collision: a second note with the same first line gets -2, the first file stays untouched.
test("AC-1 same title gets -2", async ({ page }) => {
  writeFileSync(join(dir, "doppelt.md"), "Doppelt\nerste");
  await page.goto("/");
  await page.getByRole("button", { name: "Neue Notiz" }).click();
  await page.locator(".cm-content").click();
  await page.keyboard.type("Doppelt\nzweite", { delay: 10 });
  await expect.poll(() => read("doppelt-2.md"), { timeout: 2000, intervals: [100] }).toBe("Doppelt\nzweite");
  expect(readFileSync(join(dir, "doppelt.md"), "utf8")).toBe("Doppelt\nerste");
});

// A thinking pause mid-title must not name the file after the half-typed word.
test("AC-1 a pause while typing the title does not freeze a partial file name", async ({ page }) => {
  await page.goto("/");
  await page.getByRole("button", { name: "Neue Notiz" }).click();
  await page.locator(".cm-content").click();
  await page.keyboard.type("Pau", { delay: 10 });
  await page.waitForTimeout(700);
  await page.keyboard.type("senbrot\nmit Butter", { delay: 10 });
  await expect.poll(() => existsSync(join(dir, "pausenbrot.md")), { timeout: 2000, intervals: [100] }).toBe(true);
  expect(existsSync(join(dir, "pau.md"))).toBe(false);
});
