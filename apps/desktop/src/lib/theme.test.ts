import { describe, expect, it } from "vitest";
import { contrastRatio } from "./contrast";
import { AA_TEXT, applyColors, contrastIssues, CONTRAST_PAIRS, PALETTES, resolvePalette, syncTheme } from "./theme";
import { DEFAULT_COLORS } from "./settings";

/** Minimal MediaQueryList whose `matches` the test flips like an OS appearance change. */
function fakeMedia(matches: boolean) {
  const listeners = new Set<() => void>();
  return {
    mq: { matches, addEventListener: (_: string, l: () => void) => listeners.add(l), removeEventListener: (_: string, l: () => void) => listeners.delete(l) } as unknown as MediaQueryList,
    set(v: boolean) {
      (this.mq as { matches: boolean }).matches = v;
      listeners.forEach((l) => l());
    },
    listeners,
  };
}

describe("syncTheme", () => {
  it("sets data-theme from the OS and follows changes until stopped", () => {
    const root = document.createElement("html");
    const media = fakeMedia(false);
    const stop = syncTheme(root, media.mq);
    expect(root.dataset.theme).toBe("light");
    media.set(true);
    expect(root.dataset.theme).toBe("dark");
    media.set(false);
    expect(root.dataset.theme).toBe("light");
    stop();
    expect(media.listeners.size).toBe(0);
  });
});

describe("default palettes", () => {
  for (const mode of ["light", "dark"] as const)
    for (const [fg, bg] of CONTRAST_PAIRS)
      it(`${mode}: ${fg} on ${bg} is at least AA (4.5:1)`, () => {
        expect(contrastRatio(PALETTES[mode][fg], PALETTES[mode][bg])).toBeGreaterThanOrEqual(AA_TEXT);
      });
  it("dark surfaces are lighter than the old #16161a / #1f1f25", () => {
    expect(PALETTES.dark.bg).not.toBe("#16161a");
    expect(PALETTES.dark.bg > "#16161a").toBe(true);
    expect(PALETTES.dark.surface > "#1f1f25").toBe(true);
  });
  it("defaults have no contrast issues", () => {
    expect(contrastIssues(PALETTES.light)).toEqual([]);
    expect(contrastIssues(PALETTES.dark)).toEqual([]);
  });
});

describe("resolvePalette", () => {
  it("returns the default without overrides", () => {
    expect(resolvePalette("dark", {})).toEqual(PALETTES.dark);
  });
  it("an accent override picks a readable accent-fg", () => {
    const p = resolvePalette("dark", { accent: "#ffff00" });
    expect(p.accent).toBe("#ffff00");
    expect(contrastRatio(p.accentFg, p.accent)).toBeGreaterThanOrEqual(AA_TEXT);
    const q = resolvePalette("light", { accent: "#000080" });
    expect(contrastRatio(q.accentFg, q.accent)).toBeGreaterThanOrEqual(AA_TEXT);
  });
  it("a background override derives surface and line from it", () => {
    const p = resolvePalette("dark", { bg: "#303040" });
    expect(p.bg).toBe("#303040");
    expect(p.surface).not.toBe(PALETTES.dark.surface);
  });
  it("reports the measured ratio for poor choices and does not block", () => {
    const issues = contrastIssues(resolvePalette("light", { accent: "#ffff99" }));
    const a = issues.find((i) => i.fg === "accent" && i.bg === "bg");
    expect(a?.ratio).toBeLessThan(AA_TEXT);
    expect(a?.ratio).toBeCloseTo(contrastRatio("#ffff99", "#ffffff"), 5);
  });
});

describe("applyColors", () => {
  it("writes the palette as custom properties, colour-scheme and data-theme", () => {
    const root = document.createElement("html");
    applyColors({ ...DEFAULT_COLORS, mode: "dark" }, root, false);
    expect(root.style.getPropertyValue("--bg")).toBe(PALETTES.dark.bg);
    expect(root.style.getPropertyValue("--accent-fg")).toBe(PALETTES.dark.accentFg);
    expect(root.dataset.theme).toBe("dark");
    applyColors({ ...DEFAULT_COLORS, mode: "system", overrides: { light: { accent: "#123456" }, dark: {} } }, root, false);
    expect(root.style.getPropertyValue("--accent")).toBe("#123456");
    expect(root.dataset.theme).toBe("light");
    applyColors({ ...DEFAULT_COLORS, mode: "system" }, root, true);
    expect(root.dataset.theme).toBe("dark");
  });
});
