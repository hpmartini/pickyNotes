import type { IncomingMessage, ServerResponse } from "node:http";
import type { Connect, Plugin } from "vite";
import { createNote, listNotes, notesDir, readNote, validName, writeNote } from "./notesFs";

const PREFIX = "/__picky/notes";

/** Largest note body accepted (bytes); a note is text, 5 MB is far beyond any real one. */
export const MAX_BODY = 5 * 1024 * 1024;

class TooLarge extends Error {}

function body(req: IncomingMessage): Promise<string> {
  return new Promise((res, rej) => {
    const chunks: Buffer[] = [];
    let size = 0;
    req.on("data", (c: Buffer) => {
      size += c.length;
      if (size > MAX_BODY) return rej(new TooLarge("Notiz zu groß"));
      chunks.push(c);
    });
    req.on("end", () => res(Buffer.concat(chunks).toString("utf8")));
    req.on("error", rej);
  });
}

/** A browser sends `Origin` on cross-site writes; only the page served by this very host may use the endpoint. */
function foreignOrigin(req: IncomingMessage): boolean {
  const origin = req.headers.origin;
  if (!origin) return false;
  try {
    return new URL(origin).host !== req.headers.host;
  } catch {
    return true;
  }
}

function send(res: ServerResponse, status: number, data: string, type = "text/plain; charset=utf-8") {
  res.statusCode = status;
  res.setHeader("content-type", type);
  res.setHeader("cache-control", "no-store");
  res.end(data);
}

/** `GET /` list, `POST /?base=` create, `GET|PUT /<name>` read/replace — nothing else, and only inside `<vault>/wiki/Notizen`. */
export function notesMiddleware(vaultRoot: string): Connect.NextHandleFunction {
  const dir = notesDir(vaultRoot);
  return (req, res, next) => {
    const url = new URL(req.url ?? "/", "http://x");
    if (url.pathname !== PREFIX && !url.pathname.startsWith(`${PREFIX}/`)) return next();
    const rest = url.pathname.slice(PREFIX.length + 1);
    if (foreignOrigin(req)) return send(res, 403, "Fremder Ursprung");
    void (async () => {
      try {
        if (!rest && req.method === "GET") return send(res, 200, JSON.stringify(await listNotes(dir)), "application/json");
        if (!rest && req.method === "POST") return send(res, 201, await createNote(dir, url.searchParams.get("base") ?? "", await body(req)));
        const name = decodeURIComponent(rest);
        if (!validName(name)) return send(res, 400, "Ungültiger Dateiname");
        if (req.method === "GET") return send(res, 200, await readNote(dir, name));
        if (req.method === "PUT") return (await writeNote(dir, name, await body(req)), send(res, 204, ""));
        send(res, 405, "Methode nicht erlaubt");
      } catch (e) {
        if (e instanceof TooLarge) return send(res, 413, e.message);
        const code = (e as NodeJS.ErrnoException).code;
        send(res, code === "ENOENT" ? 404 : 500, e instanceof Error ? e.message : String(e));
      }
    })();
  };
}

/** Serves the notes folder of `PICKY_VAULT_DIR` to the web build (dev and preview); without the variable the app has no notes folder. */
export function notesPlugin(vaultRoot: string | undefined): Plugin {
  return {
    name: "picky-notes",
    config: () => ({ define: { __PICKY_NOTES_HTTP__: JSON.stringify(!!vaultRoot) } }),
    configureServer(server) {
      if (vaultRoot) server.middlewares.use(notesMiddleware(vaultRoot));
    },
    configurePreviewServer(server) {
      if (vaultRoot) server.middlewares.use(notesMiddleware(vaultRoot));
    },
  };
}
