import { useCallback, useEffect, useState, type Dispatch, type MutableRefObject, type SetStateAction } from "react";
import { newNote, type NotesState } from "./lib/notes";
import { createWikiSync, openNotesStore, type NotesStore, type WikiEntry } from "./lib/wiki";

type Sync = ReturnType<typeof createWikiSync>;
export interface Wiki {
  store: NotesStore;
  sync: Sync;
}

const REFRESH_MS = 5000;

/**
 * Connects the open notes to the vault's `wiki/Notizen/` folder: every note is written there on its own
 * (debounced), file-backed tabs are reloaded from their file at start (the file wins), and the folder listing
 * is kept fresh for the overview so files created outside PickyNotes show up too.
 * `wiki` stays null without a notes folder; the app then works as before (local tabs only).
 */
export function useWiki(notesRef: MutableRefObject<NotesState>, setNotes: Dispatch<SetStateAction<NotesState>>) {
  const [wiki, setWiki] = useState<Wiki | null>(null);
  const [entries, setEntries] = useState<WikiEntry[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let alive = true;
    void openNotesStore().then(async (opened) => {
      if (!opened || !alive) return;
      const { store } = opened;
      setEntries(opened.entries);
      const sync = createWikiSync(store, {
        onFile: (id, name) => {
          setNotes((s) => ({ ...s, notes: s.notes.map((n) => (n.id === id ? { ...n, file: name } : n)) }));
          void store.list().then(setEntries, () => undefined);
        },
        onError: (e) => setError(`Notiz nicht gespeichert: ${e instanceof Error ? e.message : String(e)}`),
      });
      // The file is the truth: a tab that already has a file shows what is in it now (edited elsewhere meanwhile).
      const backed = notesRef.current.notes.filter((n) => n.file);
      const read = await Promise.all(backed.map((n) => store.read(n.file!).then((text) => ({ id: n.id, file: n.file!, text }), () => ({ id: n.id, file: undefined, text: n.text }))));
      if (!alive) return;
      // The editor reads its text only at mount (keyed by note id): a tab whose file changed gets a new id so it remounts.
      const fresh = new Map(read.map((r) => [r.id, r.file && r.text !== backed.find((n) => n.id === r.id)!.text ? crypto.randomUUID() : r.id]));
      const byId = new Map(read.map((r) => [r.id, r]));
      // A file that vanished keeps the tab's text and gets a new file on the next write (nothing is lost).
      const apply = (s: NotesState): NotesState => ({
        active: fresh.get(s.active) ?? s.active,
        notes: s.notes.map((n) => {
          const r = byId.get(n.id);
          return r ? (r.file ? { id: fresh.get(n.id)!, text: r.text, file: r.file } : { id: n.id, text: n.text }) : n;
        }),
      });
      for (const r of read) if (r.file) sync.known(fresh.get(r.id)!, r.file, r.text);
      const next = apply(notesRef.current);
      notesRef.current = next;
      setNotes(apply);
      sync.update(next.notes);
      setWiki({ store, sync });
    });
    return () => void (alive = false);
  }, [notesRef, setNotes]);

  const refresh = useCallback(() => {
    if (wiki) void wiki.store.list().then((l) => (setEntries(l), setError(null)), (e) => setError(`Notizordner nicht lesbar: ${e instanceof Error ? e.message : String(e)}`));
  }, [wiki]);

  useEffect(() => {
    if (!wiki) return;
    const hide = () => document.visibilityState === "hidden" && void wiki.sync.flush();
    const unload = () => void wiki.sync.flush();
    document.addEventListener("visibilitychange", hide);
    window.addEventListener("beforeunload", unload);
    window.addEventListener("focus", refresh);
    const t = window.setInterval(refresh, REFRESH_MS);
    return () => {
      document.removeEventListener("visibilitychange", hide);
      window.removeEventListener("beforeunload", unload);
      window.removeEventListener("focus", refresh);
      window.clearInterval(t);
    };
  }, [wiki, refresh]);

  /** Opens a file of the folder as a tab, or activates the tab that already shows it. */
  const openFile = useCallback(
    async (name: string) => {
      if (!wiki) return;
      const open = notesRef.current.notes.find((n) => n.file === name);
      if (open) return setNotes((s) => ({ ...s, active: open.id }));
      try {
        const text = await wiki.store.read(name);
        const n = { ...newNote(text), file: name };
        wiki.sync.known(n.id, name, text);
        setNotes((s) => {
          const again = s.notes.find((x) => x.file === name);
          if (again) return { ...s, active: again.id };
          // An untouched empty tab is replaced instead of piling up next to the opened note.
          const blank = s.notes.length === 1 && !s.notes[0]!.text.trim() && !s.notes[0]!.file;
          return { active: n.id, notes: blank ? [n] : [...s.notes, n] };
        });
      } catch (e) {
        setError(`Notiz nicht lesbar: ${e instanceof Error ? e.message : String(e)}`);
      }
    },
    [wiki, notesRef, setNotes],
  );

  return { wiki, entries, error, refresh, openFile };
}
