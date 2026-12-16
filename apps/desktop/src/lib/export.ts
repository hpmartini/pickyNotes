import { noteTitle } from "./notes";
import { slugify } from "./wiki";
import { newId } from "./id";

const pad = (n: number) => String(n).padStart(2, "0");
const ymd = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const hm = (d: Date) => `${pad(d.getHours())}:${pad(d.getMinutes())}`;

/** Attachments that only exist in this app (`pending:<id>`): such a note would carry dead links outside the app. */
export const hasLocalAttachments = (text: string): boolean => /\]\(pending:/.test(text);

/** File name (no extension, only [a-z0-9-], what Rust `vault_write` accepts) and Markdown body for the MAGOS vault inbox. */
export function vaultFile(text: string, now: Date): { name: string; markdown: string } {
  const slug = slugify(text);
  const body = `${text.trimEnd()}\n`;
  return {
    name: `${ymd(now)}-${pad(now.getHours())}${pad(now.getMinutes())}-${slug}`,
    // A note that brings its own frontmatter keeps it; two blocks would break it.
    markdown: text.startsWith("---\n") ? body : `---\nquelle: pickyNotes\nerstellt: ${now.toISOString()}\n---\n\n${body}`,
  };
}

export interface Termin {
  title: string;
  /** YYYY-MM-DD, local */
  date: string;
  /** HH:MM, local */
  start: string;
  minutes: number;
}

/** Form defaults: the note title, the next full hour, one hour long. */
export function terminDefaults(text: string, now: Date): Termin {
  const d = new Date(now);
  d.setHours(d.getHours() + 1, 0, 0, 0);
  return { title: noteTitle(text).replace(/^#+\s*/, ""), date: ymd(d), start: hm(d), minutes: 60 };
}

export const terminValid = (t: Termin): boolean =>
  !!t.title.trim() && /^\d{4}-\d{2}-\d{2}$/.test(t.date) && /^\d{2}:\d{2}$/.test(t.start) && Number.isInteger(t.minutes) && t.minutes >= 1 && t.minutes <= 24 * 60;

const escapeText = (s: string) => s.replace(/\\/g, "\\\\").replace(/;/g, "\\;").replace(/,/g, "\\,").replace(/\r?\n/g, "\\n");

/** RFC 5545 3.1: lines of at most 75 octets, continued with CRLF + space; never splits a character. */
function fold(line: string): string {
  const enc = new TextEncoder();
  let out = "";
  let len = 0;
  for (const ch of line) {
    const n = enc.encode(ch).length;
    if (len + n > 75) {
      out += "\r\n ";
      len = 1;
    }
    out += ch;
    len += n;
  }
  return out;
}

/** One VEVENT in floating local time (no TZID): the calendar app reads it in the time zone of this Mac. */
export function buildIcs(t: Termin, description: string, now: Date, uid: string = newId()): string {
  const [y, mo, d] = t.date.split("-").map(Number) as [number, number, number];
  const [h, mi] = t.start.split(":").map(Number) as [number, number];
  const local = (x: Date) => `${x.getFullYear()}${pad(x.getMonth() + 1)}${pad(x.getDate())}T${pad(x.getHours())}${pad(x.getMinutes())}00`;
  return [
    "BEGIN:VCALENDAR",
    "VERSION:2.0",
    "PRODID:-//Martini Labs//pickyNotes//DE",
    "BEGIN:VEVENT",
    `UID:${uid}@pickynotes`,
    `DTSTAMP:${now.toISOString().replace(/[-:]|\.\d{3}/g, "")}`,
    `DTSTART:${local(new Date(y, mo - 1, d, h, mi))}`,
    `DTEND:${local(new Date(y, mo - 1, d, h, mi + t.minutes))}`, // Date carries the overflow into the next day
    `SUMMARY:${escapeText(t.title.trim())}`,
    `DESCRIPTION:${escapeText(description.trim())}`,
    "END:VEVENT",
    "END:VCALENDAR",
    "",
  ]
    .map(fold)
    .join("\r\n");
}

/** `<slug of the first line>.<ext>` for a Markdown or HTML export. */
export const exportFileName = (text: string, ext: "md" | "html"): string => `${slugify(text)}.${ext}`;

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

/** Links: http(s), mailto, relative and anchors only; image data URLs for images. Everything else (javascript:, ...) renders as plain text. */
const safeUrl = (url: string, image: boolean): boolean => !/^[a-z][a-z0-9+.-]*:/i.test(url) || /^(https?|mailto):/i.test(url) || (image && /^data:image\//i.test(url));

/** Inline Markdown on raw text: code spans, images, links, bold, italic, strike. The result is escaped. */
function inline(raw: string): string {
  const codes: string[] = [];
  let s = raw.replace(/\0/g, "").replace(/(`+)([^`]|[^`][\s\S]*?[^`])\1(?!`)/g, (_, _t, c: string) => `\0${codes.push(`<code>${esc(c.trim())}</code>`) - 1}\0`);
  s = esc(s);
  s = s.replace(/!\[([^\]]*)\]\(([^)\s]+)(?:\s+&quot;[^)]*&quot;)?\)/g, (m, alt: string, url: string) => (safeUrl(url, true) ? `<img src="${url}" alt="${alt}">` : m));
  s = s.replace(/\[([^\]]+)\]\(([^)\s]+)(?:\s+&quot;[^)]*&quot;)?\)/g, (m, label: string, url: string) => (safeUrl(url, false) ? `<a href="${url}">${label}</a>` : m));
  s = s
    .replace(/\*\*(?=\S)([\s\S]*?\S)\*\*/g, "<strong>$1</strong>")
    .replace(/(^|[^\w])__(?=\S)([\s\S]*?\S)__(?!\w)/g, "$1<strong>$2</strong>")
    .replace(/~~(?=\S)([\s\S]*?\S)~~/g, "<del>$1</del>")
    .replace(/\*(?=[^\s*])([\s\S]*?[^\s*])\*/g, "<em>$1</em>")
    .replace(/(^|[^\w])_(?=[^\s_])([\s\S]*?[^\s_])_(?!\w)/g, "$1<em>$2</em>");
  return s.replace(/\0(\d+)\0/g, (_, i: string) => codes[Number(i)]!);
}

const FENCE = /^ {0,3}(`{3,}|~{3,})\s*([\w+-]*)/;
const HEADING = /^ {0,3}(#{1,6})\s+(.*?)\s*#*\s*$/;
const RULE = /^ {0,3}([-*_])(?:\s*\1){2,}\s*$/;
const ITEM = /^(\s*)([-*+]|\d+[.)])\s+(.*)$/;
const TABLE_SEP = /^\s*\|?\s*:?-+:?\s*(\|\s*:?-+:?\s*)*\|?\s*$/;

const cells = (line: string): string[] => line.trim().replace(/^\|/, "").replace(/\|$/, "").split("|").map((c) => c.trim());
const indentOf = (l: string) => l.length - l.trimStart().length;

function table(head: string, sep: string, rows: string[]): string {
  const align = cells(sep).map((c) => (c.startsWith(":") && c.endsWith(":") ? "center" : c.endsWith(":") ? "right" : c.startsWith(":") ? "left" : ""));
  const cell = (tag: string, c: string, i: number) => `<${tag}${align[i] ? ` style="text-align:${align[i]}"` : ""}>${inline(c)}</${tag}>`;
  const tr = (tag: string, line: string) => `<tr>${cells(line).map((c, i) => cell(tag, c, i)).join("")}</tr>`;
  return `<table>\n<thead>\n${tr("th", head)}\n</thead>\n<tbody>\n${rows.map((r) => tr("td", r)).join("\n")}\n</tbody>\n</table>`;
}

/** A list starting at lines[0]: items at that indent; deeper lines belong to the item (nested lists, continuations). */
function list(lines: string[]): string {
  const first = ITEM.exec(lines[0]!)!;
  const base = first[1]!.length;
  const tag = /\d/.test(first[2]!) ? "ol" : "ul";
  const items: { head: string; rest: string[] }[] = [];
  for (const l of lines) {
    const m = ITEM.exec(l);
    if (m && m[1]!.length <= base) items.push({ head: m[3]!, rest: [] });
    else items[items.length - 1]!.rest.push(l);
  }
  const li = ({ head, rest }: { head: string; rest: string[] }) => {
    const task = /^\[([ xX])\]\s+(.*)$/.exec(head);
    const text = task ? `<input type="checkbox"${task[1] !== " " ? " checked" : ""} disabled> ${inline(task[2]!)}` : inline(head);
    const body = rest.filter((l) => l.trim());
    if (!body.length) return `<li>${text}</li>`;
    const cut = Math.min(...body.map(indentOf));
    return `<li>${text}\n${blocks(rest.map((l) => l.slice(cut)))}\n</li>`;
  };
  return `<${tag}>\n${items.map(li).join("\n")}\n</${tag}>`;
}

function blocks(lines: string[]): string {
  const out: string[] = [];
  let i = 0;
  const startsBlock = (l: string, next?: string) =>
    FENCE.test(l) || HEADING.test(l) || RULE.test(l) || ITEM.test(l) || /^\s*>/.test(l) || (l.includes("|") && next !== undefined && TABLE_SEP.test(next) && next.includes("-"));
  while (i < lines.length) {
    const l = lines[i]!;
    if (!l.trim()) { i++; continue; }
    const fence = FENCE.exec(l);
    if (fence) {
      const code: string[] = [];
      i++;
      while (i < lines.length && !lines[i]!.trimStart().startsWith(fence[1]!)) code.push(lines[i++]!);
      i++;
      out.push(`<pre><code${fence[2] ? ` class="language-${esc(fence[2])}"` : ""}>${esc(code.map((c) => `${c}\n`).join(""))}</code></pre>`);
      continue;
    }
    const h = HEADING.exec(l);
    if (h) { out.push(`<h${h[1]!.length}>${inline(h[2]!)}</h${h[1]!.length}>`); i++; continue; }
    if (RULE.test(l)) { out.push("<hr>"); i++; continue; }
    if (/^\s*>/.test(l)) {
      const q: string[] = [];
      while (i < lines.length && /^\s*>/.test(lines[i]!)) q.push(lines[i++]!.replace(/^\s*> ?/, ""));
      out.push(`<blockquote>\n${blocks(q)}\n</blockquote>`);
      continue;
    }
    if (l.includes("|") && lines[i + 1] !== undefined && TABLE_SEP.test(lines[i + 1]!) && lines[i + 1]!.includes("-")) {
      const rows: string[] = [];
      let j = i + 2;
      while (j < lines.length && lines[j]!.trim() && lines[j]!.includes("|")) rows.push(lines[j++]!);
      out.push(table(l, lines[i + 1]!, rows));
      i = j;
      continue;
    }
    if (ITEM.test(l)) {
      const base = indentOf(l);
      const group: string[] = [];
      while (i < lines.length) {
        const cur = lines[i]!;
        if (cur.trim()) {
          if (indentOf(cur) <= base && !ITEM.test(cur)) break;
          if (indentOf(cur) <= base && ITEM.test(cur) && /\d/.test(ITEM.exec(cur)![2]!) !== /\d/.test(ITEM.exec(l)![2]!)) break;
        } else if (!lines.slice(i + 1).find((x) => x.trim()) || indentOf(lines.slice(i + 1).find((x) => x.trim())!) <= base && !ITEM.test(lines.slice(i + 1).find((x) => x.trim())!)) break;
        group.push(cur);
        i++;
      }
      out.push(list(group));
      continue;
    }
    const para: string[] = [];
    while (i < lines.length && lines[i]!.trim() && (para.length === 0 || !startsBlock(lines[i]!, lines[i + 1]))) para.push(lines[i++]!.trim());
    out.push(`<p>${inline(para.join("\n"))}</p>`);
  }
  return out.join("\n");
}

/** Markdown to an HTML fragment. Small on purpose: headings, paragraphs, lists (nested, tasks), code, quotes, rules, tables; all text escaped. */
export function markdownToHtml(text: string): string {
  const body = text.replace(/\r\n?/g, "\n").replace(/^---\n[\s\S]*?\n---\n?/, "");
  return blocks(body.split("\n"));
}

const CSS = `body{max-width:46rem;margin:2rem auto;padding:0 1rem;font:16px/1.6 system-ui,-apple-system,"Segoe UI",sans-serif;color:#1f2328;background:#fff}
h1,h2,h3,h4,h5,h6{line-height:1.25;margin:1.6em 0 .5em}h1{font-size:2em}h2{font-size:1.5em}h3{font-size:1.25em}
a{color:#0b5fff}code{font:.9em ui-monospace,Menlo,monospace;background:#f2f3f5;padding:.1em .3em;border-radius:4px}
pre{background:#f2f3f5;padding:.8em 1em;border-radius:6px;overflow-x:auto}pre code{background:none;padding:0}
blockquote{margin:1em 0;padding:0 1em;border-left:4px solid #d0d4da;color:#57606a}
table{border-collapse:collapse;margin:1em 0}th,td{border:1px solid #d0d4da;padding:.35em .7em}th{background:#f2f3f5}
hr{border:0;border-top:1px solid #d0d4da;margin:2em 0}img{max-width:100%}li input{margin-right:.4em}
@media (prefers-color-scheme:dark){body{color:#e6e8eb;background:#16181c}a{color:#7aa7ff}code,pre,th{background:#23262c}blockquote{border-color:#3a3f47;color:#a0a7b0}th,td,hr{border-color:#3a3f47}hr{border-top-color:#3a3f47}}`;

/** Standalone HTML file: UTF-8, inline CSS, no external resources. */
export function noteToHtmlDocument(text: string): string {
  const title = esc(noteTitle(text).replace(/^#+\s*/, ""));
  return `<!doctype html>\n<html lang="de">\n<head>\n<meta charset="utf-8">\n<meta name="viewport" content="width=device-width, initial-scale=1">\n<title>${title}</title>\n<style>\n${CSS}\n</style>\n</head>\n<body>\n${markdownToHtml(text)}\n</body>\n</html>\n`;
}
