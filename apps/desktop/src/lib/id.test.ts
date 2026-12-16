import { afterEach, describe, expect, it, vi } from "vitest";
import { newId } from "./id";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

describe("newId", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("returns a v4 uuid", () => {
    expect(newId()).toMatch(UUID);
  });

  it("works where randomUUID is missing (plain-http preview is not a secure context)", () => {
    const real = globalThis.crypto;
    vi.stubGlobal("crypto", { getRandomValues: (a: Uint8Array) => real.getRandomValues(a) });
    const a = newId();
    expect(a).toMatch(UUID);
    expect(newId()).not.toBe(a);
  });
});
