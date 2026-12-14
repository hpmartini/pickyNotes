# Review-Runde 2/2 (mw:reviewer, opus) auf e23934d

Urteil: blockiert. AC-2…AC-8 erfüllt; AC-1 und AC-9 nicht erfüllt.
Maschinenlesbar: `/Users/hape/MAGOS/briefings/2026-12-14-pickynotes-vertrag.urteil.json`.

## Blocker
- `apps/desktop/src/useWiki.ts:56-68`: Beim Start gewinnt die Datei immer. `saved` liegt nur im Speicher, daher geht ungesicherter Tab-Text nach einem Neustart verloren (Regression gegenüber main mit localStorage-Drafts).
  - R3: „ LOKAL“ tippen, Seite in < 400 ms ohne beforeunload schließen, neu öffnen → Text weg.
  - R2: PUT abbrechen, Seite schließen, Datei extern ändern, neu öffnen → LOKAL weg.
  - R1b: Vault über den Neustart hinweg kurz nicht beschreibbar → LOKAL weg.

## Major
- `apps/desktop/src-tauri/src/lib.rs:574`: Tray „Beenden“ ruft `app.exit(0)` ohne Flush; der beforeunload-Flush ist fire-and-forget. Nur statisch geprüft.
- `apps/desktop/src/lib/wiki.ts:110-111`: `schedule` setzt den Timer bei jedem Update neu, ohne Höchstwartezeit. Dauerndes Tippen schreibt nie; widerspricht „binnen 2 s“.

## Minor
- `useWiki.ts:89-97`: Race in `reloadClean` (`known()` vor `setNotes`).
- `wiki.ts:131-139`: TOCTOU zwischen Lesen und Schreiben (dokumentiert).
- `lib.rs` `export_write`: akzeptiert jeden absoluten .md/.html-Pfad.
- Vorschau-Server ist für jedes Tailnet-Gerät les-/schreibbar; `foreignOrigin` greift nur mit Origin-Header.
- PR-Body veraltet.
