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

/** The overview list: newest change first, narrowed to entries whose title, preview line or file name contain the query. */
export function overview(entries: WikiEntry[], query: string): WikiEntry[] {
  const q = query.trim().toLowerCase();
  const hit = (e: WikiEntry) => !q || [entryTitle(e), entryPreview(e), e.name].some((s) => s.toLowerCase().includes(q));
  return entries.filter(hit).sort((a, b) => b.mtime - a.mtime);
}
const WEEKDAYS = ["Sonntag", "Montag", "Dienstag", "Mittwoch", "Donnerstag", "Freitag", "Samstag"];
const pad = (n: number) => String(n).padStart(2, "0");
/** Change date like Apple Notes: the time today, "Gestern", the weekday within the last week, else dd.mm.yy. */
export function entryDate(mtime: number, now = Date.now()): string {
  const d = new Date(mtime);
  const day = (t: number) => new Date(new Date(t).toDateString()).getTime();
  const days = Math.round((day(now) - day(mtime)) / 86_400_000);
  if (days <= 0) return `${pad(d.getHours())}:${pad(d.getMinutes())}`;
  if (days === 1) return "Gestern";
  if (days < 7) return WEEKDAYS[d.getDay()]!;
  return `${pad(d.getDate())}.${pad(d.getMonth() + 1)}.${String(d.getFullYear()).slice(2)}`;
}

/**
 * Keeps every note's file equal to its text: debounced, one operation at a time, newest text wins.
 * A note gets its file on the first non-empty write and keeps that name when its title changes later.
 * A note is dirty while its text differs from the last successful write (or read); a failed write stays dirty and is retried.
 * A note that leaves the list while dirty is still written, unless `forget` dropped it (discard).
 * The file name is taken from the first line, so a new note is created only once that line is finished (a newline)
 * or after `createDelayMs` without changes; a pause mid-title does not freeze a partial name. `flush` never waits.
 * A file is only overwritten while it still holds what was last saved (or already the new text). When it was changed
 * or removed outside PickyNotes, it stays as it is and the note's text goes to a new file (`onConflict(old, new)`).
 * After a failure the timer waits `retryMs` before it tries again. Typing without a pause does not hold back the write of a
 * note that has a file for longer than `maxWaitMs`; a new file still waits for its finished first line (see above).
 */
export function createWikiSync(
  store: Pick<NotesStore, "read" | "write" | "create">,
  opts: {
    onFile(id: string, name: string): void;
    onError?(e: unknown): void;
    onConflict?(file: string, copy: string): void;
    /** The note's text is now in its file. */
    onSaved?(id: string, text: string): void;
    delayMs?: number;
    createDelayMs?: number;
    retryMs?: number;
    maxWaitMs?: number;
  },
) {
  const delayMs = opts.delayMs ?? 400;
  const retryMs = opts.retryMs ?? 3000;
  let failed = false;
  const maxWaitMs = opts.maxWaitMs ?? 1500;
  /** When a note with a file first became dirty since the last timer run (start of the maximum wait). */
  let since: number | undefined;
  const createDelayMs = opts.createDelayMs ?? 1200;
  const changed = new Map<string, number>();
  const latest = new Map<string, Note>();
  const files = new Map<string, string>();
  const saved = new Map<string, string>();
  let current = new Set<string>();
  let timer: ReturnType<typeof setTimeout> | undefined;
  let running: Promise<void> | undefined;

  const isDirty = (n: Note) => (files.has(n.id) ? saved.get(n.id) !== n.text : n.text.trim() !== "");
  /** Time until a dirty note may be written by the timer (0 = now). */
  const wait = (n: Note) => (files.has(n.id) || n.text.includes("\n") ? 0 : Math.max(0, createDelayMs - (Date.now() - (changed.get(n.id) ?? 0))));
  const drop = (id: string) => {
    latest.delete(id);
    changed.delete(id);
    files.delete(id);
    saved.delete(id);
  };

  const schedule = (ms: number) => {
    clearTimeout(timer);
    timer = setTimeout(() => {
      timer = undefined;
      since = undefined;
      void drain(false).then(() => {
        const left = [...latest.values()].filter(isDirty).map(wait);
        if (left.length && !timer) schedule(Math.max(failed ? retryMs : 0, Math.min(...left)));
      });
    }, ms);
  };

  // `running` is cleared by `.finally` (a later microtask), never inside the run: a run with nothing to write
  // finishes synchronously, and clearing it there would leave a settled promise behind that swallows every later drain.
  const drain = (force: boolean): Promise<void> =>
    (running ??= (async () => {
      failed = false;
      const next = () => [...latest.values()].find((n) => isDirty(n) && (force || wait(n) === 0));
      for (let n = next(); n; n = next()) {
        const { id, text } = n;
        try {
          const file = files.get(id);
          // Read-then-write: an outside change in the milliseconds between the two is not caught.
          const disk = file === undefined ? undefined : await store.read(file).catch(() => undefined);
          if (file !== undefined && disk !== undefined && (disk === saved.get(id) || disk === text)) await store.write(file, text);
          else {
            const name = await store.create(slugify(text), text);
            files.set(id, name);
            opts.onFile(id, name);
            if (file !== undefined && disk !== undefined) opts.onConflict?.(file, name);
          }
          saved.set(id, text);
          opts.onSaved?.(id, text);
        } catch (e) {
          failed = true;
          opts.onError?.(e);
          return;
        }
        if (!current.has(id) && latest.get(id)?.text === text) drop(id);
      }
    })().finally(() => {
      running = undefined;
    }));

  const flush = () => {
    clearTimeout(timer);
    timer = undefined;
    since = undefined;
    return running ? running.then(() => drain(true)) : drain(true);
  };

  return {
    /** After every notes change. */
    update(notes: Note[]) {
      current = new Set(notes.map((n) => n.id));
      for (const n of notes) {
        if (latest.get(n.id)?.text !== n.text) changed.set(n.id, Date.now());
        latest.set(n.id, n);
        if (n.file && !files.has(n.id)) files.set(n.id, n.file);
      }
      for (const [id, n] of latest) if (!current.has(id) && !isDirty(n)) drop(id);
      const dirty = [...latest.values()].filter(isDirty);
      if (!dirty.length) return;
      let ms = Math.max(delayMs, Math.min(...dirty.map(wait)));
      if (dirty.some((n) => files.has(n.id))) {
        since ??= Date.now();
        ms = Math.min(ms, Math.max(0, since + maxWaitMs - Date.now()));
      }
      schedule(ms);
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
 * Throws when the folder exists but cannot be listed; the caller shows that and may retry.
 */
export async function openNotesStore(): Promise<{ store: NotesStore; entries: WikiEntry[] } | undefined> {
  const store = inTauri() ? tauriStore : __PICKY_NOTES_HTTP__ ? httpStore : undefined;
  if (!store) return undefined;
  const entries = await store.list();
  return Array.isArray(entries) ? { store, entries } : undefined;
}
