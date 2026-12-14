import { mkdir, open, readdir, readFile, rename, stat, writeFile } from "node:fs/promises";
import { basename, join, resolve } from "node:path";
import type { WikiEntry } from "../lib/wiki";

/**
 * Node side of the notes store for the web build (Vite dev/preview middleware): the same rules as the Rust `notes_*` commands.
 * Only `<vault>/wiki/Notizen/` is touched; nothing is ever deleted or renamed except the store's own temp file.
 */
export const notesDir = (vaultRoot: string): string => join(vaultRoot, "wiki", "Notizen");

/** A plain `.md` file name directly in the notes folder: no path separator, no hidden file, no NUL. */
export const validName = (name: string): boolean =>
  name.length <= 200 && name.endsWith(".md") && !name.startsWith(".") && !/[/\\\0]/.test(name) && basename(name) === name;

const HEAD = 400;

function inside(dir: string, name: string): string {
  if (!validName(name)) throw new Error(`Ungültiger Dateiname: ${name}`);
  const path = resolve(dir, name);
  if (resolve(path, "..") !== resolve(dir)) throw new Error(`Pfad außerhalb des Notizordners: ${name}`);
  return path;
}

/** Every `.md` file in the folder, newest first; a missing folder is an empty list. */
export async function listNotes(dir: string): Promise<WikiEntry[]> {
  let names: string[];
  try {
    names = await readdir(dir);
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw e;
  }
  const out: WikiEntry[] = [];
  for (const name of names.filter(validName)) {
    const path = join(dir, name);
    const s = await stat(path);
    if (!s.isFile()) continue;
    out.push({ name, mtime: s.mtimeMs, head: (await readFile(path, "utf8")).slice(0, HEAD) });
  }
  return out.sort((a, b) => b.mtime - a.mtime);
}

export const readNote = async (dir: string, name: string): Promise<string> => readFile(inside(dir, name), "utf8");

/** Replaces the file's content (temp file + rename, so a crash never leaves half a note). */
export async function writeNote(dir: string, name: string, text: string): Promise<void> {
  const path = inside(dir, name);
  await mkdir(dir, { recursive: true });
  const tmp = join(dir, `.${name}.tmp`);
  await writeFile(tmp, text, "utf8");
  await rename(tmp, path);
}

/** Creates `<base>.md`, or `<base>-2.md`, `-3` … when taken; never overwrites. Returns the file name. */
export async function createNote(dir: string, base: string, text: string): Promise<string> {
  if (!/^[a-z0-9][a-z0-9-]{0,99}$/.test(base)) throw new Error(`Ungültiger Slug: ${base}`);
  await mkdir(dir, { recursive: true });
  for (let i = 1; i < 1000; i++) {
    const name = i === 1 ? `${base}.md` : `${base}-${i}.md`;
    try {
      const f = await open(inside(dir, name), "wx");
      await f.writeFile(text, "utf8");
      await f.close();
      return name;
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== "EEXIST") throw e;
    }
  }
  throw new Error(`Kein freier Dateiname für ${base}`);
}
