# Nachweise – Notizen im Wiki (Vertrag: ~/MAGOS/briefings/2026-12-14-pickynotes-vertrag.md)

Befehle aus `apps/desktop`. Shell hat `NODE_ENV=production` gesetzt → Vitest mit `NODE_ENV=test`, Playwright mit `NODE_ENV=development` aufrufen.

| ID | Befehl / Artefakt | Ergebnis |
|---|---|---|
| BASELINE | `NODE_ENV=test bunx vitest run`; `NODE_ENV=development bunx playwright test` auf origin/main d1ee7c8 | 252/252; 88/89 (shell.spec.ts:44 mehrdeutiger Locator, behoben mit `exact: true`) |
| AC-1 | `NODE_ENV=development bunx playwright test -c playwright.wiki.config.ts` (`e2e/notes.wiki.ts`, Web-App mit echtem Notizordner-Endpunkt gegen Test-Vault `$TMPDIR/picky-e2e-vault`, `--repeat-each 3`) | 9/9 grün (5165e08): Datei `einkauf-woche.md` ≤2 s nach letztem Tastendruck ohne Klick; Änderung → dieselbe Datei; Reload zeigt Inhalt; externe Änderung gewinnt beim Start (Rot-Beleg ohne rev-Remount: Editor blieb auf altem Text); Kollision → `doppelt-2.md`, Original unverändert; Tipp-Pause im Titel friert keinen Teil-Slug ein. Annahme: Datei wird angelegt, sobald die erste Zeile endet oder 1,2 s Ruhe; danach Schreiben 400 ms trailing. Rust-Seite: `cargo test notes_folder` grün. Zweiter Lauf: frischer Browser-Kontext (kein localStorage) öffnet die Datei aus der Übersicht mit gleichem Inhalt, Datei byte-gleich. Grenze: e2e läuft gegen die Web-App mit echtem Notizordner-Endpunkt, nicht gegen das Tauri-Binary (Rust-Befehle per `cargo test`). |
| AC-2 | `NODE_ENV=development bunx playwright test -c playwright.wiki.config.ts` (`e2e/notes.wiki.ts`); `NODE_ENV=test bunx vitest run src/lib/wiki.test.ts`; Screenshots `apps/desktop/e2e-artifacts/ac2/{uebersicht,suche,schmal,laden,fehler}.png` | 8/8 grün: von außen angelegte Datei erscheint ohne Reload (≤5 s Intervall + Fokus), neueste zuerst, Klick öffnet + `aria-current`; Suche filtert, „Keine Treffer“; ein-/ausklappbar, bleibt nach Reload; Lade- und Fehlerzustand mit „Erneut versuchen“; schmales Fenster (≤560px) Overlay schließt nach Wahl; CRLF-Datei öffnen ändert keine Bytes. Stretch (Suche + Sortierung Änderungsdatum) erfüllt. Datum wie Apple Notes (Uhrzeit/Gestern/Wochentag/dd.mm.yy, Unit-Tests). |
| AC-3 | `NODE_ENV=test bunx vitest run src/editor.test.tsx`; `NODE_ENV=development bunx playwright test e2e/editor.spec.ts` | 9 Komponententests + 2 e2e grün (e634eb1): Enter setzt Liste fort, Tab/Shift+Tab ein/aus, leere Zeile beendet Liste, Cmd+B/Cmd+I schalten fett/kursiv (`*`). |
| AC-4 | offen | |
| AC-5 | offen | |
| AC-6 | offen | |
| AC-7 | offen | |
| AC-8 | offen | |
| AC-9 | offen | |
