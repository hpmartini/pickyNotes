import { contrastRatio, parseHex, type Rgb } from "./contrast";
import { loadColors, type ColorOverrides, type ColorPrefs } from "./settings";

/** The single source of the colour tokens: applied as CSS custom properties on <html>, style.css only references them. */
export interface Palette {
  bg: string; surface: string; fg: string; muted: string; line: string;
  accent: string; accentFg: string; danger: string;
}
export type Appearance = "light" | "dark";

export const PALETTES: Record<Appearance, Palette> = {
  light: { bg: "#ffffff", surface: "#f6f6f8", fg: "#1a1a1a", muted: "#666666", line: "#d8d8d8", accent: "#5b3fd1", accentFg: "#ffffff", danger: "#c0262d" },
  dark: { bg: "#24242b", surface: "#2e2e36", fg: "#f2f2f6", muted: "#b4b4c0", line: "#4a4a55", accent: "#b3a3ff", accentFg: "#16161a", danger: "#ff8f94" },
};

/** WCAG AA for normal text. */
export const AA_TEXT = 4.5;

/** Text pairs that must reach AA: [foreground, background]. */
export const CONTRAST_PAIRS: [keyof Palette, keyof Palette][] = [
  ["fg", "bg"], ["fg", "surface"], ["muted", "bg"], ["muted", "surface"], ["accentFg", "accent"], ["accent", "bg"], ["danger", "bg"],
];

const CSS_VARS: Record<keyof Palette, string> = {
  bg: "--bg", surface: "--surface", fg: "--fg", muted: "--muted", line: "--line", accent: "--accent", accentFg: "--accent-fg", danger: "--danger",
};

const toHex = (c: Rgb) => `#${c.map((v) => Math.round(v).toString(16).padStart(2, "0")).join("")}`;
const mix = (a: string, b: string, t: number): string => {
  const ra = parseHex(a)!, rb = parseHex(b)!;
  return toHex(ra.map((v, i) => v + (rb[i]! - v) * t) as Rgb);
};

/** Palette of one appearance with the user's overrides; surface, line and accent-fg follow from bg, fg and accent. */
export function resolvePalette(appearance: Appearance, o: ColorOverrides): Palette {
  const p = { ...PALETTES[appearance] };
  if (o.fg) p.fg = o.fg;
  if (o.bg) {
    p.bg = o.bg;
    p.surface = mix(o.bg, p.fg, 0.06);
    p.line = mix(o.bg, p.fg, 0.2);
  }
  if (o.accent) {
    p.accent = o.accent;
    p.accentFg = contrastRatio("#ffffff", o.accent) >= contrastRatio("#16161a", o.accent) ? "#ffffff" : "#16161a";
  }
  return p;
}

export interface ContrastIssue { fg: keyof Palette; bg: keyof Palette; ratio: number }

/** Text pairs below AA with their measured ratio. */
export function contrastIssues(p: Palette): ContrastIssue[] {
  return CONTRAST_PAIRS.map(([fg, bg]) => ({ fg, bg, ratio: contrastRatio(p[fg], p[bg]) })).filter((i) => i.ratio < AA_TEXT);
}

export const effectiveAppearance = (mode: ColorPrefs["mode"], systemDark: boolean): Appearance => (mode === "system" ? (systemDark ? "dark" : "light") : mode);

/** Writes the tokens onto the root (inline custom properties beat the stylesheet) plus data-theme for Atomic Editor. */
export function applyColors(prefs: ColorPrefs, root: HTMLElement, systemDark: boolean): Appearance {
  const appearance = effectiveAppearance(prefs.mode, systemDark);
  const palette = resolvePalette(appearance, prefs.overrides[appearance]);
  for (const k of Object.keys(CSS_VARS) as (keyof Palette)[]) root.style.setProperty(CSS_VARS[k], palette[k]);
  root.style.colorScheme = appearance;
  root.setAttribute("data-theme", appearance);
  return appearance;
}

/**
 * Applies the saved colours now and again whenever the OS appearance changes (Atomic Editor is dark by default and
 * switches to light only via data-theme="light"). Call `applyColors(loadColors(), …)` after a settings change.
 */
export function syncTheme(root: HTMLElement = document.documentElement, media: MediaQueryList = window.matchMedia("(prefers-color-scheme: dark)")) {
  const apply = () => void applyColors(loadColors(), root, media.matches);
  apply();
  media.addEventListener("change", apply);
  return () => media.removeEventListener("change", apply);
}
