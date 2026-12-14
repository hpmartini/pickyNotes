import { describe, expect, it } from "vitest";
import { contrastRatio, parseHex, relativeLuminance } from "./contrast";

describe("contrast (WCAG 2.x)", () => {
  it("parses #rgb and #rrggbb, rejects the rest", () => {
    expect(parseHex("#fff")).toEqual([255, 255, 255]);
    expect(parseHex("#5B3FD1")).toEqual([91, 63, 209]);
    for (const bad of ["fff", "#ffff", "#gggggg", "", "red"]) expect(parseHex(bad)).toBeNull();
  });
  it("relative luminance of black and white", () => {
    expect(relativeLuminance([0, 0, 0])).toBe(0);
    expect(relativeLuminance([255, 255, 255])).toBeCloseTo(1, 10);
  });
  it("matches known ratios", () => {
    expect(contrastRatio("#000", "#fff")).toBeCloseTo(21, 5);
    expect(contrastRatio("#fff", "#000")).toBeCloseTo(21, 5);
    expect(contrastRatio("#777", "#fff")).toBeCloseTo(4.48, 2);
    expect(contrastRatio("#767676", "#fff")).toBeCloseTo(4.54, 2);
    expect(contrastRatio("#abc", "#abc")).toBe(1);
  });
  it("is NaN for an invalid colour", () => {
    expect(contrastRatio("nope", "#fff")).toBeNaN();
  });
});
