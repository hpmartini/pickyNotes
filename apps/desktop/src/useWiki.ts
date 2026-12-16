import { useCallback, useEffect, useRef, useState, type Dispatch, type MutableRefObject, type SetStateAction } from "react";
import { newNote, type NotesState } from "./lib/notes";
import { invoke } from "@tauri-apps/api/core";
import { flushThenQuit } from "./lib/quit";
import { inTauri } from "./lib/tauri";
import { createWikiSync, openNotesStore, type NotesStore, type WikiEntry } from "./lib/wiki";

type Sync = ReturnType<typeof createWikiSync>;
export interface Wiki {
  store: NotesStore;
  sync: Sync;
}

const REFRESH_MS = 5000;

/**
 * Connects the open notes to the vault's `wiki/Notizen/` folder: every note is written there on its own
 * (debounced), file-backed tabs without unsaved text are reloaded from their file at start (the file wins), and the folder listing
 * is kept fresh for the overview so files created outside PickyNotes show up too. An open tab without unsaved
 * changes takes its file's text when the file changed outside (seen by the listing, or when its entry is clicked).
 * `wiki` stays null without a notes folder; the app then works as before (local tabs only).
 */
export function useWiki(notesRef: MutableRefObject<NotesState>, setNotes: Dispatch<SetStateAction<NotesState>>) {
  const [wiki, setWiki] = useState<Wiki | null>(null);
  const [entries, setEntries] = useState<WikiEntry[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  /** A note went to a new file because its own file was changed outside; stays until the next conflict or reopen. */
  const [notice, setNotice] = useState<string | null>(null);
  /** mtime per file at the last listing, to spot outside changes of open files. */
  const seen = useRef(new Map<string, number>());
  /** off: no notes folder in this build; error: the folder could not be listed (retry with `reopen`). */
  const [status, setStatus] = useState<"off" | "loading" | "ready" | "error">("loading");
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    let alive = true;
    setStatus("loading");
    void openNotesStore().then(async (opened) => {
      if (!alive) return;
      if (!opened) return setStatus("off");
      const { store } = opened;
      setEntries(opened.entries);
      seen.current = new Map(opened.entries.map((e) => [e.name, e.mtime]));
      const sync = createWikiSync(store, {
        onFile: (id, name) => {
          setNotes((s) => ({ ...s, notes: s.notes.map((n) => (n.id === id ? { ...n, file: name } : n)) }));
          void store.list().then(setEntries, () => undefined);
        },
        onError: (e) => setError(`Notiz nicht gespeichert: ${e instanceof Error ? e.message : String(e)}`),
        onSaved: (id, text) => setNotes((s) => (s.notes.some((n) => n.id === id && n.base !== text) ? { ...s, notes: s.notes.map((n) => (n.id === id ? { ...n, base: text } : n)) } : s)),
        onConflict: (file, copy) => setNotice(`„${file}“ wurde außerhalb von PickyNotes geändert und bleibt so. Deine Fassung liegt in „${copy}“.`),
      });
      // The file is the truth: a tab that already has a file shows what is in it now (edited elsewhere meanwhile),
      // unless the tab holds text that never reached the file (`base` = what the file had): that text stays and is written,
      // or goes to a copy when the file changed meanwhile. A tab from before `base` existed counts as unsaved when it differs.
      const backed = notesRef.current.notes.filter((n) => n.file);
      const read = await Promise.all(backed.map((n) => store.read(n.file!).then((text) => ({ id: n.id, file: n.file!, text }), () => ({ id: n.id, file: undefined, text: n.text }))));
      if (!alive) return;
      const byId = new Map(read.map((r) => [r.id, r]));
      const unsaved = new Set(notesRef.current.notes.filter((n) => byId.get(n.id)?.file && n.text !== byId.get(n.id)!.text && n.text !== n.base).map((n) => n.id));
      // The editor reads its text only at mount: a tab whose file changed bumps `rev` so it remounts (same id, so drafts still match).
      // A file that vanished keeps the tab's text and gets a new file on the next write (nothing is lost).
      const apply = (s: NotesState): NotesState => ({
        ...s,
        notes: s.notes.map((n) => {
          const r = byId.get(n.id);
          if (!r) return n;
          if (!r.file) return { id: n.id, text: n.text };
          if (unsaved.has(n.id)) return n;
          return r.text === n.text ? { ...n, base: r.text } : { ...n, text: r.text, base: r.text, rev: (n.rev ?? 0) + 1 };
        }),
      });
      const base = new Map(notesRef.current.notes.map((n) => [n.id, n.base ?? ""]));
      for (const r of read) if (r.file) sync.known(r.id, r.file, unsaved.has(r.id) ? base.get(r.id)! : r.text);
      const next = apply(notesRef.current);
      notesRef.current = next;
      setNotes(apply);
      sync.update(next.notes);
      setWiki({ store, sync });
      setStatus("ready");
    }, (e: unknown) => {
      if (!alive) return;
      setError(`Notizordner nicht lesbar: ${e instanceof Error ? e.message : String(e)}`);
      setStatus("error");
    });
    return () => void (alive = false);
  }, [notesRef, setNotes, attempt]);

  /** Tries to open the notes folder again after it failed. */
  const reopen = useCallback(() => {
    setError(null);
    setAttempt((a) => a + 1);
  }, []);

  /** Open tabs of these files without unsaved changes take the file's current text (the file is the truth). */
  const reloadClean = useCallback(
    async (w: Wiki, names: Set<string>) => {
      const tabs = notesRef.current.notes.filter((n) => n.file && names.has(n.file) && !w.sync.dirty(n.id));
      for (const tab of tabs) {
        const file = tab.file!;
        const text = await w.store.read(file).catch(() => undefined);
        const cur = notesRef.current.notes.find((n) => n.id === tab.id);
        if (text === undefined || !cur || cur.file !== file || cur.text === text || w.sync.dirty(cur.id)) continue;
        // Only when nothing was typed meanwhile (else the next write sees the outside change and keeps both);
        // the editor reads its text at mount, so `rev` remounts it.
        setNotes((s) => ({
          ...s,
          notes: s.notes.map((n) => (n.id === cur.id && n.text === cur.text ? (w.sync.known(cur.id, file, text), { ...n, text, base: text, rev: (n.rev ?? 0) + 1 }) : n)),
        }));
      }
    },
    [notesRef, setNotes],
  );

  const refresh = useCallback(() => {
    if (!wiki) return;
    void wiki.store.list().then(
      (l) => {
        setEntries(l);
        setError(null);
        const changed = new Set(l.filter((e) => seen.current.get(e.name) !== e.mtime).map((e) => e.name));
        seen.current = new Map(l.map((e) => [e.name, e.mtime]));
        if (changed.size) void reloadClean(wiki, changed);
      },
      (e) => setError(`Notizordner nicht lesbar: ${e instanceof Error ? e.message : String(e)}`),
    );
  }, [wiki, reloadClean]);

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
      if (open) {
        setNotes((s) => ({ ...s, active: open.id }));
        return reloadClean(wiki, new Set([name]));
      }
      try {
        const text = await wiki.store.read(name);
        const n = { ...newNote(text), file: name, base: text };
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
    [wiki, notesRef, setNotes, reloadClean],
  );

  // "Beenden" (tray) asks the webview first, so notes not yet written reach their file before the app ends.
  const wikiRef = useRef(wiki);
  wikiRef.current = wiki;
  useEffect(() => {
    if (!inTauri()) return;
    const quit = () => void flushThenQuit(() => wikiRef.current?.sync.flush() ?? Promise.resolve(), () => invoke("quit_app"));
    const unlisten = import("@tauri-apps/api/event").then((m) => m.listen("picky:quit", quit));
    return () => void unlisten.then((f) => f(), () => undefined);
  }, []);

  const dismissNotice = useCallback(() => setNotice(null), []);

  return { wiki, entries, error, notice, dismissNotice, status, refresh, reopen, openFile };
}
