import { invoke } from "@tauri-apps/api/core";
import { exportFileName, noteToHtmlDocument } from "./export";
import { inTauri } from "./tauri";

export type ExportFormat = "md" | "html";
export type ExportMode = ExportFormat | "as";

const TYPES: Record<ExportFormat, { mime: string; label: string }> = {
  md: { mime: "text/markdown", label: "Markdown" },
  html: { mime: "text/html", label: "HTML" },
};

const content = (text: string, format: ExportFormat) => (format === "html" ? noteToHtmlDocument(text) : `${text.trimEnd()}\n`);
const formatOf = (name: string): ExportFormat => (/\.html?$/i.test(name) ? "html" : "md");

interface PickerHandle {
  name: string;
  createWritable(): Promise<{ write(data: string): Promise<void>; close(): Promise<void> }>;
}
type PickerWindow = Window & { showSaveFilePicker?: (o: { suggestedName: string; types: { description: string; accept: Record<string, string[]> }[] }) => Promise<PickerHandle> };

function download(name: string, text: string, mime: string) {
  const url = URL.createObjectURL(new Blob([text], { type: `${mime};charset=utf-8` }));
  const a = Object.assign(document.createElement("a"), { href: url, download: name });
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

/**
 * Exports the note as Markdown or HTML ("as" = save dialog with both types, the format follows the chosen extension).
 * App: native save dialog, then Rust `export_write` to exactly that path. Browser: download, or `showSaveFilePicker` for "as".
 * Resolves to the file name written, or null when the user cancelled.
 */
export async function exportNote(text: string, mode: ExportMode): Promise<string | null> {
  const first: ExportFormat = mode === "as" ? "md" : mode;
  const name = exportFileName(text, first);
  if (inTauri()) {
    const { save } = await import("@tauri-apps/plugin-dialog");
    const kinds = mode === "as" ? (["md", "html"] as const) : ([mode] as const);
    const path = await save({ defaultPath: name, filters: kinds.map((k) => ({ name: TYPES[k].label, extensions: [k] })) });
    if (!path) return null;
    await invoke("export_write", { path, text: content(text, formatOf(path)) });
    return path.split(/[\\/]/).pop() ?? path;
  }
  const picker = (window as PickerWindow).showSaveFilePicker;
  if (mode === "as" && picker) {
    try {
      const handle = await picker.call(window, { suggestedName: name, types: (["md", "html"] as const).map((k) => ({ description: TYPES[k].label, accept: { [TYPES[k].mime]: [`.${k}`] } })) });
      const w = await handle.createWritable();
      await w.write(content(text, formatOf(handle.name)));
      await w.close();
      return handle.name;
    } catch (e) {
      if (e instanceof DOMException && e.name === "AbortError") return null;
      throw e;
    }
  }
  download(name, content(text, first), TYPES[first].mime);
  return name;
}
