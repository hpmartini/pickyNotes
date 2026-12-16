import { expect, test } from "@playwright/test";
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, utimesSync, writeFileSync } from "node:fs";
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

const shots = join(import.meta.dirname, "..", "e2e-artifacts", "ac2");
const sidebar = (page: import("@playwright/test").Page) => page.getByRole("complementary", { name: "Notizübersicht" });
const at = (name: string, text: string, minutesAgo: number) => {
  writeFileSync(join(dir, name), text);
  const t = new Date(Date.now() - minutesAgo * 60_000);
  utimesSync(join(dir, name), t, t);
};

// AC-2: the overview lists every file of wiki/Notizen/ (also ones created elsewhere), newest first; a click opens it.
test("AC-2 overview lists outside files newest first, search narrows, click opens", async ({ page }) => {
  for (const f of mdFiles()) rmSync(join(dir, f));
  at("alt.md", "Alte Liste\n- Brot", 60 * 24 * 3);
  at("neu.md", "Neue Idee\nZweite Zeile der Idee", 5);
  await page.goto("/");
  const list = sidebar(page).locator(".note-item .note-title");
  await expect(list.first()).toHaveText("Neue Idee");
  await expect(sidebar(page).getByRole("button", { name: /Alte Liste/ })).toContainText("Brot");

  // created outside PickyNotes while it runs: shows up without a reload (periodic refresh, ≤5 s)
  at("extern.md", "Von außen\nangelegt im Finder", 0);
  await expect(list.first()).toHaveText("Von außen", { timeout: 7000 });
  mkdirSync(shots, { recursive: true });
  await page.screenshot({ path: join(shots, "uebersicht.png") });

  await sidebar(page).getByRole("button", { name: /Von außen/ }).click();
  await expect(page.locator(".cm-content")).toContainText("angelegt im Finder");
  await expect(sidebar(page).getByRole("button", { name: /Von außen/ })).toHaveAttribute("aria-current", "true");
  await expect(page.getByRole("tab", { name: "Von außen" })).toHaveAttribute("aria-selected", "true");

  const search = sidebar(page).getByRole("searchbox", { name: "Notizen durchsuchen" });
  await search.fill("brot");
  await expect(list).toHaveText(["Alte Liste"]);
  await page.screenshot({ path: join(shots, "suche.png") });
  await search.fill("gibtsnicht");
  await expect(sidebar(page)).toContainText("Keine Treffer für „gibtsnicht“");

  // collapsible, and the choice survives a reload
  await page.getByRole("button", { name: "Notizübersicht" }).click();
  await expect(sidebar(page)).toHaveCount(0);
  await page.reload();
  await expect(page.getByRole("button", { name: "Notizübersicht" })).toHaveAttribute("aria-expanded", "false");
  await expect(sidebar(page)).toHaveCount(0);
});

// AC-1 second run: a fresh app (no cached tabs) finds the file from the first run and shows the same content.
test("AC-1 second run with a fresh profile opens the same file with the same content", async ({ browser }) => {
  at("zweiter-lauf.md", "Zweiter Lauf\nInhalt bleibt gleich", 1);
  const before = readFileSync(join(dir, "zweiter-lauf.md"));
  const ctx = await browser.newContext();
  const page = await ctx.newPage();
  await page.goto("/");
  await sidebar(page).getByRole("button", { name: /Zweiter Lauf/ }).click();
  await expect(page.locator(".cm-content")).toContainText("Inhalt bleibt gleich");
  await page.waitForTimeout(1500);
  expect(readFileSync(join(dir, "zweiter-lauf.md")).equals(before)).toBe(true); // opening does not rewrite the file
  await ctx.close();
});

// Opening a file with CRLF line ends and a trailing newline must not rewrite it.
test("AC-2 opening a CRLF file leaves its bytes untouched", async ({ page }) => {
  at("crlf.md", "Windows Notiz\r\nzweite Zeile\r\n", 1);
  const before = readFileSync(join(dir, "crlf.md"));
  await page.goto("/");
  await sidebar(page).getByRole("button", { name: /Windows Notiz/ }).click();
  await expect(page.locator(".cm-content")).toContainText("zweite Zeile");
  await page.waitForTimeout(1500);
  expect(readFileSync(join(dir, "crlf.md")).equals(before)).toBe(true);
});

// AC-2/AC-8 states: loading while the folder answers late, an error with retry when it fails.
test("AC-2 overview shows loading and error states with retry", async ({ page }) => {
  let fail = true;
  await page.route(/\/__picky\/notes$/, async (r) => {
    await new Promise((f) => setTimeout(f, 600));
    return fail ? r.fulfill({ status: 500, body: "Platte nicht lesbar" }) : r.continue();
  });
  await page.goto("/");
  await expect(sidebar(page)).toContainText("Notizen werden geladen");
  mkdirSync(shots, { recursive: true });
  await page.screenshot({ path: join(shots, "laden.png") });
  await expect(sidebar(page).getByRole("alert")).toContainText("Platte nicht lesbar");
  await page.screenshot({ path: join(shots, "fehler.png") });
  fail = false;
  await sidebar(page).getByRole("button", { name: "Erneut versuchen" }).click();
  await expect(sidebar(page).locator(".note-item").first()).toBeVisible();
  await expect(sidebar(page).getByRole("alert")).toHaveCount(0);
});

// Narrow window: the overview overlays the editor and closes after a pick.
test("AC-2 narrow window shows the overview as an overlay that closes after a pick", async ({ page }) => {
  await page.setViewportSize({ width: 480, height: 640 });
  at("schmal.md", "Schmale Ansicht\nim kleinen Fenster", 0);
  await page.goto("/");
  await expect(sidebar(page).locator(".note-item").first()).toBeVisible();
  mkdirSync(shots, { recursive: true });
  await page.screenshot({ path: join(shots, "schmal.png") });
  await sidebar(page).getByRole("button", { name: /Schmale Ansicht/ }).click();
  await expect(page.locator(".cm-content")).toContainText("im kleinen Fenster");
  await expect(sidebar(page)).toHaveCount(0);
});

// AC-6 check on the new surface: the overview in dark mode.
test("AC-2 overview in dark mode", async ({ page }) => {
  await page.emulateMedia({ colorScheme: "dark" });
  await page.goto("/");
  await sidebar(page).getByRole("button", { name: /Neue Idee/ }).click();
  await expect(sidebar(page).getByRole("button", { name: /Neue Idee/ })).toHaveAttribute("aria-current", "true");
  await page.screenshot({ path: join(shots, "uebersicht-dark.png") });
});

const askDialog = (page: import("@playwright/test").Page) => page.getByRole("dialog", { name: "Ungespeicherte Änderungen" });
const closeTab = (page: import("@playwright/test").Page, title: string) => page.locator(".tab", { hasText: title }).getByRole("button", { name: "Notiz schließen" });

// AC-7: closing a note whose text is not in its file yet asks first (Abbrechen / Verwerfen / Speichern), via × and the shortcut.
// A one-line note waits 1.2 s for its file name, so the close below reliably happens before the first write.
test("AC-7 closing with unsaved changes asks: cancel keeps, discard drops, save writes", async ({ page }) => {
  for (const f of mdFiles()) rmSync(join(dir, f));
  await page.goto("/");
  await page.getByRole("button", { name: "Neue Notiz" }).click();
  await page.locator(".cm-content").click();
  await page.keyboard.type("Verwerfen Probe", { delay: 5 });
  await closeTab(page, "Verwerfen Probe").click();
  await expect(askDialog(page)).toBeVisible();
  await expect(askDialog(page)).toContainText("Verwerfen Probe");
  mkdirSync(join(import.meta.dirname, "..", "e2e-artifacts", "ac7"), { recursive: true });
  await page.screenshot({ path: join(import.meta.dirname, "..", "e2e-artifacts", "ac7", "nachfrage.png") });
  await askDialog(page).getByRole("button", { name: "Abbrechen" }).click();
  await expect(askDialog(page)).toHaveCount(0);
  await expect(page.getByRole("tab", { name: "Verwerfen Probe" })).toBeVisible();

  await expect.poll(() => read("verwerfen-probe.md"), { timeout: 3000, intervals: [100] }).toBe("Verwerfen Probe"); // kept, so it is saved as usual

  // Verwerfen on a note that never reached a file: tab gone, no file appears later
  await page.getByRole("button", { name: "Neue Notiz" }).click();
  await page.locator(".cm-content").click();
  await page.keyboard.type("Weg Probe", { delay: 5 });
  await closeTab(page, "Weg Probe").click();
  await askDialog(page).getByRole("button", { name: "Verwerfen" }).click();
  await expect(page.getByRole("tab", { name: "Weg Probe" })).toHaveCount(0);
  await page.waitForTimeout(2000);
  expect(read("weg-probe.md")).toBeNull();

  // shortcut (Cmd+W) asks too; Speichern writes the file, then closes
  await page.getByRole("button", { name: "Neue Notiz" }).click();
  await page.locator(".cm-content").click();
  await page.keyboard.type("Sichern Probe", { delay: 5 });
  await page.keyboard.press("Meta+w");
  await askDialog(page).getByRole("button", { name: "Speichern" }).click();
  await expect(page.getByRole("tab", { name: "Sichern Probe" })).toHaveCount(0);
  expect(read("sichern-probe.md")).toBe("Sichern Probe");
});

// AC-7 other half: a note whose file is up to date closes without a question.
test("AC-7 closing without unsaved changes does not ask", async ({ page }) => {
  at("unveraendert.md", "Unverändert\nnur gelesen", 1);
  await page.goto("/");
  await page.getByRole("button", { name: "Neue Notiz" }).click();
  await page.locator(".cm-content").click();
  await page.keyboard.type("Gespeichert Probe\nfertig", { delay: 5 });
  await expect.poll(() => read("gespeichert-probe.md"), { timeout: 2000, intervals: [100] }).toBe("Gespeichert Probe\nfertig");
  await page.keyboard.press("Meta+w");
  await expect(page.getByRole("tab", { name: "Gespeichert Probe" })).toHaveCount(0);
  await expect(askDialog(page)).toHaveCount(0);

  await sidebar(page).getByRole("button", { name: /Unverändert/ }).click(); // opened from its file: nothing unsaved
  await expect(page.locator(".cm-content")).toContainText("nur gelesen");
  await closeTab(page, "Unverändert").click();
  await expect(page.getByRole("tab", { name: "Unverändert" })).toHaveCount(0);
  await expect(askDialog(page)).toHaveCount(0);
});

// Review round 1 blocker: an outside change of an open note must not be overwritten by the next keystroke.
test("AC-1 an open note without unsaved changes takes an outside change, typing then keeps both", async ({ page }) => {
  at("plan.md", "Plan\nalt", 1);
  await page.goto("/");
  await sidebar(page).getByRole("button", { name: /Plan/ }).click();
  await expect(page.locator(".cm-content")).toContainText("alt");
  writeFileSync(join(dir, "plan.md"), "Plan\nalt\nEXTERN WICHTIG");
  await expect(page.locator(".cm-content")).toContainText("EXTERN WICHTIG", { timeout: 7000 }); // periodic refresh, ≤5 s
  await sidebar(page).getByRole("button", { name: /Plan/ }).click();
  await page.locator(".cm-content").click();
  await page.keyboard.press("Meta+ArrowDown");
  await page.keyboard.type("x");
  await expect.poll(() => read("plan.md"), { timeout: 2000, intervals: [100] }).toBe("Plan\nalt\nEXTERN WICHTIGx");
  expect(mdFiles().filter((f) => f.startsWith("plan"))).toEqual(["plan.md"]);
});

// A tab with unsaved text whose file changes outside: the file keeps the outside change, the tab's text goes to -2.
test("AC-1 conflict: outside change and unsaved text both end up on disk", async ({ page }) => {
  at("konflikt.md", "Konflikt\nalt", 1);
  await page.goto("/");
  await sidebar(page).getByRole("button", { name: /Konflikt/ }).click();
  await expect(page.locator(".cm-content")).toContainText("alt");
  // the outside edit lands right before the app checks the file (between keystroke and write)
  await page.route("**/__picky/notes/konflikt.md", async (r) => {
    if (r.request().method() === "GET") writeFileSync(join(dir, "konflikt.md"), "Konflikt\nalt\nvon außen");
    await r.continue();
  });
  await page.locator(".cm-content").click();
  await page.keyboard.press("Meta+ArrowDown");
  await page.keyboard.type(" lokal", { delay: 5 });
  await expect.poll(() => read("konflikt-2.md"), { timeout: 3000, intervals: [100] }).toBe("Konflikt\nalt lokal");
  expect(read("konflikt.md")).toBe("Konflikt\nalt\nvon außen");
  await expect(sidebar(page).getByRole("status")).toContainText("konflikt-2.md");
  mkdirSync(shots, { recursive: true });
  await page.screenshot({ path: join(shots, "konflikt.png") });
  // the tab now belongs to the copy: further typing goes there
  await page.keyboard.type("!");
  await expect.poll(() => read("konflikt-2.md"), { timeout: 2000, intervals: [100] }).toBe("Konflikt\nalt lokal!");
  expect(read("konflikt.md")).toBe("Konflikt\nalt\nvon außen");
});

// Review round 2 blocker: text typed but not yet written when the app goes away is not dropped by the next start.
// Writes are aborted until after the restart (no flush gets through), then the start must write the tab's text.
const restartUnsaved = async (page: import("@playwright/test").Page, name: string, title: string, outside?: string) => {
  at(name, `${title}\nalt`, 1);
  await page.goto("/");
  await sidebar(page).getByRole("button", { name: new RegExp(title) }).click();
  await expect(page.locator(".cm-content")).toContainText("alt");
  const writes = /\/__picky\/notes(\/|\?|$)/;
  const block = (r: import("@playwright/test").Route) => (r.request().method() === "GET" ? r.continue() : r.abort());
  await page.route(writes, block);
  await page.locator(".cm-content").click();
  await page.keyboard.press("Meta+ArrowDown");
  await page.keyboard.type(" LOKAL", { delay: 5 });
  await expect.poll(() => page.evaluate(() => localStorage.getItem("picky.notes") ?? ""), { timeout: 2000 }).toContain("alt LOKAL");
  if (outside !== undefined) writeFileSync(join(dir, name), outside);
  const startRead = page.waitForResponse((r) => r.url().endsWith(`/__picky/notes/${name}`) && r.request().method() === "GET");
  await page.reload();
  await startRead;
  await page.unroute(writes, block);
};

test("AC-1 restart keeps unsaved text and writes it when the file did not change", async ({ page }) => {
  await restartUnsaved(page, "neustart.md", "Neustart");
  await expect(page.locator(".cm-content")).toContainText("alt LOKAL");
  await expect.poll(() => read("neustart.md"), { timeout: 6000, intervals: [200] }).toBe("Neustart\nalt LOKAL");
  expect(mdFiles().filter((f) => f.startsWith("neustart"))).toEqual(["neustart.md"]);
});

test("AC-1 restart with unsaved text and a file changed meanwhile keeps both", async ({ page }) => {
  await restartUnsaved(page, "wechsel.md", "Wechsel", "Wechsel\nalt\nEXTERN");
  await expect.poll(() => read("wechsel-2.md"), { timeout: 6000, intervals: [200] }).toBe("Wechsel\nalt LOKAL");
  expect(read("wechsel.md")).toBe("Wechsel\nalt\nEXTERN");
  await expect(sidebar(page).getByRole("status")).toContainText("wechsel-2.md");
});
