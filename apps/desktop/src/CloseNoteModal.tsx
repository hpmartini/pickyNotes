import { Dialog } from "./Dialog";

/** Asked before a note with unsaved changes is closed (macOS order: discard left, save is the main action). */
export function CloseNoteModal({ title, saving, error, onCancel, onDiscard, onSave }: { title: string; saving: boolean; error: string | null; onCancel: () => void; onDiscard: () => void; onSave: () => void }) {
  return (
    <Dialog title="Ungespeicherte Änderungen" closeLabel="Nachfrage schließen" onClose={onCancel}>
      <p className="hint">„{title}“ hat Änderungen, die noch nicht in der Datei stehen. Vor dem Schließen speichern?</p>
      {error && <p role="alert">{error}</p>}
      <div className="item-actions">
        <button type="button" onClick={onDiscard} disabled={saving}>Verwerfen</button>
        <button type="button" onClick={onCancel} disabled={saving}>Abbrechen</button>
        <button type="button" className="primary" onClick={onSave} disabled={saving}>{saving ? "Speichert…" : "Speichern"}</button>
      </div>
    </Dialog>
  );
}
