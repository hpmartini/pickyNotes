import { mkdtemp, readdir, readFile, writeFile, mkdir, utimes } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import { createNote, listNotes, notesDir, readNote, validName, writeNote } from "./notesFs";

let dir: string;
beforeEach(async () => {
  dir = notesDir(await mkdtemp(join(tmpdir(), "pn-vault-")));
});

describe("notes folder store", () => {
  it("creates <slug>.md, then -2 on a collision, never overwriting", async () => {
    expect(await createNote(dir, "einkauf", "# Einkauf\n")).toBe("einkauf.md");
    expect(await createNote(dir, "einkauf", "# Einkauf\nanders\n")).toBe("einkauf-2.md");
    expect(await readFile(join(dir, "einkauf.md"), "utf8")).toBe("# Einkauf\n");
  });

  it("write replaces the content byte for byte and leaves no temp file", async () => {
    const name = await createNote(dir, "a", "x");
    await writeNote(dir, name, "neu\n\n- [ ] ä\n");
    expect(await readNote(dir, name)).toBe("neu\n\n- [ ] ä\n");
    expect(await readdir(dir)).toEqual(["a.md"]);
  });

  it("lists every .md file, also external ones, newest first, with the head of the text", async () => {
    await mkdir(dir, { recursive: true });
    await writeFile(join(dir, "Extern Notiz.md"), "Von Hand\nzweite Zeile");
    await writeFile(join(dir, "bild.png"), "x");
    await mkdir(join(dir, "unter.md"));
    await createNote(dir, "neu", "Neu");
    await utimes(join(dir, "Extern Notiz.md"), new Date(1000), new Date(1000));
    const list = await listNotes(dir);
    expect(list.map((e) => e.name)).toEqual(["neu.md", "Extern Notiz.md"]);
    expect(list[1]!.head).toBe("Von Hand\nzweite Zeile");
  });

  it("a missing folder is an empty list", async () => {
    expect(await listNotes(join(dir, "fehlt"))).toEqual([]);
  });

  it("rejects names that leave the folder or are not markdown", async () => {
    for (const bad of ["../x.md", "a/b.md", "..\\x.md", ".hidden.md", "x.txt", "x.md\0", ""]) expect(validName(bad)).toBe(false);
    await expect(writeNote(dir, "../index.md", "x")).rejects.toThrow();
    await expect(readNote(dir, "../../etc.md")).rejects.toThrow();
    await expect(createNote(dir, "../x", "x")).rejects.toThrow();
  });
});
