import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Note } from "./notes";
import { createWikiSync, entryDate, overview, slugify, type NotesStore, type WikiEntry } from "./wiki";

describe("slugify", () => {
  it("builds the file slug from the first line", () => {
    expect(slugify("# Einkauf für Sonntag\nMilch")).toBe("einkauf-fuer-sonntag");
    expect(slugify("Größe & Maße!")).toBe("groesse-masse");
    expect(slugify("   \n\n")).toBe("neue-notiz");
    expect(slugify("x".repeat(80))).toHaveLength(40);
  });
});

function memoryStore() {
  const files = new Map<string, string>();
  const calls: string[] = [];
  const store: NotesStore = {
    list: async () => [...files].map(([name, text]) => ({ name, mtime: 0, head: text })),
    read: async (name) => {
      const t = files.get(name);
      if (t === undefined) throw new Error(`404 ${name}`);
      return t;
    },
    write: async (name, text) => {
      calls.push(`write ${name}`);
      files.set(name, text);
    },
    create: async (base, text) => {
      let name = `${base}.md`;
      for (let i = 2; files.has(name); i++) name = `${base}-${i}.md`;
      calls.push(`create ${name}`);
      files.set(name, text);
      return name;
    },
  };
  return { store, files, calls };
}

describe("wiki sync", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());
  const note = (id: string, text: string, file?: string): Note => ({ id, text, ...(file ? { file } : {}) });

  it("creates the file once after the debounce, then writes to the same name even when the title changes", async () => {
    const { store, files, calls } = memoryStore();
    const onFile = vi.fn();
    const sync = createWikiSync(store, { onFile, delayMs: 400 });
    sync.update([note("a", "Einkauf")]);
    sync.update([note("a", "Einkauf\nMilch")]);
    expect(calls).toEqual([]);
    await vi.advanceTimersByTimeAsync(400);
    expect(calls).toEqual(["create einkauf.md"]);
    expect(onFile).toHaveBeenCalledWith("a", "einkauf.md");
    sync.update([note("a", "Ganz anders\nMilch")]);
    await vi.advanceTimersByTimeAsync(400);
    expect(calls).toEqual(["create einkauf.md", "write einkauf.md"]);
    expect(files.get("einkauf.md")).toBe("Ganz anders\nMilch");
  });

  it("writes within 2 s while typing goes on without a pause (the debounce has a maximum wait)", async () => {
    const { store, files } = memoryStore();
    files.set("plan.md", "Plan");
    const sync = createWikiSync(store, { onFile: vi.fn() });
    sync.known("a", "plan.md", "Plan");
    let text = "Plan";
    for (let t = 0; t < 2000; t += 200) {
      text += "x";
      sync.update([note("a", text, "plan.md")]);
      await vi.advanceTimersByTimeAsync(200);
    }
    expect(files.get("plan.md")).not.toBe("Plan");
    expect(text.startsWith(files.get("plan.md")!)).toBe(true);
  });

  it("waits for the first line before it names the file: a pause mid-title does not freeze a partial slug", async () => {
    const { store, calls } = memoryStore();
    const sync = createWikiSync(store, { onFile: () => {}, delayMs: 400, createDelayMs: 1200 });
    sync.update([note("a", "Ein")]);
    await vi.advanceTimersByTimeAsync(600); // thinking pause
    expect(calls).toEqual([]);
    sync.update([note("a", "Einkauf\nMilch")]); // first line finished
    await vi.advanceTimersByTimeAsync(400);
    expect(calls).toEqual(["create einkauf.md"]);
    // a one-line note is created after the longer idle time, and flush (hide, close) never waits
    sync.update([note("a", "Einkauf\nMilch"), note("b", "Kurz")]);
    await vi.advanceTimersByTimeAsync(400);
    expect(calls).toEqual(["create einkauf.md"]);
    await vi.advanceTimersByTimeAsync(800);
    expect(calls).toEqual(["create einkauf.md", "create kurz.md"]);
    sync.update([note("a", "Einkauf\nMilch"), note("b", "Kurz"), note("c", "Halb")]);
    await sync.flush();
    expect(calls).toEqual(["create einkauf.md", "create kurz.md", "create halb.md"]);
  });

  it("does not create a file for an empty note", async () => {
    const { store, calls } = memoryStore();
    const sync = createWikiSync(store, { onFile: () => {} });
    sync.update([note("a", "  \n")]);
    await vi.advanceTimersByTimeAsync(1000);
    expect(calls).toEqual([]);
    expect(sync.dirty("a")).toBe(false);
  });

  it("a note loaded from its file is clean and not written back", async () => {
    const { store, calls } = memoryStore();
    const sync = createWikiSync(store, { onFile: () => {} });
    sync.known("a", "x.md", "Text");
    sync.update([note("a", "Text", "x.md")]);
    await vi.advanceTimersByTimeAsync(1000);
    expect(calls).toEqual([]);
    expect(sync.dirty("a")).toBe(false);
  });

  it("is dirty from the keystroke until the write succeeded", async () => {
    const { store } = memoryStore();
    const sync = createWikiSync(store, { onFile: () => {} });
    sync.known("a", "x.md", "alt");
    sync.update([note("a", "neu", "x.md")]);
    expect(sync.dirty("a")).toBe(true);
    await sync.flush();
    expect(sync.dirty("a")).toBe(false);
  });

  it("a failed write stays dirty and is retried by the next flush", async () => {
    const { store, files } = memoryStore();
    const write = store.write;
    let fail = true;
    store.write = async (n, t) => (fail ? Promise.reject(new Error("disk")) : write(n, t));
    const onError = vi.fn();
    const sync = createWikiSync(store, { onFile: () => {}, onError });
    files.set("x.md", "alt");
    sync.known("a", "x.md", "alt");
    sync.update([note("a", "neu", "x.md")]);
    await sync.flush();
    expect(onError).toHaveBeenCalled();
    expect(sync.dirty("a")).toBe(true);
    fail = false;
    await sync.flush();
    expect(files.get("x.md")).toBe("neu");
    expect(sync.dirty("a")).toBe(false);
  });

  it("a closed note with pending text is still written, unless it was forgotten (discarded)", async () => {
    const { store, files } = memoryStore();
    const sync = createWikiSync(store, { onFile: () => {} });
    files.set("a.md", "");
    sync.known("a", "a.md", "");
    sync.known("b", "b.md", "");
    sync.update([note("a", "A", "a.md"), note("b", "B", "b.md")]);
    sync.forget("b");
    sync.update([]);
    await sync.flush();
    expect(files.get("a.md")).toBe("A");
    expect(files.has("b.md")).toBe(false);
  });

  it("text typed while a create is in flight goes to the created file, not to a second one", async () => {
    const { store, files, calls } = memoryStore();
    const create = store.create;
    let release!: () => void;
    store.create = (b, t) => new Promise((r) => (release = () => r(create(b, t))));
    const sync = createWikiSync(store, { onFile: () => {} });
    sync.update([note("a", "Eins")]);
    const done = sync.flush();
    sync.update([note("a", "Eins zwei")]);
    release();
    await done;
    await sync.flush();
    expect(calls).toEqual(["create eins.md", "write eins.md"]);
    expect(files.get("eins.md")).toBe("Eins zwei");
  });

  it("never overwrites a file changed outside: the local text goes to a new file, the outside change stays", async () => {
    const { store, files, calls } = memoryStore();
    const onFile = vi.fn();
    const onConflict = vi.fn();
    const sync = createWikiSync(store, { onFile, onConflict });
    files.set("plan.md", "Plan\nalt");
    sync.known("a", "plan.md", "Plan\nalt");
    files.set("plan.md", "Plan\nalt\nEXTERN WICHTIG"); // edited in another editor
    sync.update([note("a", "Plan\naltx", "plan.md")]);
    await sync.flush();
    expect(files.get("plan.md")).toBe("Plan\nalt\nEXTERN WICHTIG");
    expect(files.get("plan-2.md")).toBe("Plan\naltx");
    expect(calls).toEqual(["create plan-2.md"]);
    expect(onFile).toHaveBeenCalledWith("a", "plan-2.md");
    expect(onConflict).toHaveBeenCalledWith("plan.md", "plan-2.md");
    expect(sync.dirty("a")).toBe(false);
    sync.update([note("a", "Plan\naltxy", "plan-2.md")]);
    await sync.flush();
    expect(files.get("plan-2.md")).toBe("Plan\naltxy");
    expect(files.get("plan.md")).toBe("Plan\nalt\nEXTERN WICHTIG");
  });

  it("writes when the file still holds what was last saved or already holds the new text", async () => {
    const { store, files, calls } = memoryStore();
    const sync = createWikiSync(store, { onFile: () => {} });
    files.set("a.md", "A");
    files.set("b.md", "B neu");
    sync.known("a", "a.md", "A");
    sync.known("b", "b.md", "B");
    sync.update([note("a", "A neu", "a.md"), note("b", "B neu", "b.md")]);
    await sync.flush();
    expect(calls).toEqual(["write a.md", "write b.md"]);
  });

  it("a file deleted outside gets the text in a new file", async () => {
    const { store, files, calls } = memoryStore();
    const sync = createWikiSync(store, { onFile: () => {} });
    sync.known("a", "weg.md", "Weg");
    sync.update([note("a", "Weg\nnoch da", "weg.md")]);
    await sync.flush();
    expect(calls).toEqual(["create weg.md"]);
    expect(files.get("weg.md")).toBe("Weg\nnoch da");
  });

  it("a store that keeps failing is retried with a pause, not in a tight loop", async () => {
    const { store } = memoryStore();
    let tries = 0;
    store.create = async () => {
      tries++;
      throw new Error("disk");
    };
    const sync = createWikiSync(store, { onFile: () => {}, onError: () => {} });
    sync.update([note("a", "Eins\nzwei")]);
    await vi.advanceTimersByTimeAsync(2000);
    expect(tries).toBeGreaterThan(0);
    expect(tries).toBeLessThanOrEqual(2);
  });

  it("a drain with nothing to write does not block later writes", async () => {
    const { store, files } = memoryStore();
    const sync = createWikiSync(store, { onFile: () => {} });
    sync.update([note("a", "")]);
    await sync.flush(); // nothing dirty: finishes without awaiting anything
    sync.update([note("a", "Später")]);
    await sync.flush();
    expect(files.get("spaeter.md")).toBe("Später");
  });
});

describe("overview", () => {
  const e = (name: string, mtime: number, head: string): WikiEntry => ({ name, mtime, head });
  const list = [e("a.md", 1, "Alpha\nerste Zeile"), e("b.md", 3, "Beta\nMilch kaufen"), e("c.md", 2, "")];

  it("sorts by last change, newest first", () => {
    expect(overview(list, "").map((x) => x.name)).toEqual(["b.md", "c.md", "a.md"]);
  });

  it("filters by title, preview and file name, case-insensitive", () => {
    expect(overview(list, "MILCH").map((x) => x.name)).toEqual(["b.md"]);
    expect(overview(list, "alpha").map((x) => x.name)).toEqual(["a.md"]);
    expect(overview(list, "c.md").map((x) => x.name)).toEqual(["c.md"]);
    expect(overview(list, "  ")).toHaveLength(3);
    expect(overview(list, "nichts")).toEqual([]);
  });
});

describe("entryDate", () => {
  // Apple Notes style: time today, "Gestern", weekday within the week, else the date.
  const now = new Date(2026, 11, 14, 15, 30).getTime(); // Monday 14.12.2026
  it("shows the time for today", () => expect(entryDate(new Date(2026, 11, 14, 9, 5).getTime(), now)).toBe("09:05"));
  it("shows Gestern for yesterday", () => expect(entryDate(new Date(2026, 11, 13, 23, 0).getTime(), now)).toBe("Gestern"));
  it("shows the weekday within the last week", () => expect(entryDate(new Date(2026, 11, 10, 12, 0).getTime(), now)).toBe("Donnerstag"));
  it("shows the date for older changes", () => expect(entryDate(new Date(2026, 11, 7, 12, 0).getTime(), now)).toBe("07.12.26"));
});
