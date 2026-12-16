import { expect, test } from "@playwright/test";
import { readFileSync } from "node:fs";
import { mockTauri } from "./helpers";

const NOTE = "# Einkauf für Sonntag\n\n- Milch\n- Brot\n\nText mit **fett**.";

async function typeNote(page: import("@playwright/test").Page) {
  await page.goto("/");
  await page.locator(".cm-content").click();
  await page.keyboard.insertText(NOTE);
}

test.describe("Export (web)", () => {
  test("Markdown wird als Download mit Slug-Namen gespeichert", async ({ page }) => {
    await typeNote(page);
    await page.getByRole("button", { name: "Exportieren" }).click();
    const [download] = await Promise.all([page.waitForEvent("download"), page.getByRole("button", { name: "Markdown (.md)" }).click()]);
    expect(download.suggestedFilename()).toBe("einkauf-fuer-sonntag.md");
    const path = test.info().outputPath("note.md");
    await download.saveAs(path);
    expect(readFileSync(path, "utf8")).toBe(`${NOTE}\n`);
    await expect(page.getByRole("dialog")).toHaveCount(0);
    await expect(page.getByRole("status")).toContainText("Exportiert: einkauf-fuer-sonntag.md");
  });

  test("HTML ist eine eigenständige Datei mit Inline-CSS", async ({ page }) => {
    await typeNote(page);
    await page.getByRole("button", { name: "Exportieren" }).click();
    const [download] = await Promise.all([page.waitForEvent("download"), page.getByRole("button", { name: "HTML (.html)" }).click()]);
    expect(download.suggestedFilename()).toBe("einkauf-fuer-sonntag.html");
    const path = test.info().outputPath("note.html");
    await download.saveAs(path);
    const html = readFileSync(path, "utf8");
    expect(html).toContain("<!doctype html>");
    expect(html).toContain("<style>");
    expect(html).toContain("<h1>Einkauf für Sonntag</h1>");
    expect(html).toContain("<li>Milch</li>");
    expect(html).toContain("<strong>fett</strong>");
    expect(html).not.toMatch(/<link |<script/);
  });

  test("Speichern unter schreibt über showSaveFilePicker in die gewählte Datei", async ({ page }) => {
    await page.addInitScript(() => {
      const w = window as unknown as { __saved: { name: string; data: string; closed: boolean }; showSaveFilePicker: (o: unknown) => Promise<unknown> };
      w.__saved = { name: "", data: "", closed: false };
      w.showSaveFilePicker = async () => ({
        name: "gewaehlt.html",
        createWritable: async () => ({ write: async (d: string) => void (w.__saved.data += d), close: async () => void (w.__saved.closed = true) }),
      });
    });
    await typeNote(page);
    await page.getByRole("button", { name: "Exportieren" }).click();
    await page.getByRole("button", { name: "Speichern unter…" }).click();
    await expect(page.getByRole("status")).toContainText("Exportiert: gewaehlt.html");
    const saved = await page.evaluate(() => (window as unknown as { __saved: { data: string; closed: boolean } }).__saved);
    expect(saved.closed).toBe(true);
    expect(saved.data).toContain("<h1>Einkauf für Sonntag</h1>");
  });

  test("Abbrechen im Speichern-Dialog schreibt nichts und meldet nichts", async ({ page }) => {
    await page.addInitScript(() => {
      (window as unknown as { showSaveFilePicker: () => Promise<never> }).showSaveFilePicker = () => Promise.reject(new DOMException("x", "AbortError"));
    });
    await typeNote(page);
    await page.getByRole("button", { name: "Exportieren" }).click();
    await page.getByRole("button", { name: "Speichern unter…" }).click();
    await expect(page.getByRole("dialog")).toHaveCount(0);
    await expect(page.getByRole("status")).not.toContainText("Exportiert");
  });

  test("ohne Text ist Exportieren gesperrt", async ({ page }) => {
    await page.goto("/");
    await expect(page.getByRole("button", { name: "Exportieren" })).toBeDisabled();
  });
});

test("Tauri: Speichern-Dialog liefert den Pfad, Rust export_write bekommt genau ihn", async ({ page }) => {
  await mockTauri(page, { start: { ok: true } });
  await page.addInitScript(() => {
    const w = window as unknown as { __TAURI_INTERNALS__: { invoke: (c: string, a: unknown) => Promise<unknown> } };
    const orig = w.__TAURI_INTERNALS__.invoke;
    w.__TAURI_INTERNALS__.invoke = async (cmd, args) => {
      if (cmd === "plugin:dialog|save") return "/tmp/gewaehlt.html";
      return orig(cmd, args);
    };
  });
  await typeNote(page);
  await page.getByRole("button", { name: "Exportieren" }).click();
  await page.getByRole("button", { name: "Speichern unter…" }).click();
  await expect(page.getByRole("status")).toContainText("Exportiert: gewaehlt.html");
  const call = await page.evaluate(() => (window as unknown as { __calls: [string, { path?: string; text?: string }][] }).__calls.find(([c]) => c === "export_write"));
  expect(call?.[1].path).toBe("/tmp/gewaehlt.html");
  expect(call?.[1].text).toContain("<h1>Einkauf für Sonntag</h1>");
});
