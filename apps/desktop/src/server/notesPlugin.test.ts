import { createServer, type Server } from "node:http";
import { mkdtemp, readdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { notesDir } from "./notesFs";
import { MAX_BODY, notesMiddleware } from "./notesPlugin";

let vault: string;
let server: Server;
let base: string;

beforeEach(async () => {
  vault = await mkdtemp(join(tmpdir(), "pn-plugin-"));
  const mw = notesMiddleware(vault);
  server = createServer((req, res) => mw(req, res, () => { res.statusCode = 404; res.end(); }));
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const addr = server.address();
  if (!addr || typeof addr === "string") throw new Error("no port");
  base = `http://127.0.0.1:${addr.port}/__picky/notes`;
});
afterEach(() => new Promise<void>((r) => server.close(() => r())));

describe("notes dev endpoint", () => {
  it("serves same-origin requests", async () => {
    const res = await fetch(`${base}?base=a`, { method: "POST", body: "x", headers: { origin: new URL(base).origin } });
    expect(res.status).toBe(201);
    expect(await res.text()).toBe("a.md");
  });

  it("rejects a request from a foreign origin and writes nothing", async () => {
    const res = await fetch(`${base}?base=a`, { method: "POST", body: "x", headers: { origin: "http://evil.example" } });
    expect(res.status).toBe(403);
    await expect(readdir(notesDir(vault))).rejects.toThrow();
  });

  it("rejects a body over the limit with 413", async () => {
    const res = await fetch(`${base}?base=a`, { method: "POST", body: "x".repeat(MAX_BODY + 1) });
    expect(res.status).toBe(413);
  });

  it("rejects names with a path in them", async () => {
    for (const n of ["..%2Fx.md", "a%2Fb.md", ".hidden.md", "x.txt"]) {
      expect((await fetch(`${base}/${n}`)).status, n).toBe(400);
    }
    expect((await fetch(`${base}?base=..%2Fx`, { method: "POST", body: "x" })).status).toBe(500);
  });
});
