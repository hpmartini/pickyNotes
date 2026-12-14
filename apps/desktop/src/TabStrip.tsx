import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { noteTitle, type Note } from "./lib/notes";

interface Metrics {
  /** visible part / whole length, 0..1 */
  ratio: number;
  /** scroll position / maximum, 0..1 */
  progress: number;
}

const MIN_THUMB = 24;

/**
 * Note tabs, across the top bar or as a column left of the editor.
 * The native scrollbar is hidden (macOS overlay bars are invisible until scrolled and their track click depends on a
 * system setting); an own track shows the position and jumps to where it is clicked, the thumb can be dragged.
 */
export function TabStrip({ notes, active, vertical, onSelect, onClose, inert }: {
  notes: Note[];
  active: string;
  vertical: boolean;
  onSelect: (id: string) => void;
  onClose: (id: string) => void;
  inert?: boolean;
}) {
  const list = useRef<HTMLDivElement>(null);
  const thumb = useRef<HTMLDivElement>(null);
  const [m, setM] = useState<Metrics | null>(null);

  const axis = useCallback(() => {
    const el = list.current!;
    return vertical
      ? { size: el.scrollHeight, client: el.clientHeight, pos: el.scrollTop, set: (v: number) => (el.scrollTop = v) }
      : { size: el.scrollWidth, client: el.clientWidth, pos: el.scrollLeft, set: (v: number) => (el.scrollLeft = v) };
  }, [vertical]);

  const measure = useCallback(() => {
    if (!list.current) return;
    const { size, client, pos } = axis();
    const max = size - client;
    setM(max <= 1 ? null : { ratio: client / size, progress: Math.min(1, Math.max(0, pos / max)) });
  }, [axis]);

  useLayoutEffect(measure, [measure, notes]);
  useEffect(() => {
    const ro = new ResizeObserver(measure);
    ro.observe(list.current!);
    return () => ro.disconnect();
  }, [measure]);

  // Keep the active tab visible when it changes by keyboard (Cmd+1..9, next/previous) or a new note.
  useLayoutEffect(() => {
    const el = list.current;
    const tab = el?.querySelector<HTMLElement>('[role="tab"][aria-selected="true"]')?.parentElement;
    if (!el || !tab) return;
    const [start, len, pos, client] = vertical ? [tab.offsetTop, tab.offsetHeight, el.scrollTop, el.clientHeight] : [tab.offsetLeft, tab.offsetWidth, el.scrollLeft, el.clientWidth];
    const set = (v: number) => (vertical ? (el.scrollTop = v) : (el.scrollLeft = v));
    if (start < pos) set(start);
    else if (start + len > pos + client) set(start + len - client);
  }, [active, vertical, notes.length]);

  /** Track geometry in px along the axis: track start, track length, thumb length. */
  const geometry = (track: HTMLElement) => {
    const r = track.getBoundingClientRect();
    const t = thumb.current!.getBoundingClientRect();
    return vertical ? { start: r.top, len: r.height, thumb: t.height } : { start: r.left, len: r.width, thumb: t.width };
  };
  const coord = (e: React.PointerEvent) => (vertical ? e.clientY : e.clientX);

  const onTrackDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    e.preventDefault();
    const g = geometry(e.currentTarget);
    const { size, client, set } = axis();
    const free = g.len - g.thumb;
    const max = size - client;
    // A click into the track centres the thumb there; a press on the thumb keeps the grab point.
    const onThumb = e.target === thumb.current;
    const grab = onThumb ? coord(e) - (g.start + (axis().pos / max) * free) : g.thumb / 2;
    const scrollTo = (c: number) => set(free > 0 ? ((c - g.start - grab) / free) * max : 0);
    if (!onThumb) scrollTo(coord(e));
    const track = e.currentTarget;
    track.setPointerCapture(e.pointerId);
    const move = (ev: PointerEvent) => scrollTo(vertical ? ev.clientY : ev.clientX);
    const up = () => (track.removeEventListener("pointermove", move), track.removeEventListener("pointerup", up), track.removeEventListener("pointercancel", up));
    track.addEventListener("pointermove", move);
    track.addEventListener("pointerup", up);
    track.addEventListener("pointercancel", up);
  };

  return (
    <div className="tabstrip" data-orientation={vertical ? "vertical" : "horizontal"} data-overflow={m !== null} inert={inert}>
      <div ref={list} id="note-tabs" role="tablist" aria-label="Notizen" aria-orientation={vertical ? "vertical" : "horizontal"} data-tauri-drag-region={vertical ? undefined : true} onScroll={measure}>
        {notes.map((n) => (
          <div key={n.id} role="presentation" className="tab" data-active={n.id === active}>
            <button role="tab" aria-selected={n.id === active} title={vertical ? noteTitle(n.text) : undefined} onClick={() => onSelect(n.id)}>{noteTitle(n.text)}</button>
            <button className="close" aria-label="Notiz schließen" onClick={() => onClose(n.id)}>×</button>
          </div>
        ))}
      </div>
      {m && (
        <div
          className="tab-track"
          role="scrollbar"
          aria-label="Tabs scrollen"
          aria-controls="note-tabs"
          aria-orientation={vertical ? "vertical" : "horizontal"}
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={Math.round(m.progress * 100)}
          style={{ "--ratio": m.ratio, "--progress": m.progress, "--min-thumb": `${MIN_THUMB}px` } as React.CSSProperties}
          onPointerDown={onTrackDown}
        >
          <div ref={thumb} className="tab-thumb" />
        </div>
      )}
    </div>
  );
}
