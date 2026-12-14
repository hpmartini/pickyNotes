import { invoke } from "@tauri-apps/api/core";
import { noteTitle, type Note } from "./notes";
import { inTauri } from "./tauri";

/** One markdown file in `<vault>/wiki/Notizen/`. */
export interface WikiEntry {
  name: string;
  /** Last change, ms since epoch. */
  mtime: number;
  /** First characters of the file, for title and preview line. */
  head: string;
}

/** The notes folder of the vault. The file is the truth; the app only ever writes files it created or opened. */
export interface NotesStore {
  list(): Promise<WikiEntry[]>;
  read(name: string): Promise<string>;
  write(name: string, text: string): Promise<void>;
  /** Creates `<base>.md` (or `<base>-2.md` … when taken) and returns the name. */
  create(base: string, text: string): Promise<string>;
}

/** File slug from the note's first line: lower case, umlauts spelled out, `-` between words; "notiz" when empty. */
export const slugify = (text: string): string =>
  noteTitle(text)
    .toLowerCase()
    .replace(/[äöüß]/g, (c) => ({ ä: "ae", ö: "oe", ü: "ue", ß: "ss" })[c]!)
    .normalize("NFKD")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 50)
    .replace(/-+$/, "") || "notiz";

/** Display title of a file: its first non-empty line, else the file name without `.md`. */
export const entryTitle = (e: WikiEntry): string => (e.head.trim() ? noteTitle(e.head).replace(/^#+\s*/, "") : e.name.replace(/\.md$/, ""));

/** Preview line: the first non-empty line after the title. */
export const entryPreview = (e: WikiEntry): string =>
  e.head
    .split("\n")
    .filter((l) => l.trim())
    .slice(1)
    .find(Boolean)
    ?.trim()
    .replace(/^([-*+]|\d+\.)\s+(\[[ xX]\]\s+)?|^#+\s*/, "") ?? "";

/**
 * Keeps every note's file equal to its text: debounced, one operation at a time, newest text wins.
 * A note gets its file on the first non-empty write and keeps that name when its title changes later.
 * A note is dirty while its text differs from the last successful write (or read); a failed write stays dirty and is retried.
 * A note that leaves the list while dirty is still written, unless `forget` dropped it (discard).
 */
export function createWikiSync(store: Pick<NotesStore, "write" | "create">, opts: { onFile(id: string, name: string): void; onError?(e: unknown): void; delayMs?: number }) {
  const latest = new Map<string, Note>();
  const files = new Map<string, string>();
  const saved = new Map<string, string>();
  let current = new Set<string>();
  let timer: ReturnType<typeof setTimeout> | undefined;
  let running: Promise<void> | undefined;

  const isDirty = (n: Note) => (files.has(n.id) ? saved.get(n.id) !== n.text : n.text.trim() !== "");
  const drop = (id: string) => {
    latest.delete(id);
    files.delete(id);
    saved.delete(id);
  };

  const drain = (): Promise<void> =>
    (running ??= (async () => {
      try {
        for (let n = [...latest.values()].find(isDirty); n; n = [...latest.values()].find(isDirty)) {
          const { id, text } = n;
          try {
            const file = files.get(id);
            if (file) await store.write(file, text);
            else {
              const name = await store.create(slugify(text), text);
              files.set(id, name);
              opts.onFile(id, name);
            }
            saved.set(id, text);
          } catch (e) {
            opts.onError?.(e);
            return;
          }
          if (!current.has(id) && latest.get(id)?.text === text) drop(id);
        }
      } finally {
        running = undefined;
      }
    })());

  const flush = () => {
    clearTimeout(timer);
    timer = undefined;
    return drain();
  };

  return {
    /** After every notes change. */
    update(notes: Note[]) {
      current = new Set(notes.map((n) => n.id));
      for (const n of notes) {
        latest.set(n.id, n);
        if (n.file && !files.has(n.id)) files.set(n.id, n.file);
      }
      for (const [id, n] of latest) if (!current.has(id) && !isDirty(n)) drop(id);
      if ([...latest.values()].some(isDirty)) {
        clearTimeout(timer);
        timer = setTimeout(flush, opts.delayMs ?? 400);
      }
    },
    /** The note's text was just read from (or is known to equal) `file`. */
    known(id: string, file: string, text: string) {
      files.set(id, file);
      saved.set(id, text);
    },
    /** Drops the note's unsaved text (closing with "Verwerfen"). */
    forget(id: string) {
      drop(id);
    },
    dirty: (id: string): boolean => {
      const n = latest.get(id);
      return !!n && isDirty(n);
    },
    flush,
  };
}

/** Vault notes in the app: Rust `notes_*` commands. */
const tauriStore: NotesStore = {
  list: () => invoke<WikiEntry[]>("notes_list"),
  read: (name) => invoke<string>("notes_read", { name }),
  write: (name, text) => invoke("notes_write", { name, text }),
  create: (base, text) => invoke<string>("notes_create", { base, text }),
};

async function ok(r: Response): Promise<Response> {
  if (!r.ok) throw new Error(`${r.status} ${await r.text()}`);
  return r;
}
const URL_BASE = "/__picky/notes";
/** Vault notes in the web build: the Vite middleware (`PICKY_VAULT_DIR`). */
const httpStore: NotesStore = {
  list: async () => (await ok(await fetch(URL_BASE))).json() as Promise<WikiEntry[]>,
  read: async (name) => (await ok(await fetch(`${URL_BASE}/${encodeURIComponent(name)}`))).text(),
  write: async (name, text) => void (await ok(await fetch(`${URL_BASE}/${encodeURIComponent(name)}`, { method: "PUT", body: text }))),
  create: async (base, text) => (await ok(await fetch(`${URL_BASE}?base=${encodeURIComponent(base)}`, { method: "POST", body: text }))).text(),
};

/**
 * The store for this build, with its first listing; undefined when there is no notes folder
 * (browser dev server without `PICKY_VAULT_DIR`, or an app that does not answer `notes_list` with a list).
 */
export async function openNotesStore(): Promise<{ store: NotesStore; entries: WikiEntry[] } | undefined> {
  const store = inTauri() ? tauriStore : __PICKY_NOTES_HTTP__ ? httpStore : undefined;
  if (!store) return undefined;
  try {
    const entries = await store.list();
    return Array.isArray(entries) ? { store, entries } : undefined;
  } catch (e) {
    console.warn("Notizordner nicht erreichbar:", e);
    return undefined;
  }
}
