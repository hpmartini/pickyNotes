import { Dialog } from "./Dialog";
import type { ExportMode } from "./lib/save";

/** Export of the active note: Markdown, HTML, or free choice of place and type. */
export function ExportModal({ onClose, onExport }: { onClose: () => void; onExport: (mode: ExportMode) => void }) {
  return (
    <Dialog title="Notiz exportieren" closeLabel="Export schließen" onClose={onClose}>
      <form onSubmit={(e) => e.preventDefault()}>
        <button type="button" onClick={() => onExport("md")}>Markdown (.md)</button>
        <button type="button" onClick={() => onExport("html")}>HTML (.html)</button>
        <button type="button" onClick={() => onExport("as")}>Speichern unter…</button>
      </form>
    </Dialog>
  );
}
