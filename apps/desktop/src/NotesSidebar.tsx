import { useMemo, useState } from "react";
import { entryDate, entryPreview, entryTitle, overview, type WikiEntry } from "./lib/wiki";

interface Props {
  status: "loading" | "ready" | "error";
  entries: WikiEntry[] | null;
  error: string | null;
  /** Hint that stays until dismissed (a note went to a new file because its file was changed outside). */
  notice?: string | null;
  onDismissNotice?(): void;
  /** File name of the note shown in the editor, if it has one. */
  activeFile: string | undefined;
  onOpen(name: string): void;
  onRetry(): void;
  inert?: boolean;
}

/** Overview of `wiki/Notizen/` like Apple Notes: newest first, title, date and preview line, search on top. */
export function NotesSidebar({ status, entries, error, notice, onDismissNotice, activeFile, onOpen, onRetry, inert }: Props) {
  const [query, setQuery] = useState("");
  const list = useMemo(() => (entries ? overview(entries, query) : []), [entries, query]);
  const now = Date.now();

  return (
    <aside className="notes-sidebar" aria-label="Notizübersicht" inert={inert}>
      <input type="search" aria-label="Notizen durchsuchen" placeholder="Suchen" value={query} onChange={(e) => setQuery(e.target.value)} disabled={status !== "ready"} />
      {error && (
        <div className="notes-error">
          <p role="alert">{error}</p>
          <button onClick={onRetry}>Erneut versuchen</button>
        </div>
      )}
      {notice && (
        <div className="notes-error">
          <p role="status">{notice}</p>
          <button onClick={onDismissNotice}>OK</button>
        </div>
      )}
      {status === "loading" && <p className="hint">Notizen werden geladen …</p>}
      {status === "ready" && entries && (
        entries.length === 0 ? (
          <p className="hint">Noch keine Notizen in wiki/Notizen.</p>
        ) : list.length === 0 ? (
          <p className="hint">Keine Treffer für „{query.trim()}“</p>
        ) : (
          <ul className="notes-list">
            {list.map((e) => (
              <li key={e.name}>
                <button className="note-item" aria-current={e.name === activeFile ? "true" : undefined} title={e.name} onClick={() => onOpen(e.name)}>
                  <span className="note-title">{entryTitle(e)}</span>
                  <span className="note-meta">
                    <time dateTime={new Date(e.mtime).toISOString()}>{entryDate(e.mtime, now)}</time>
                    <span className="note-preview">{entryPreview(e) || "Kein weiterer Text"}</span>
                  </span>
                </button>
              </li>
            ))}
          </ul>
        )
      )}
    </aside>
  );
}
