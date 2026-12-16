use base64::{engine::general_purpose::STANDARD, Engine};
use std::io::{BufRead, BufReader, Read, Write};
use std::os::unix::net::UnixStream;
use std::path::Path;
use std::time::Duration;
use tauri::menu::{Menu, MenuItem, PredefinedMenuItem, Submenu};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::{AppHandle, Emitter, Manager, WindowEvent};

const KEYCHAIN_SERVICE: &str = "de.martinilabs.pickynotes";
// shortcut: resolved at runtime via std::env::var("HOME") so the same build runs on any machine; the socket lives at ~/Library/Application Support/WhisperStorm/control.sock, which WhisperStorm creates on launch with 0600.
fn whisperstorm_socket_path() -> String {
    let home = std::env::var("HOME").unwrap_or_else(|_| "/tmp".to_string());
    format!("{home}/Library/Application Support/WhisperStorm/control.sock")
}

fn entry() -> Result<keyring::Entry, String> {
    keyring::Entry::new(KEYCHAIN_SERVICE, "device-token").map_err(|e| e.to_string())
}

/// Device token lives in the macOS keychain, never in a file or localStorage.
#[tauri::command]
fn keychain_get() -> Result<Option<String>, String> {
    match entry()?.get_password() {
        Ok(v) => Ok(Some(v)),
        Err(keyring::Error::NoEntry) => Ok(None),
        Err(e) => Err(e.to_string()),
    }
}

#[tauri::command]
fn keychain_set(value: String) -> Result<(), String> {
    entry()?.set_password(&value).map_err(|e| e.to_string())
}

fn vault_entry() -> Result<keyring::Entry, String> {
    keyring::Entry::new(KEYCHAIN_SERVICE, "vault-token").map_err(|e| e.to_string())
}

/// MAGOS vault-inbox device token (Schlüsselbund). The webview can set it and ask whether it exists, but never read it back.
#[tauri::command]
fn vault_token_set(value: String) -> Result<(), String> {
    vault_entry()?.set_password(&value).map_err(|e| e.to_string())
}

#[tauri::command]
fn vault_token_present() -> Result<bool, String> {
    match vault_entry()?.get_password() {
        Ok(_) => Ok(true),
        Err(keyring::Error::NoEntry) => Ok(false),
        Err(e) => Err(e.to_string()),
    }
}

#[derive(serde::Serialize, Debug)]
struct VaultReply {
    status: u16,
    body: String,
}

fn vault_reply(r: ureq::Response) -> Result<VaultReply, String> {
    let status = r.status();
    let body = r.into_string().map_err(|e| e.to_string())?;
    Ok(VaultReply { status, body })
}

/// POST to the MAGOS vault inbox with the keychain token as Bearer. Done here, not with `fetch`: MAGOS sends no CORS headers, and the token stays out of the webview.
/// HTTP error statuses (401, 413, 500, ...) are a normal reply; only transport failures are `Err`.
fn vault_post_blocking(url: &str, content_type: &str, data_b64: &str) -> Result<VaultReply, String> {
    if !(url.starts_with("http://") || url.starts_with("https://")) {
        return Err("Vault-URL muss mit http:// oder https:// beginnen".to_string());
    }
    let token = match vault_entry()?.get_password() {
        Ok(t) => t,
        Err(keyring::Error::NoEntry) => return Err("Vault-Token fehlt".to_string()),
        Err(e) => return Err(e.to_string()),
    };
    let bytes = STANDARD.decode(data_b64).map_err(|e| e.to_string())?;
    let res = ureq::post(url)
        .timeout(Duration::from_secs(60))
        .set("Authorization", &format!("Bearer {token}"))
        .set("Content-Type", content_type)
        .send_bytes(&bytes);
    match res {
        Ok(r) => vault_reply(r),
        Err(ureq::Error::Status(_, r)) => vault_reply(r),
        Err(e) => Err(e.to_string()),
    }
}

#[tauri::command]
async fn vault_post(url: String, content_type: String, data: String) -> Result<VaultReply, String> {
    tauri::async_runtime::spawn_blocking(move || vault_post_blocking(&url, &content_type, &data))
        .await
        .map_err(|e| e.to_string())?
}

/// Interactive region/window capture via the system `screencapture`.
/// Needs the Screen Recording permission on first use. Returns base64 PNG, or None if cancelled.
#[tauri::command]
fn screenshot() -> Result<Option<String>, String> {
    let path = std::env::temp_dir().join(format!("pickynotes-{}.png", std::process::id()));
    let status = std::process::Command::new("screencapture")
        .args(["-i", "-x"])
        .arg(&path)
        .status()
        .map_err(|e| e.to_string())?;
    if !status.success() || !path.exists() {
        return Ok(None);
    }
    let bytes = std::fs::read(&path).map_err(|e| e.to_string())?;
    let _ = std::fs::remove_file(&path);
    Ok(Some(STANDARD.encode(bytes)))
}

/// Reply shape from `whisperstorm(cmd)`. The TypeScript wrapper turns this into the typed `WhisperReply`.
#[derive(serde::Serialize, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
struct WhisperReply {
    ok: bool,
    phase: Option<String>,
    text: Option<String>,
    error: Option<String>,
}

/// Sends one JSON request to the WhisperStorm control socket and returns the parsed reply.
/// `stop` may take seconds while the transcript is computed, so the read timeout is generous.
/// A missing socket or refused connection answers with `{ ok: false, error: "WhisperStorm läuft nicht" }` so the UI can show a clear message.
/// Async + spawn_blocking: `stop` can block up to 120 s and must not occupy the main thread.
#[tauri::command]
async fn whisperstorm(cmd: String) -> Result<WhisperReply, String> {
    tauri::async_runtime::spawn_blocking(move || whisperstorm_at(Path::new(&whisperstorm_socket_path()), &cmd))
        .await
        .map_err(|e| e.to_string())?
}

/// Client read deadline per command. `start` must outlast WhisperStorm's own 30 s start wait (ControlSocketServer.swift) plus margin.
fn read_timeout(cmd: &str) -> Duration {
    Duration::from_secs(match cmd {
        "stop" => 120,
        "start" => 40,
        _ => 5,
    })
}

/// The socket exchange behind the command, with the path as a parameter so tests can use a fake listener.
fn whisperstorm_at(path: &Path, cmd: &str) -> Result<WhisperReply, String> {
    exchange(path, &serde_json::json!({ "cmd": cmd }), read_timeout(cmd))
}

/// Error text for a missing socket; the UI matches on it to tell "not running" from a failed transcription.
const NOT_RUNNING: &str = "WhisperStorm läuft nicht";

/// Transcription can take minutes for a 10-minute recording.
const TRANSCRIBE_TIMEOUT: Duration = Duration::from_secs(120);

/// `{"cmd":"transcribe","path":"<abs path>"}` -> `{"ok":true,"phase":"success","text":"..."}` | `{"ok":false,"phase":"error","error":"..."}`.
fn transcribe_at(sock: &Path, audio: &Path, timeout: Duration) -> Result<WhisperReply, String> {
    exchange(sock, &serde_json::json!({ "cmd": "transcribe", "path": audio }), timeout)
}

/// Transcribes a recording through WhisperStorm. The vault copy lives on the server, so the bytes (base64) go to a 0600 temp file
/// in WhisperStorm's inbox (`.../WhisperStorm/inbox/`, the only place it reads from) that it reads by absolute path; the file is removed afterwards. `ext` only names the file (AVFoundation sniffs the container).
#[tauri::command]
async fn transcribe_audio(data: String, ext: String) -> Result<WhisperReply, String> {
    if ext.is_empty() || ext.len() > 5 || !ext.chars().all(|c| c.is_ascii_alphanumeric()) {
        return Err("invalid audio extension".to_string());
    }
    let bytes = STANDARD.decode(data).map_err(|e| e.to_string())?;
    tauri::async_runtime::spawn_blocking(move || {
        use std::os::unix::fs::OpenOptionsExt;
        let nanos = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_nanos()).unwrap_or(0);
        // WhisperStorm only reads files from the inbox next to its socket.
        let inbox = Path::new(&whisperstorm_socket_path()).with_file_name("inbox");
        std::fs::create_dir_all(&inbox).map_err(|e| e.to_string())?;
        let file = inbox.join(format!("pickynotes-rec-{}-{nanos}.{ext}", std::process::id()));
        let mut f = std::fs::OpenOptions::new().write(true).create_new(true).mode(0o600).open(&file).map_err(|e| e.to_string())?;
        let written = f.write_all(&bytes).and_then(|_| f.flush()).map_err(|e| e.to_string());
        drop(f);
        let reply = written.and_then(|_| transcribe_at(Path::new(&whisperstorm_socket_path()), &file, TRANSCRIBE_TIMEOUT));
        let _ = std::fs::remove_file(&file);
        reply
    })
    .await
    .map_err(|e| e.to_string())?
}

/// One newline-delimited JSON request/reply on the control socket.
fn exchange(path: &Path, request: &serde_json::Value, timeout: Duration) -> Result<WhisperReply, String> {
    let mut stream = match UnixStream::connect(path) {
        Ok(s) => s,
        Err(_) => return Ok(WhisperReply { ok: false, phase: None, text: None, error: Some(NOT_RUNNING.to_string()) }),
    };
    stream.set_read_timeout(Some(timeout)).map_err(|e| e.to_string())?;
    stream.set_write_timeout(Some(Duration::from_secs(5))).map_err(|e| e.to_string())?;
    let req = format!("{request}\n");
    stream.write_all(req.as_bytes()).map_err(|e| e.to_string())?;
    // Replies are newline-terminated; read one line instead of waiting for EOF.
    let mut buf = String::new();
    BufReader::new(&stream).read_line(&mut buf).map_err(|e| e.to_string())?;
    let parsed: serde_json::Value = serde_json::from_str(&buf).map_err(|e| e.to_string())?;
    Ok(WhisperReply {
        ok: parsed.get("ok").and_then(|v| v.as_bool()).unwrap_or(false),
        phase: parsed.get("phase").and_then(|v| v.as_str()).map(|s| s.to_string()),
        text: parsed.get("text").and_then(|v| v.as_str()).map(|s| s.to_string()),
        error: parsed.get("error").and_then(|v| v.as_str()).map(|s| s.to_string()),
    })
}

/// Plain-file second copy of every queued capture, so a lost IndexedDB cannot lose a note. One file per clientId, 0600.
fn outbox_dir(app: &AppHandle) -> Result<std::path::PathBuf, String> {
    Ok(app.path().app_data_dir().map_err(|e| e.to_string())?.join("outbox"))
}

/// The clientId becomes a file name: only [A-Za-z0-9_-]{1,64}, so it can never walk out of the outbox folder.
fn outbox_file(dir: &Path, client_id: &str) -> Result<std::path::PathBuf, String> {
    let ok = (1..=64).contains(&client_id.len()) && client_id.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_');
    if ok { Ok(dir.join(format!("{client_id}.json"))) } else { Err("invalid clientId".to_string()) }
}

/// Temp file with mode 0600, then rename: a crash leaves the old file or the new one, never half of it.
fn outbox_write_at(dir: &Path, client_id: &str, json: &str) -> Result<(), String> {
    use std::os::unix::fs::{OpenOptionsExt, PermissionsExt};
    let target = outbox_file(dir, client_id)?;
    std::fs::create_dir_all(dir).map_err(|e| e.to_string())?;
    std::fs::set_permissions(dir, std::fs::Permissions::from_mode(0o700)).map_err(|e| e.to_string())?;
    let tmp = dir.join(format!("{client_id}.tmp"));
    let mut f = std::fs::OpenOptions::new().write(true).create(true).truncate(true).mode(0o600).open(&tmp).map_err(|e| e.to_string())?;
    f.write_all(json.as_bytes()).and_then(|_| f.sync_all()).map_err(|e| e.to_string())?;
    std::fs::rename(&tmp, &target).map_err(|e| e.to_string())
}

/// Contents of every `<id>.json`; a missing folder is an empty outbox.
fn outbox_list_at(dir: &Path) -> Result<Vec<String>, String> {
    let Ok(entries) = std::fs::read_dir(dir) else { return Ok(vec![]) };
    Ok(entries
        .filter_map(|e| e.ok())
        .filter(|e| e.path().extension().is_some_and(|x| x == "json"))
        .filter_map(|e| std::fs::read_to_string(e.path()).ok())
        .collect())
}

/// Deleting a file that is already gone is fine.
fn outbox_delete_at(dir: &Path, client_id: &str) -> Result<(), String> {
    match std::fs::remove_file(outbox_file(dir, client_id)?) {
        Err(e) if e.kind() != std::io::ErrorKind::NotFound => Err(e.to_string()),
        _ => Ok(()),
    }
}

#[tauri::command]
fn outbox_write(app: AppHandle, client_id: String, json: String) -> Result<(), String> {
    outbox_write_at(&outbox_dir(&app)?, &client_id, &json)
}

#[tauri::command]
fn outbox_list(app: AppHandle) -> Result<Vec<String>, String> {
    outbox_list_at(&outbox_dir(&app)?)
}

#[tauri::command]
fn outbox_delete(app: AppHandle, client_id: String) -> Result<(), String> {
    outbox_delete_at(&outbox_dir(&app)?, &client_id)
}

/// Opens the outbox folder in Finder (created first, so the button works on an empty outbox).
#[tauri::command]
fn outbox_reveal(app: AppHandle) -> Result<(), String> {
    let dir = outbox_dir(&app)?;
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let status = std::process::Command::new("open").arg(&dir).status().map_err(|e| e.to_string())?;
    if status.success() { Ok(()) } else { Err(format!("open: {status}")) }
}

/// #15: the MAGOS vault inbox. Loose files in `~/MAGOS/raw/` are picked up by the MAGOS sorter (`vault:einsortieren`).
fn vault_inbox() -> std::path::PathBuf {
    std::path::PathBuf::from(std::env::var("HOME").unwrap_or_default()).join("MAGOS").join("raw")
}

/// Writes `<name>.md` and returns the file name used. The name is only [a-z0-9-]{1,80}, so it cannot leave the folder.
/// Never overwrites (`create_new`; a taken name gets `-2`, `-3`, ...) and never creates the inbox: a missing vault is an error, not a new folder.
fn vault_write_at(dir: &Path, name: &str, markdown: &str) -> Result<String, String> {
    let ok = (1..=80).contains(&name.len()) && name.bytes().all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-');
    if !ok {
        return Err("invalid note name".to_string());
    }
    if !dir.is_dir() {
        return Err(format!("Vault-Eingang fehlt: {}", dir.display()));
    }
    for n in 1..=99 {
        let file = if n == 1 { format!("{name}.md") } else { format!("{name}-{n}.md") };
        let path = dir.join(&file);
        match std::fs::OpenOptions::new().write(true).create_new(true).open(&path) {
            Ok(mut f) => {
                return match f.write_all(markdown.as_bytes()).and_then(|_| f.sync_all()) {
                    Ok(()) => Ok(file),
                    Err(e) => {
                        let _ = std::fs::remove_file(&path); // no half note for the sorter
                        Err(e.to_string())
                    }
                };
            }
            Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => continue,
            Err(e) => return Err(e.to_string()),
        }
    }
    Err("zu viele gleichnamige Notizen im Vault-Eingang".to_string())
}

#[tauri::command]
fn vault_write(name: String, markdown: String) -> Result<String, String> {
    vault_write_at(&vault_inbox(), &name, &markdown)
}

/// Export target: an absolute `.md`/`.html` path with an existing parent folder, as the save dialog hands it over. Anything else is refused.
fn export_path_ok(path: &Path) -> Result<(), String> {
    let ext_ok = path.extension().and_then(|e| e.to_str()).is_some_and(|e| e.eq_ignore_ascii_case("md") || e.eq_ignore_ascii_case("html"));
    if !path.is_absolute() || !ext_ok || path.to_string_lossy().contains('\0') || path.is_dir() {
        return Err("Ungültiger Exportpfad".to_string());
    }
    if !path.parent().is_some_and(|p| p.is_dir()) {
        return Err("Zielordner fehlt".to_string());
    }
    Ok(())
}

/// Writes an exported note to exactly the path the user chose in the save dialog (the dialog asked before overwriting). Writes one file, deletes and moves nothing.
#[tauri::command]
fn export_write(path: String, text: String) -> Result<(), String> {
    let path = std::path::PathBuf::from(path);
    export_path_ok(&path)?;
    std::fs::write(&path, text).map_err(|e| format!("{}: {e}", path.display()))
}

/// Notes in the vault: `$PICKY_VAULT_DIR/wiki/Notizen` (tests), else `~/MAGOS/wiki/Notizen`. The only vault folder the app writes besides the inbox.
fn notes_dir() -> std::path::PathBuf {
    let root = std::env::var("PICKY_VAULT_DIR").map(std::path::PathBuf::from).unwrap_or_else(|_| std::path::PathBuf::from(std::env::var("HOME").unwrap_or_default()).join("MAGOS"));
    root.join("wiki").join("Notizen")
}

/// A plain `.md` file name directly in the folder: no separator, no hidden file, no NUL. Umlauts and spaces (files Hape made by hand) are fine.
fn note_name_ok(name: &str) -> bool {
    (4..=200).contains(&name.len()) && name.ends_with(".md") && !name.starts_with('.') && !name.contains(['/', '\\', '\0'])
}

fn note_path(dir: &Path, name: &str) -> Result<std::path::PathBuf, String> {
    if note_name_ok(name) { Ok(dir.join(name)) } else { Err(format!("Ungültiger Dateiname: {name}")) }
}

#[derive(serde::Serialize, Debug, PartialEq)]
struct WikiEntry {
    name: String,
    mtime: f64,
    head: String,
}

/// Every `.md` file, newest first, with its first 400 characters; a missing folder is an empty list.
fn notes_list_at(dir: &Path) -> Result<Vec<WikiEntry>, String> {
    let rd = match std::fs::read_dir(dir) {
        Ok(rd) => rd,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(vec![]),
        Err(e) => return Err(e.to_string()),
    };
    let mut out = vec![];
    for entry in rd.flatten() {
        let name = entry.file_name().to_string_lossy().into_owned();
        let meta = match entry.metadata() { Ok(m) if m.is_file() => m, _ => continue };
        if !note_name_ok(&name) { continue; }
        let mtime = meta.modified().ok().and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok()).map(|d| d.as_millis() as f64).unwrap_or(0.0);
        let text = std::fs::read_to_string(entry.path()).unwrap_or_default();
        out.push(WikiEntry { name, mtime, head: text.chars().take(400).collect() });
    }
    out.sort_by(|a, b| b.mtime.total_cmp(&a.mtime));
    Ok(out)
}

fn notes_read_at(dir: &Path, name: &str) -> Result<String, String> {
    std::fs::read_to_string(note_path(dir, name)?).map_err(|e| e.to_string())
}

/// Replaces the content: temp file in the same folder, then rename, so a crash never leaves half a note.
fn notes_write_at(dir: &Path, name: &str, text: &str) -> Result<(), String> {
    let path = note_path(dir, name)?;
    std::fs::create_dir_all(dir).map_err(|e| e.to_string())?;
    let tmp = dir.join(format!(".{name}.tmp"));
    std::fs::write(&tmp, text).map_err(|e| e.to_string())?;
    std::fs::rename(&tmp, &path).map_err(|e| e.to_string())
}

/// Creates `<base>.md`, or `-2`, `-3` ... when taken; never overwrites. `base` is a slug ([a-z0-9-]).
fn notes_create_at(dir: &Path, base: &str, text: &str) -> Result<String, String> {
    let ok = (1..=100).contains(&base.len()) && !base.starts_with('-') && base.bytes().all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-');
    if !ok {
        return Err(format!("Ungültiger Slug: {base}"));
    }
    std::fs::create_dir_all(dir).map_err(|e| e.to_string())?;
    for n in 1..1000 {
        let file = if n == 1 { format!("{base}.md") } else { format!("{base}-{n}.md") };
        match std::fs::OpenOptions::new().write(true).create_new(true).open(dir.join(&file)) {
            Ok(mut f) => return f.write_all(text.as_bytes()).map(|_| file).map_err(|e| e.to_string()),
            Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => continue,
            Err(e) => return Err(e.to_string()),
        }
    }
    Err(format!("Kein freier Dateiname für {base}"))
}

#[tauri::command]
fn notes_list() -> Result<Vec<WikiEntry>, String> {
    notes_list_at(&notes_dir())
}

#[tauri::command]
fn notes_read(name: String) -> Result<String, String> {
    notes_read_at(&notes_dir(), &name)
}

#[tauri::command]
fn notes_write(name: String, text: String) -> Result<(), String> {
    notes_write_at(&notes_dir(), &name, &text)
}

#[tauri::command]
fn notes_create(base: String, text: String) -> Result<String, String> {
    notes_create_at(&notes_dir(), &base, &text)
}

/// #16: an iCalendar text becomes a 0600 temp file. It stays until the OS clears the temp folder: the calendar app reads it after `open` has returned.
fn ics_write_at(dir: &Path, ics: &str) -> Result<std::path::PathBuf, String> {
    use std::os::unix::fs::OpenOptionsExt;
    if !ics.starts_with("BEGIN:VCALENDAR") {
        return Err("kein iCalendar".to_string());
    }
    let nanos = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_nanos()).unwrap_or(0);
    let file = dir.join(format!("pickynotes-termin-{}-{nanos}.ics", std::process::id()));
    let mut f = std::fs::OpenOptions::new().write(true).create_new(true).mode(0o600).open(&file).map_err(|e| e.to_string())?;
    f.write_all(ics.as_bytes()).and_then(|_| f.sync_all()).map_err(|e| e.to_string())?;
    Ok(file)
}

/// Opens the event in the default calendar app, which asks before adding it.
#[tauri::command]
fn open_ics(ics: String) -> Result<(), String> {
    let file = ics_write_at(&std::env::temp_dir(), &ics)?;
    let status = std::process::Command::new("open").arg(&file).status().map_err(|e| e.to_string())?;
    if status.success() { Ok(()) } else { Err(format!("open: {status}")) }
}

/// Second on-disk copy of every open note (one `<id>.json` per note id): same helpers and guarantees as the outbox (id whitelist, 0600, temp+rename).
fn drafts_dir(app: &AppHandle) -> Result<std::path::PathBuf, String> {
    Ok(app.path().app_data_dir().map_err(|e| e.to_string())?.join("drafts"))
}

#[tauri::command]
fn drafts_write(app: AppHandle, id: String, json: String) -> Result<(), String> {
    outbox_write_at(&drafts_dir(&app)?, &id, &json)
}

#[tauri::command]
fn drafts_list(app: AppHandle) -> Result<Vec<String>, String> {
    outbox_list_at(&drafts_dir(&app)?)
}

#[tauri::command]
fn drafts_delete(app: AppHandle, id: String) -> Result<(), String> {
    outbox_delete_at(&drafts_dir(&app)?, &id)
}

/// Dock / menu-bar choices. Rust reads them at launch (the webview is not up yet), so they live in a small JSON file, not localStorage.
#[derive(serde::Serialize, serde::Deserialize, Debug, PartialEq, Clone, Copy)]
#[serde(default)]
struct ShellPrefs {
    dock: bool,
    tray: bool,
}

impl Default for ShellPrefs {
    fn default() -> Self {
        Self { dock: true, tray: false }
    }
}

/// A missing field takes its default; unreadable JSON falls back to all defaults.
fn parse_prefs(raw: &str) -> ShellPrefs {
    serde_json::from_str(raw).unwrap_or_default()
}

fn prefs_path(app: &AppHandle) -> Result<std::path::PathBuf, String> {
    Ok(app.path().app_config_dir().map_err(|e| e.to_string())?.join("shell-prefs.json"))
}

fn load_prefs(app: &AppHandle) -> ShellPrefs {
    prefs_path(app).ok().and_then(|p| std::fs::read_to_string(p).ok()).map(|s| parse_prefs(&s)).unwrap_or_default()
}

fn save_prefs(app: &AppHandle, prefs: ShellPrefs) -> Result<(), String> {
    let path = prefs_path(app)?;
    std::fs::create_dir_all(path.parent().ok_or("no config dir")?).map_err(|e| e.to_string())?;
    std::fs::write(path, serde_json::to_string(&prefs).map_err(|e| e.to_string())?).map_err(|e| e.to_string())
}

/// Dock off = Accessory policy: no Dock icon and gone from Cmd+Tab. macOS only.
fn apply_dock(app: &AppHandle, visible: bool) -> Result<(), String> {
    #[cfg(target_os = "macos")]
    app.set_activation_policy(if visible { tauri::ActivationPolicy::Regular } else { tauri::ActivationPolicy::Accessory }).map_err(|e| e.to_string())?;
    #[cfg(not(target_os = "macos"))]
    let _ = (app, visible);
    Ok(())
}

const TRAY_ID: &str = "main-tray";
const APP_QUIT_ID: &str = "app-quit";

#[derive(Debug, PartialEq)]
enum MenuAction {
    Toggle,
    Settings,
    Quit,
}

fn menu_action(id: &str) -> Option<MenuAction> {
    match id {
        "toggle" => Some(MenuAction::Toggle),
        "settings" => Some(MenuAction::Settings),
        "quit" => Some(MenuAction::Quit),
        _ => None,
    }
}

fn show_main(app: &AppHandle) {
    if let Some(w) = app.get_webview_window("main") {
        prepare_overlay(&w);
        let _ = w.show();
        let _ = w.unminimize();
        let _ = w.set_focus();
    }
}

/// Hide when visible and focused, otherwise bring to the front (same rule as the show/hide hotkey).
fn toggle_main(app: &AppHandle) {
    match app.get_webview_window("main") {
        Some(w) if w.is_visible().unwrap_or(false) && w.is_focused().unwrap_or(false) => {
            let _ = w.hide();
        }
        _ => show_main(app),
    }
}

fn apply_tray(app: &AppHandle, visible: bool) -> tauri::Result<()> {
    // One tray for the whole run, only shown/hidden: building it again would register the menu handlers again.
    if let Some(tray) = app.tray_by_id(TRAY_ID) {
        return tray.set_visible(visible);
    }
    if !visible {
        return Ok(());
    }
    let menu = Menu::with_items(
        app,
        &[
            &MenuItem::with_id(app, "toggle", "Anzeigen/Verbergen", true, None::<&str>)?,
            &MenuItem::with_id(app, "settings", "Einstellungen", true, None::<&str>)?,
            &PredefinedMenuItem::separator(app)?,
            &MenuItem::with_id(app, "quit", "Beenden", true, None::<&str>)?,
        ],
    )?;
    let mut tray = TrayIconBuilder::with_id(TRAY_ID)
        .menu(&menu)
        .show_menu_on_left_click(false)
        .on_menu_event(|app, e| match menu_action(e.id.as_ref()) {
            Some(MenuAction::Toggle) => toggle_main(app),
            Some(MenuAction::Settings) => {
                show_main(app);
                let _ = app.emit("picky:open-settings", ());
            }
            Some(MenuAction::Quit) => request_quit(app),
            None => {}
        })
        .on_tray_icon_event(|tray, e| {
            if let TrayIconEvent::Click { button: MouseButton::Left, button_state: MouseButtonState::Up, .. } = e {
                toggle_main(tray.app_handle());
            }
        });
    if let Some(icon) = app.default_window_icon() {
        tray = tray.icon(icon.clone());
    }
    tray.build(app)?;
    Ok(())
}

static QUIT_REQUESTED: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);

/// True only for the first quit request, so a second trigger (tray plus Cmd+Q) does not start a second timer.
fn first_quit(flag: &std::sync::atomic::AtomicBool) -> bool {
    !flag.swap(true, std::sync::atomic::Ordering::SeqCst)
}

/// Quits after the webview wrote its pending notes (it answers "picky:quit" with `quit_app`);
/// quits anyway after a few seconds when it does not answer.
fn request_quit(app: &AppHandle) {
    if !first_quit(&QUIT_REQUESTED) {
        return;
    }
    if app.emit("picky:quit", ()).is_err() {
        return app.exit(0);
    }
    let app = app.clone();
    std::thread::spawn(move || {
        std::thread::sleep(Duration::from_secs(4));
        app.exit(0);
    });
}

#[tauri::command]
fn quit_app(app: AppHandle) {
    app.exit(0);
}

#[tauri::command]
fn set_dock_visible(app: AppHandle, visible: bool) -> Result<(), String> {
    apply_dock(&app, visible)?;
    if let Some(w) = app.get_webview_window("main") {
        prepare_overlay(&w); // the activation policy change can reset the window's Space behavior
    }
    save_prefs(&app, ShellPrefs { dock: visible, ..load_prefs(&app) })
}

#[tauri::command]
fn set_tray_visible(app: AppHandle, visible: bool) -> Result<(), String> {
    apply_tray(&app, visible).map_err(|e| e.to_string())?;
    save_prefs(&app, ShellPrefs { tray: visible, ..load_prefs(&app) })
}

/// Collection behavior that lets the window sit on any Space, including another app's fullscreen Space.
/// CanJoinAllSpaces and MoveToActiveSpace exclude each other, and FullScreenAuxiliary excludes FullScreenPrimary/None, so those are cleared first.
#[cfg(target_os = "macos")]
fn overlay_behavior(current: objc2_app_kit::NSWindowCollectionBehavior) -> objc2_app_kit::NSWindowCollectionBehavior {
    use objc2_app_kit::NSWindowCollectionBehavior as B;
    (current - B::MoveToActiveSpace - B::FullScreenPrimary - B::FullScreenNone) | B::CanJoinAllSpaces | B::FullScreenAuxiliary
}

/// One step under NSFloatingWindowLevel: still above normal windows and fullscreen Spaces, but under WhisperStorm's overlay (floating level).
#[cfg(target_os = "macos")]
fn overlay_level() -> objc2_app_kit::NSWindowLevel {
    objc2_app_kit::NSFloatingWindowLevel - 1
}

const DEFAULT_CORNER_RADIUS: u32 = 12;
static CORNER_RADIUS: std::sync::atomic::AtomicU32 = std::sync::atomic::AtomicU32::new(DEFAULT_CORNER_RADIUS);

/// The CSS `--window-radius` arrives from the webview: NaN falls back to the default, the rest is clamped to 0..=32 px.
fn clamp_radius(px: f64) -> u32 {
    if px.is_nan() { DEFAULT_CORNER_RADIUS } else { px.clamp(0.0, 32.0).round() as u32 }
}

#[tauri::command]
fn set_corner_radius(app: AppHandle, px: f64) {
    CORNER_RADIUS.store(clamp_radius(px), std::sync::atomic::Ordering::Relaxed);
    if let Some(w) = app.get_webview_window("main") {
        prepare_overlay(&w);
    }
}

/// Turns tao's NSWindow into a non-activating NSPanel in place. A plain NSWindow of a Regular (Dock) app is not shown over another app's
/// fullscreen Space even with FullScreenAuxiliary (measured: Accessory window shows, Regular window does not, Regular NSPanel does).
/// NSPanel and NSWindow have the same instance size (520 bytes), so swapping the class of the live object is safe; the new class keeps
/// tao's `focusable` ivar so tao's later ivar access still finds it. Idempotent.
#[cfg(target_os = "macos")]
fn make_panel(ns: &objc2_app_kit::NSWindow) -> &objc2_app_kit::NSPanel {
    use objc2::runtime::{AnyClass, AnyObject, Bool, ClassBuilder, NSObjectProtocol, Sel};
    use objc2::{ClassType, sel};
    use objc2_app_kit::{NSPanel, NSWindowStyleMask};
    use std::sync::OnceLock;
    static CLASS: OnceLock<&'static AnyClass> = OnceLock::new();
    unsafe extern "C-unwind" fn yes(_: &AnyObject, _: Sel) -> Bool {
        Bool::YES
    }
    let class = *CLASS.get_or_init(|| {
        let mut b = ClassBuilder::new(c"PickyPanel", NSPanel::class()).expect("PickyPanel registered twice");
        b.add_ivar::<Bool>(c"focusable");
        // SAFETY: the signatures match canBecomeKeyWindow/canBecomeMainWindow (-> BOOL).
        unsafe {
            b.add_method(sel!(canBecomeKeyWindow), yes as unsafe extern "C-unwind" fn(_, _) -> _);
            b.add_method(sel!(canBecomeMainWindow), yes as unsafe extern "C-unwind" fn(_, _) -> _);
        }
        b.register()
    });
    let obj = ns as *const _ as *mut AnyObject;
    // SAFETY: same instance size as the original class (see above); the object stays alive and is only touched on the main thread.
    unsafe {
        if !ns.isKindOfClass(class) {
            objc2::ffi::object_setClass(obj, class as *const AnyClass);
        }
        ns.setStyleMask(ns.styleMask() | NSWindowStyleMask::NonactivatingPanel);
        &*(obj as *const NSPanel)
    }
}

/// Makes the window able to appear over fullscreen apps (panel + collection behavior + floating level). Call it every time the window
/// is shown and after the activation policy changed: macOS drops or ignores these settings across hide/show and Regular/Accessory
/// switches, so setting them once at launch was not enough. Runs on the main thread, as AppKit requires.
fn prepare_overlay(window: &tauri::WebviewWindow) {
    #[cfg(target_os = "macos")]
    {
        use objc2_app_kit::{NSColor, NSWindow};
        let w = window.clone();
        let _ = window.run_on_main_thread(move || {
            if let Ok(ptr) = w.ns_window() {
                // SAFETY: ns_window() is the live NSWindow of this webview window and we are on the main thread.
                let ns = unsafe { &*(ptr as *const NSWindow) };
                let panel = make_panel(ns);
                panel.setFloatingPanel(true); // writes the floating level itself, so setLevel below has to come after it
                panel.setHidesOnDeactivate(false);
                panel.setBecomesKeyOnlyIfNeeded(false);
                ns.setCollectionBehavior(overlay_behavior(ns.collectionBehavior()));
                ns.setLevel(overlay_level());
                // Rounded corners without private API: transparent window, content view clipped by its layer; the opaque WKWebView sits inside the clip.
                ns.setOpaque(false);
                ns.setBackgroundColor(Some(&NSColor::clearColor()));
                if let Some(view) = ns.contentView() {
                    view.setWantsLayer(true);
                    if let Some(layer) = view.layer() {
                        layer.setCornerRadius(CORNER_RADIUS.load(std::sync::atomic::Ordering::Relaxed) as f64);
                        layer.setMasksToBounds(true);
                    }
                }
                ns.invalidateShadow();
            }
        });
    }
    #[cfg(not(target_os = "macos"))]
    let _ = window;
}

/// Shows, unminimizes and focuses the main window with the overlay settings re-applied (the JS hotkey handlers call this instead of the window API).
#[tauri::command]
fn show_main_window(app: AppHandle) {
    show_main(&app);
}

pub fn run() {
    tauri::Builder::default()
        // Not the default menu: its "Close Window" (Cmd+W) would hide the window before the webview sees the key, and Cmd+W closes a tab here.
        .menu(|h| {
            let edit = Submenu::with_items(
                h,
                "Bearbeiten",
                true,
                &[
                    &PredefinedMenuItem::undo(h, None)?,
                    &PredefinedMenuItem::redo(h, None)?,
                    &PredefinedMenuItem::separator(h)?,
                    &PredefinedMenuItem::cut(h, None)?,
                    &PredefinedMenuItem::copy(h, None)?,
                    &PredefinedMenuItem::paste(h, None)?,
                    &PredefinedMenuItem::select_all(h, None)?,
                ],
            )?;
            let app = Submenu::with_items(h, "pickyNotes", true, &[&PredefinedMenuItem::hide(h, None)?, &MenuItem::with_id(h, APP_QUIT_ID, "pickyNotes beenden", true, Some("CmdOrCtrl+Q"))?])?;
            Menu::with_items(h, &[&app, &edit])
        })
        // Cmd+Q goes through request_quit like the tray: the predefined quit item would exit before pending notes are written.
        .on_menu_event(|app, e| {
            if e.id.as_ref() == APP_QUIT_ID {
                request_quit(app);
            }
        })
        .plugin(tauri_plugin_global_shortcut::Builder::new().build())
        .plugin(tauri_plugin_dialog::init())
        .invoke_handler(tauri::generate_handler![keychain_get, keychain_set, screenshot, whisperstorm, set_dock_visible, set_tray_visible, show_main_window, outbox_write, outbox_list, outbox_delete, outbox_reveal, drafts_write, drafts_list, drafts_delete, set_corner_radius, transcribe_audio, vault_write, vault_token_set, vault_token_present, vault_post, open_ics, notes_list, notes_read, notes_write, notes_create, export_write, quit_app])
        .on_window_event(|window, event| {
            // Keep running in the background so the global hotkey can bring the window back.
            if let WindowEvent::CloseRequested { api, .. } = event {
                api.prevent_close();
                let _ = window.hide();
            }
        })
        .setup(|app| {
            let prefs = load_prefs(app.handle());
            // A failed dock/tray apply must not stop the app from starting.
            if let Err(e) = apply_dock(app.handle(), prefs.dock) {
                eprintln!("dock: {e}");
            }
            // After apply_dock: the activation policy comes first, then the window settings.
            if let Some(w) = app.get_webview_window("main") {
                prepare_overlay(&w);
            }
            if let Err(e) = apply_tray(app.handle(), prefs.tray) {
                eprintln!("tray: {e}");
            }
            Ok(())
        })
        .run(tauri::generate_context!())
        .expect("error while running pickyNotes");
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn export_writes_only_the_chosen_file_and_refuses_odd_paths() {
        let dir = std::env::temp_dir().join(format!("picky-export-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let file = dir.join("notiz.html");
        export_write(file.to_string_lossy().into_owned(), "<p>x</p>".to_string()).unwrap();
        assert_eq!(std::fs::read_to_string(&file).unwrap(), "<p>x</p>");
        assert!(export_write("relativ.md".to_string(), "x".to_string()).is_err());
        assert!(export_write(dir.join("notiz.txt").to_string_lossy().into_owned(), "x".to_string()).is_err());
        assert!(export_write(dir.join("fehlt").join("a.md").to_string_lossy().into_owned(), "x".to_string()).is_err());
        assert!(export_write(dir.to_string_lossy().into_owned(), "x".to_string()).is_err());
        assert_eq!(std::fs::read_dir(&dir).unwrap().count(), 1);
        std::fs::remove_dir_all(&dir).unwrap();
    }
    use std::os::unix::net::UnixListener;

    fn temp_sock(name: &str) -> std::path::PathBuf {
        let dir = std::env::temp_dir().join(format!("picky-ws-{}-{name}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        dir.join("c.sock")
    }

    /// A fake WhisperStorm: records the request line it receives and answers with `reply`.
    fn fake_server(sock: &Path, reply: &str) -> std::thread::JoinHandle<String> {
        let listener = UnixListener::bind(sock).unwrap();
        let reply = reply.to_string();
        std::thread::spawn(move || {
            let (mut s, _) = listener.accept().unwrap();
            s.set_read_timeout(Some(Duration::from_secs(5))).unwrap();
            let mut line = String::new();
            BufReader::new(s.try_clone().unwrap()).read_line(&mut line).unwrap();
            writeln!(s, "{reply}").unwrap();
            line
        })
    }

    #[test]
    fn shell_prefs_default_when_missing_corrupt_or_partial() {
        assert_eq!(ShellPrefs::default(), ShellPrefs { dock: true, tray: false });
        assert_eq!(parse_prefs(""), ShellPrefs::default());
        assert_eq!(parse_prefs("{not json"), ShellPrefs::default());
        assert_eq!(parse_prefs(r#"{"tray":true}"#), ShellPrefs { dock: true, tray: true });
        assert_eq!(parse_prefs(r#"{"dock":false}"#), ShellPrefs { dock: false, tray: false });
    }

    #[test]
    fn shell_prefs_round_trip() {
        let p = ShellPrefs { dock: false, tray: true };
        assert_eq!(parse_prefs(&serde_json::to_string(&p).unwrap()), p);
    }

    #[test]
    fn quit_request_counts_only_once() {
        let flag = std::sync::atomic::AtomicBool::new(false);
        assert!(first_quit(&flag));
        assert!(!first_quit(&flag));
        assert!(!first_quit(&flag));
    }

    #[test]
    fn tray_menu_ids_map_to_actions() {
        assert_eq!(menu_action("toggle"), Some(MenuAction::Toggle));
        assert_eq!(menu_action("settings"), Some(MenuAction::Settings));
        assert_eq!(menu_action("quit"), Some(MenuAction::Quit));
        assert_eq!(menu_action("other"), None);
    }

    #[test]
    fn start_deadline_outlasts_the_30s_swift_start_wait() {
        assert!(read_timeout("start") > Duration::from_secs(30));
        assert!(read_timeout("stop") > read_timeout("start"));
        assert_eq!(read_timeout("status"), Duration::from_secs(5));
    }

    #[test]
    fn whisperstorm_at_sends_the_request_line_and_parses_the_reply() {
        let sock = temp_sock("roundtrip");
        let server = fake_server(&sock, r#"{"ok":true,"phase":"success","text":"Hallo Welt"}"#);
        let reply = whisperstorm_at(&sock, "stop").unwrap();
        assert_eq!(server.join().unwrap(), "{\"cmd\":\"stop\"}\n");
        assert_eq!(reply, WhisperReply { ok: true, phase: Some("success".into()), text: Some("Hallo Welt".into()), error: None });
        let _ = std::fs::remove_dir_all(sock.parent().unwrap());
    }

    #[test]
    fn whisperstorm_at_returns_on_the_newline_without_waiting_for_eof() {
        let sock = temp_sock("newline");
        let listener = UnixListener::bind(&sock).unwrap();
        let server = std::thread::spawn(move || {
            let (mut s, _) = listener.accept().unwrap();
            let mut line = String::new();
            BufReader::new(s.try_clone().unwrap()).read_line(&mut line).unwrap();
            s.write_all(b"{\"ok\":true,\"phase\":\"idle\"}\n").unwrap();
            // Keep the connection open: the client must not depend on EOF.
            std::thread::sleep(Duration::from_secs(3));
        });
        let started = std::time::Instant::now();
        let reply = whisperstorm_at(&sock, "status").unwrap();
        assert!(started.elapsed() < Duration::from_secs(2));
        assert_eq!(reply, WhisperReply { ok: true, phase: Some("idle".into()), text: None, error: None });
        server.join().unwrap();
        let _ = std::fs::remove_dir_all(sock.parent().unwrap());
    }

    #[test]
    fn whisperstorm_at_missing_socket_answers_with_the_user_facing_error() {
        let reply = whisperstorm_at(Path::new("/tmp/picky-ws-no-such-socket-xyz"), "status").unwrap();
        assert_eq!(reply, WhisperReply { ok: false, phase: None, text: None, error: Some("WhisperStorm läuft nicht".into()) });
    }

    #[test]
    fn transcribe_at_sends_the_contract_line_and_returns_the_text() {
        let sock = temp_sock("transcribe");
        let server = fake_server(&sock, r#"{"ok":true,"phase":"success","text":"Hallo Aufnahme"}"#);
        let reply = transcribe_at(&sock, Path::new("/tmp/a b/rec.m4a"), Duration::from_secs(5)).unwrap();
        assert_eq!(server.join().unwrap(), "{\"cmd\":\"transcribe\",\"path\":\"/tmp/a b/rec.m4a\"}\n");
        assert_eq!(reply, WhisperReply { ok: true, phase: Some("success".into()), text: Some("Hallo Aufnahme".into()), error: None });
        let _ = std::fs::remove_dir_all(sock.parent().unwrap());
    }

    #[test]
    fn transcribe_at_passes_an_error_reply_through() {
        let sock = temp_sock("transcribe-err");
        let server = fake_server(&sock, r#"{"ok":false,"phase":"error","error":"Datei nicht lesbar"}"#);
        let reply = transcribe_at(&sock, Path::new("/tmp/x.m4a"), Duration::from_secs(5)).unwrap();
        server.join().unwrap();
        assert_eq!(reply, WhisperReply { ok: false, phase: Some("error".into()), text: None, error: Some("Datei nicht lesbar".into()) });
        let _ = std::fs::remove_dir_all(sock.parent().unwrap());
    }

    #[test]
    fn transcribe_at_without_whisperstorm_is_the_not_running_error() {
        let reply = transcribe_at(Path::new("/tmp/picky-ws-no-such-socket-xyz"), Path::new("/tmp/x.m4a"), Duration::from_secs(5)).unwrap();
        assert_eq!(reply.error.as_deref(), Some(NOT_RUNNING));
        assert!(!reply.ok);
    }

    #[test]
    fn transcribe_at_times_out_when_the_server_never_answers() {
        let sock = temp_sock("transcribe-timeout");
        let listener = UnixListener::bind(&sock).unwrap();
        let server = std::thread::spawn(move || {
            let (s, _) = listener.accept().unwrap();
            std::thread::sleep(Duration::from_millis(600));
            drop(s);
        });
        assert!(transcribe_at(&sock, Path::new("/tmp/x.m4a"), Duration::from_millis(100)).is_err());
        server.join().unwrap();
        assert_eq!(TRANSCRIBE_TIMEOUT, Duration::from_secs(120));
        let _ = std::fs::remove_dir_all(sock.parent().unwrap());
    }

    fn temp_dir(name: &str) -> std::path::PathBuf {
        std::env::temp_dir().join(format!("picky-outbox-{}-{name}", std::process::id()))
    }

    #[test]
    fn vault_post_rejects_a_non_http_url_before_touching_the_keychain() {
        assert!(vault_post_blocking("file:///etc/passwd", "text/plain", "").unwrap_err().contains("http"));
    }

    #[test]
    fn vault_write_never_overwrites_never_creates_the_inbox_and_keeps_names_inside() {
        let dir = temp_dir("vault");
        let _ = std::fs::remove_dir_all(&dir);
        assert!(vault_write_at(&dir, "2026-11-12-0900-idee", "a").unwrap_err().contains("Vault-Eingang fehlt"));
        assert!(!dir.exists(), "a missing vault is not created");
        std::fs::create_dir_all(&dir).unwrap();
        assert_eq!(vault_write_at(&dir, "2026-11-12-0900-idee", "eins").unwrap(), "2026-11-12-0900-idee.md");
        assert_eq!(vault_write_at(&dir, "2026-11-12-0900-idee", "zwei").unwrap(), "2026-11-12-0900-idee-2.md");
        assert_eq!(std::fs::read_to_string(dir.join("2026-11-12-0900-idee.md")).unwrap(), "eins");
        assert_eq!(std::fs::read_to_string(dir.join("2026-11-12-0900-idee-2.md")).unwrap(), "zwei");
        for bad in ["", "../x", "a/b", "a.md", "A", "a b", ".", &"a".repeat(81)] {
            assert!(vault_write_at(&dir, bad, "x").is_err(), "{bad:?}");
        }
        assert_eq!(std::fs::read_dir(&dir).unwrap().count(), 2);
        let _ = std::fs::remove_dir_all(&dir);
    }

    /// Opt-in (`cargo test -- --ignored`): writes one note into the real `~/MAGOS/raw/` and takes exactly that file out again.
    #[test]
    #[ignore]
    fn vault_inbox_on_this_mac_takes_a_note() {
        let file = vault_write_at(&vault_inbox(), "pickynotes-selbsttest", "Selbsttest pickyNotes\n").unwrap();
        let path = vault_inbox().join(&file);
        assert_eq!(std::fs::read_to_string(&path).unwrap(), "Selbsttest pickyNotes\n");
        std::fs::remove_file(&path).unwrap();
    }

    #[test]
    fn ics_file_is_written_0600_with_ics_extension_and_rejects_other_text() {
        use std::os::unix::fs::PermissionsExt;
        let dir = temp_dir("ics");
        std::fs::create_dir_all(&dir).unwrap();
        let ics = "BEGIN:VCALENDAR\r\nEND:VCALENDAR\r\n";
        let file = ics_write_at(&dir, ics).unwrap();
        assert_eq!(file.extension().unwrap(), "ics");
        assert_eq!(std::fs::read_to_string(&file).unwrap(), ics);
        assert_eq!(std::fs::metadata(&file).unwrap().permissions().mode() & 0o777, 0o600);
        assert!(ics_write_at(&dir, "#!/bin/sh").is_err());
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn outbox_round_trip_with_mode_0600_and_no_temp_leftovers() {
        use std::os::unix::fs::PermissionsExt;
        let dir = temp_dir("rt");
        outbox_write_at(&dir, "abc-123_X", r#"{"input":{}}"#).unwrap();
        outbox_write_at(&dir, "abc-123_X", r#"{"input":{"v":2}}"#).unwrap(); // overwrite
        assert_eq!(outbox_list_at(&dir).unwrap(), vec![r#"{"input":{"v":2}}"#.to_string()]);
        let mode = |p: &Path| std::fs::metadata(p).unwrap().permissions().mode() & 0o777;
        assert_eq!(mode(&dir.join("abc-123_X.json")), 0o600);
        assert_eq!(mode(&dir), 0o700);
        assert_eq!(std::fs::read_dir(&dir).unwrap().count(), 1);
        outbox_delete_at(&dir, "abc-123_X").unwrap();
        assert!(outbox_list_at(&dir).unwrap().is_empty());
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn outbox_rejects_client_ids_that_could_leave_the_folder() {
        let dir = temp_dir("bad");
        for bad in ["", "../x", "a/b", "a.b", "a b", "ä", &"a".repeat(65)] {
            assert!(outbox_write_at(&dir, bad, "{}").is_err(), "{bad:?}");
            assert!(outbox_delete_at(&dir, bad).is_err(), "{bad:?}");
        }
        assert!(!dir.exists());
        assert!(outbox_write_at(&dir, &"a".repeat(64), "{}").is_ok());
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn outbox_missing_folder_lists_empty_and_deleting_a_missing_file_is_ok() {
        let dir = temp_dir("none");
        assert!(outbox_list_at(&dir).unwrap().is_empty());
        assert!(outbox_delete_at(&dir, "nope").is_ok());
    }

    #[test]
    fn drafts_keep_the_outbox_guarantees_in_their_own_folder() {
        use std::os::unix::fs::PermissionsExt;
        let dir = temp_dir("drafts").join("drafts");
        outbox_write_at(&dir, "note-1", r#"{"id":"note-1","text":"a"}"#).unwrap();
        outbox_write_at(&dir, "note-1", r#"{"id":"note-1","text":"ab"}"#).unwrap();
        assert_eq!(outbox_list_at(&dir).unwrap(), vec![r#"{"id":"note-1","text":"ab"}"#.to_string()]);
        assert_eq!(std::fs::metadata(dir.join("note-1.json")).unwrap().permissions().mode() & 0o777, 0o600);
        assert_eq!(std::fs::read_dir(&dir).unwrap().count(), 1, "no .tmp leftover");
        assert!(outbox_write_at(&dir, "../x", "{}").is_err());
        outbox_delete_at(&dir, "note-1").unwrap();
        assert!(outbox_list_at(&dir).unwrap().is_empty());
        let _ = std::fs::remove_dir_all(dir.parent().unwrap());
    }

    #[test]
    fn notes_folder_create_write_list_and_name_checks() {
        let dir = temp_dir("notes").join("wiki").join("Notizen");
        assert!(notes_list_at(&dir).unwrap().is_empty(), "missing folder lists empty");
        assert_eq!(notes_create_at(&dir, "einkauf", "# Einkauf\n").unwrap(), "einkauf.md");
        assert_eq!(notes_create_at(&dir, "einkauf", "anders").unwrap(), "einkauf-2.md");
        assert_eq!(notes_read_at(&dir, "einkauf.md").unwrap(), "# Einkauf\n");
        notes_write_at(&dir, "einkauf.md", "neu ä\n").unwrap();
        assert_eq!(notes_read_at(&dir, "einkauf.md").unwrap(), "neu ä\n");
        std::fs::write(dir.join("Von Hand.md"), "extern").unwrap();
        std::fs::write(dir.join("bild.png"), "x").unwrap();
        std::fs::write(dir.join(".versteckt.md"), "x").unwrap();
        let mut names: Vec<String> = notes_list_at(&dir).unwrap().into_iter().map(|e| e.name).collect();
        names.sort();
        assert_eq!(names, vec!["Von Hand.md", "einkauf-2.md", "einkauf.md"]);
        for bad in ["../x.md", "a/b.md", "..\\x.md", ".h.md", "x.txt"] {
            assert!(notes_write_at(&dir, bad, "x").is_err(), "{bad}");
            assert!(notes_read_at(&dir, bad).is_err(), "{bad}");
        }
        assert!(notes_create_at(&dir, "../x", "x").is_err());
        assert!(!dir.parent().unwrap().join("x.md").exists());
        let _ = std::fs::remove_dir_all(dir.parent().unwrap().parent().unwrap());
    }

    #[test]
    fn corner_radius_is_clamped_and_nan_falls_back() {
        assert_eq!(clamp_radius(12.4), 12);
        assert_eq!(clamp_radius(-5.0), 0);
        assert_eq!(clamp_radius(999.0), 32);
        assert_eq!(clamp_radius(f64::NAN), DEFAULT_CORNER_RADIUS);
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn overlay_level_is_one_under_the_floating_level_and_above_normal_windows() {
        use objc2_app_kit::{NSFloatingWindowLevel, NSNormalWindowLevel};
        assert_eq!(overlay_level(), NSFloatingWindowLevel - 1);
        assert_eq!(overlay_level(), 2);
        assert!(NSNormalWindowLevel < overlay_level());
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn overlay_behavior_joins_all_spaces_as_fullscreen_auxiliary_and_keeps_unrelated_bits() {
        use objc2_app_kit::NSWindowCollectionBehavior as B;
        let start = B::MoveToActiveSpace | B::FullScreenPrimary | B::FullScreenNone | B::IgnoresCycle;
        let got = overlay_behavior(start);
        assert!(got.contains(B::CanJoinAllSpaces | B::FullScreenAuxiliary | B::IgnoresCycle));
        assert!(!got.intersects(B::MoveToActiveSpace | B::FullScreenPrimary | B::FullScreenNone));
        assert_eq!(overlay_behavior(got), got, "idempotent: safe to reapply on every show");
        assert_eq!(overlay_behavior(B::empty()), B::CanJoinAllSpaces | B::FullScreenAuxiliary);
    }
}
