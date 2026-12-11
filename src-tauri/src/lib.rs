mod win_dock;

use std::collections::{HashMap, HashSet};
use std::sync::Mutex;
use tauri::webview::{
    DownloadEvent, NewWindowResponse, PermissionKind, PermissionResponse, WebviewBuilder,
};
use tauri::{Emitter, LogicalPosition, LogicalSize, Manager, State, WebviewUrl, WindowEvent};

/// Width of the sidebar rendered by Ludiem's own UI (ui/index.html).
const SIDEBAR_W: f64 = 76.0;

/// Height of the top bar rendered by Ludiem's own UI (ui/index.html).
const TOPBAR_H: f64 = 44.0;

/// Height of the link bar the UI shows above the link popup.
const LINKBAR_H: f64 = 40.0;

/// Label of the link-popup webview. Deliberately not "service-"-prefixed:
/// it is not a service (no eviction, no profile-per-service rules).
const POPUP_LABEL: &str = "link-popup";

/// Label of the webview that renders Ludiem's own UI inside the main window.
const UI_LABEL: &str = "ui";

/// Width/height of the divider strip between panes in split view.
const DIVIDER_W: f64 = 6.0;

/// Minimum logical pane sizes in multi-pane split view.
const MIN_PANE_W: f64 = 220.0;
const MIN_PANE_W3: f64 = 180.0;
const MIN_PANE_H: f64 = 140.0;

/// Height of each companion pane's header strip at the top of slots 1..=3.
const COMPANION_STRIP_H: f64 = 32.0;

#[derive(Clone, Debug, Default, PartialEq)]
enum SplitSlot {
    #[default]
    Empty,
    Service {
        label: String,
    },
    External {
        hwnd: isize,
        title: String,
        process: String,
    },
}

#[derive(Clone, Copy, Debug)]
struct PaneRect {
    x: f64,
    y: f64,
    w: f64,
    h: f64,
}

#[derive(Clone, Copy, Debug, serde::Serialize)]
struct SplitRatiosPayload {
    ratio: f64,
    ratio2: f64,
    vratio: f64,
}

#[derive(Default)]
struct AppState {
    /// Labels of alive service webviews, most-recently-used first.
    alive_mru: Mutex<Vec<String>>,
    /// Service ids the user pinned: exempt from eviction (e.g. WhatsApp,
    /// so its notifications keep working).
    pinned: Mutex<HashSet<String>>,
    /// User setting: how many non-pinned service webviews may be alive at
    /// the same time. 1 = lightest (default). 0 = unlimited (Ferdium-like,
    /// RAM grows with every service opened).
    max_alive: Mutex<usize>,
    /// Browser-style page zoom per service (service id -> scale,
    /// 1.0 = 100%). Each service remembers its own zoom; services without
    /// an entry use 100%.
    zoom: Mutex<HashMap<String, f64>>,
    /// Per-service notification permission policy (service id ->
    /// "allow" | "default" | "deny"), pushed by the UI at startup
    /// and whenever a service's setting changes. Services without
    /// an entry are treated as "allow". Read on every permission
    /// request by the handler on the service webview itself (see
    /// create_service_webview).
    notif_policy: Mutex<HashMap<String, String>>,
    /// Per-service microphone/camera permission policy (service id ->
    /// "allow" | "default" | "deny"), pushed by the UI exactly like
    /// notif_policy (startup, edit saves, config import, the
    /// first-open permission dialog). Services without an entry are
    /// treated as "allow". Read on every permission request by the
    /// handler on the service webview itself (see
    /// create_service_webview).
    media_policy: Mutex<HashMap<String, String>>,
    /// Global quiet switch (v0.13.0, Mode Senyap): while true,
    /// the service webviews' permission handler answers Deny to
    /// EVERY notification request, ahead of the per-service
    /// notif_policy (which is left untouched underneath, so
    /// unmuting restores each service's exact previous
    /// behaviour). The UI owns the schedule/duration model and
    /// pushes only this one effective bool — at startup, on
    /// every settings change, and on a periodic re-evaluation
    /// tick (see set_global_mute).
    global_mute: Mutex<bool>,
    /// App lock (v0.15.0, Kunci Aplikasi PIN): whether a PIN
    /// credential exists. The credential itself — two DPAPI
    /// blobs — lives in config.json under the top-level
    /// "sodium.lock" key and is managed ONLY by the lock
    /// commands below (never by the UI's CFG_KEYS mirror,
    /// never exported). This flag is the cheap in-memory copy
    /// the tray menu and the idle watcher consult; it is read
    /// from the store in setup and kept current by every lock
    /// command that creates or removes the credential.
    lock_configured: Mutex<bool>,
    /// Auto-lock delay in minutes (0 = off), pushed by the UI
    /// at startup and on every change of the setting — the
    /// same push pattern as the mute bool. The idle watcher
    /// thread reads it together with lock_configured.
    lock_idle_minutes: Mutex<u32>,
    /// Whether the app is locked right now, pushed by the UI
    /// whenever it enters or leaves the locked state, so the
    /// idle watcher does not re-fire the lock event at a UI
    /// that is already showing the lock screen.
    app_locked: Mutex<bool>,
    /// Active UI language ("id" or "en"), seeded from config.json at
    /// startup and updated via set_lang so the system tray menu,
    /// Windows Hello prompt, download interruption reasons, and
    /// backend error messages follow the UI language.
    lang: Mutex<String>,
    /// Page notifications recorded by the bridge script
    /// (v0.10.0), surfaced by the v0.11.0 notification panel.
    /// Mirrored to notifications.json in the app data dir
    /// (debounced, see schedule_persist_notifications) and
    /// loaded back at startup, so the panel survives restarts.
    /// Capped at 200 in handle_bridge_message.
    page_notifications: Mutex<Vec<PageNotification>>,
    /// Generation counter for debouncing notification-store
    /// writes: a burst of incoming notifications schedules
    /// several writes, only the newest one touches the disk.
    /// Same pattern as the split gate's gate_gen.
    notif_save_gen: std::sync::atomic::AtomicU64,
    /// Whether the single notification-persist debounce worker
    /// is currently running (see schedule_persist_notifications):
    /// a burst of notifications arms one worker thread, not one
    /// thread per entry. Same pattern as gate_check_worker.
    notif_save_worker: std::sync::atomic::AtomicBool,
    /// Bridge liveness per service id (v0.10.1): how many RAW
    /// WebMessageReceived callbacks the service's webview has
    /// produced, and when the last one arrived. The counter is
    /// bumped at the very top of the handler closure, before
    /// the message is extracted or parsed — it measures
    /// CONTACT, so a bridge whose script sends garbage still
    /// counts as alive, while a handler that never fires (or
    /// a script that never runs) stays at zero. No UI reads
    /// this yet — it is the liveness foundation the v0.11.0
    /// notification panel will surface.
    bridge_contacts: Mutex<HashMap<String, BridgeContact>>,
    /// Labels of service webviews whose bridge handler is
    /// registered — or claimed for registration (v0.14.1).
    /// attach_bridge claims a label synchronously, before
    /// its with_webview closure is queued, and releases the
    /// claim inside the closure when registration actually
    /// fails. (v0.10.1 marked the label inside the closure,
    /// after add_WebMessageReceived returned Ok; the show
    /// paths' ensure_bridge_attached ran before the queued
    /// closure and attached a second handler — the
    /// duplicate-notification bug v0.14.1 fixes. See
    /// attach_bridge.) switch_service and
    /// split_set_companion consult this set and re-attach
    /// when a live webview is missing from it, so a failed
    /// registration at creation time is retried instead of
    /// permanent. Cleared in clear_bridge_state, with the
    /// rest of the per-webview bridge state.
    bridge_attached: Mutex<HashSet<String>>,
    /// Label of the service webview currently shown. Alive service
    /// webviews are stacked native controls, so exactly one may
    /// occupy the service area at a time: this one. The rest are
    /// parked off-screen (see park_webview).
    active: Mutex<Option<String>>,
    /// Whether the link popup is currently open over the active service.
    link_open: Mutex<bool>,
    /// Multi-pane split view: whether split mode is on.
    split_mode: Mutex<bool>,
    /// Active split layout: "2-col", "3-col", "3-grid", or "4-grid".
    split_layout: Mutex<String>,
    /// Companion slots 1..=3 (index 0 => pane 1, 1 => pane 2, 2 => pane 3).
    /// Pane 0 is always the main active service webview.
    split_slots: Mutex<[SplitSlot; 3]>,
    /// Per-slot replace-picking flags for companion slots 1..=3.
    split_picking: Mutex<[bool; 3]>,
    /// Primary vertical split ratio (left col vs right side).
    split_ratio: Mutex<f64>,
    /// Secondary vertical split ratio for "3-col" (col 1 within remaining right width).
    split_ratio2: Mutex<f64>,
    /// Horizontal split ratio for "3-grid" & "4-grid" (top row vs bottom row).
    split_vratio: Mutex<f64>,
    /// Saved original screen rects ((x, y, w, h), was_topmost) for docked external
    /// Windows apps so detaching or closing Ludiem restores them cleanly.
    docked_origins: Mutex<HashMap<isize, ((i32, i32, i32, i32), bool)>>,
    /// Whether the split double gate currently passes: the
    /// monitor the window sits on offers >= 1920 logical px of
    /// width AND the window's inner width is >= 1600 logical px.
    /// Recomputed (debounced) on resize/move/scale changes; the
    /// UI learns about changes through the "split-gate" event.
    gate_ok: Mutex<bool>,
    /// Generation counter for debouncing gate rechecks: a burst
    /// of move/resize events schedules several checks, only the
    /// newest one actually recomputes.
    gate_gen: std::sync::atomic::AtomicU64,
    /// Whether the single gate-recheck debounce worker is
    /// currently running (see schedule_gate_check): a burst of
    /// move/resize events arms one worker thread, not one thread
    /// per event. Same pattern as notif_save_worker.
    gate_check_worker: std::sync::atomic::AtomicBool,
    /// True while service webviews are hidden because a UI panel
    /// is open (see set_services_visible). The layout pass reads
    /// it so a resize or split change mid-panel cannot flash the
    /// services back over the panel.
    services_hidden: Mutex<bool>,
    /// Whether a right-side drawer is open (v0.11.1 as
    /// inbox_open; generalized in v0.14.0 when the downloads
    /// drawer joined the notification drawer). In single mode
    /// the layout shrinks the active service by the drawer's
    /// width, so the drawer PUSHES the service instead of
    /// covering it; in split mode the layout parks the
    /// companion instead, so the drawer overlays the right pane
    /// without touching the pane geometry. Set only through
    /// set_drawer_open; the UI calls it on every drawer open /
    /// close path (the shared panel machinery included) and
    /// once with `false` at startup, so the flag cannot outlive
    /// a drawer — a UI reload resets it. One flag for both
    /// drawers: the panel machinery never shows two at once.
    drawer_open: Mutex<bool>,
    /// True while a divider drag session is polling the cursor.
    split_dragging: std::sync::atomic::AtomicBool,
    /// Folder the Save As dialog starts in: the user's Downloads folder
    /// at first, then the last folder a download was saved to.
    download_dir: std::sync::Arc<Mutex<std::path::PathBuf>>,
    /// Live download operations the v0.14.0 observer is
    /// tracking, by observer-minted id ("dl-<n>"). The stored
    /// COM handle is what the Batal / Jeda / Lanjut commands
    /// call, and an entry's mere presence is the eviction
    /// protection: a service with an entry naming it as source
    /// cannot be evicted (the operation dies with its webview).
    /// Entries leave the map when the download reaches a
    /// terminal state the user cannot resume from, when the UI
    /// forgets the row, or when the source webview is destroyed
    /// (clear_download_state). Paused and resumable-interrupted
    /// downloads keep their entry — and their protection.
    dl_ops: Mutex<HashMap<String, DlOp>>,
    /// Mint for download-observer ids.
    dl_seq: std::sync::atomic::AtomicU64,
    /// Labels of webviews whose download observer registration
    /// actually succeeded (v0.14.0), the download twin of
    /// bridge_attached: attach_download_observer marks a label
    /// only when add_DownloadStarting returns Ok, and a
    /// destroyed webview's label is cleared with the rest of
    /// its per-webview state, so a re-created webview is
    /// observed again.
    dl_observed: Mutex<HashSet<String>>,
    /// True while the link popup was asked to close but is
    /// being kept alive (hidden) because one of its downloads
    /// is still in flight (v0.16.1): a DownloadOperation dies
    /// with its webview — the same reason a downloading
    /// service cannot be evicted — so destroying the popup
    /// would orphan the download mid-flight. The popup is
    /// closed for real when its last tracked download leaves
    /// dl_ops (see settle_popup_close).
    popup_close_deferred: std::sync::atomic::AtomicBool,
    /// The main window, created in the setup hook as a plain `tauri::Window`
    /// (not a WebviewWindow) because only `Window` can host child webviews
    /// via `add_child`.
    main_window: Mutex<Option<tauri::Window>>,
    /// True once the tray icon exists; only then may closing the
    /// window mean hiding it (otherwise the app would be stranded).
    tray_ok: std::sync::atomic::AtomicBool,
    /// True once a graceful shutdown has begun: further exit
    /// requests are no longer intercepted, so the exit scheduled by
    /// begin_graceful_shutdown can actually proceed.
    shutting_down: std::sync::atomic::AtomicBool,
    /// The active YouTube adblock script: the newest copy the UI
    /// downloaded from the repo, or the bundled fallback. Injected
    /// into YouTube service webviews when they are created.
    adblock_script: Mutex<String>,
    /// Whether the YouTube adblock is switched on (UI setting,
    /// pushed to Rust at startup and whenever the switch flips).
    adblock_enabled: Mutex<bool>,
    /// Service lifecycle serialization (v0.16.3): held for the
    /// whole body of the five lifecycle commands (switch_service,
    /// start_service_hidden, split_set_companion, close_service,
    /// close_webview) so their check-then-create / destroy
    /// sequences cannot interleave — two concurrent switches to
    /// the same service used to both pass the "not alive" check
    /// and both build a webview under one label, the second
    /// build failing up into the UI. The command bodies contain
    /// no .await, so the guard never crosses a suspension point.
    /// All five commands are async (v0.16.4) even though their
    /// bodies never await: a synchronous Tauri command runs on
    /// the main thread, and webview creation proxies to the main
    /// thread and blocks the caller until it completes — a sync
    /// close_service/close_webview waiting on this lock on the
    /// main thread would deadlock against a switch that holds
    /// the lock while its webview build waits for that same main
    /// thread. Internal helpers (evict_*, layout,
    /// create_service_webview, clear_*_state) must NEVER take
    /// this lock: they run under it.
    lifecycle: Mutex<()>,
    /// Config-write serialization (S27, v0.17.2): save_config
    /// (the UI mirror) and write_lock_store (the lock store)
    /// both write config.json through the same
    /// config.json.tmp — this lock makes the write-rename
    /// atomic across the two paths. Held only around file IO,
    /// never across an .await (both callers are sync).
    config_lock: Mutex<()>,
    /// Profile generation per service id (v0.16.3): bumped by
    /// create_service_webview BEFORE the profile folder is
    /// (re)created. close_service's background profile-delete
    /// retry captures the generation when the close runs and
    /// abandons its loop when the generation has moved — the
    /// service was created again under the same id (same
    /// catalog slug, same folder) and the folder now belongs
    /// to a live new incarnation whose session must not be
    /// deleted under it.
    profile_gen: Mutex<HashMap<String, u64>>,
}

/// The YouTube adblock script bundled with the app: the fallback
/// until the UI downloads a newer one from the repo (the script
/// lives in adblock/ at the repo root so it can be updated without
/// an app release).
const BUNDLED_YT_ADBLOCK: &str = include_str!("../../adblock/youtube.js");

/// The shared bridge script (v0.10.0; trimmed in v0.10.3),
/// injected into every service webview: a liveness hello and
/// page-notification recording, reported back over WebView2
/// WebMessage. It lives in bridge/ at the repo root, next to
/// adblock/, so it stays a readable, separately checkable
/// file.
const BRIDGE_SCRIPT: &str = include_str!("../../bridge/bridge.js");

/// Raw bridge contact for one service (v0.10.1): how many
/// WebMessageReceived callbacks its webview has produced and
/// when the last one arrived (Sodium's own clock — the
/// page's is not trusted). Counts contact, not validity:
/// see bridge_contacts in AppState.
#[derive(Clone, Default)]
struct BridgeContact {
    count: u64,
    last_ms: u64,
}

/// One live WebView2 download operation, wrapped so it can
/// live in AppState (v0.14.0). The handle is only ever
/// touched from the UI thread: WebView2 event callbacks fire
/// there, and the download_* commands are synchronous Tauri
/// commands, which run on the main (event-loop) thread — the
/// same STA thread that owns every WebView2 object in this
/// app. That is what makes the Send/Sync impls sound.
#[cfg(target_os = "windows")]
struct DlOperation(webview2_com::Microsoft::Web::WebView2::Win32::ICoreWebView2DownloadOperation);
#[cfg(target_os = "windows")]
unsafe impl Send for DlOperation {}
#[cfg(target_os = "windows")]
unsafe impl Sync for DlOperation {}
#[cfg(not(target_os = "windows"))]
struct DlOperation;
#[cfg(not(target_os = "windows"))]
unsafe impl Send for DlOperation {}
#[cfg(not(target_os = "windows"))]
unsafe impl Sync for DlOperation {}

/// One download the v0.14.0 observer is tracking: the live
/// operation (the Batal / Jeda / Lanjut target), where it
/// came from (a service id, "link-popup" or "sodium-update"),
/// and the progress-emit throttle bookkeeping.
struct DlOp {
    op: DlOperation,
    source: String,
    last_emit_ms: u64,
    last_received: i64,
}

/// One progress report for the downloads drawer (v0.14.0),
/// emitted as "download-progress". `total` is -1 when the
/// server gave no Content-Length (the UI draws an
/// indeterminate bar); `status` is one of downloading /
/// paused / interrupted / completed / cancelled; `reason`
/// carries a short Indonesian label for interrupted rows.
#[derive(Clone, serde::Serialize)]
struct DownloadProgress {
    id: String,
    source: String,
    name: String,
    path: String,
    received: i64,
    total: i64,
    status: String,
    can_resume: bool,
    reason: String,
}

/// One page notification the bridge script recorded (v0.10.0),
/// listed by the v0.11.0 notification panel and persisted to
/// notifications.json. `at_ms` is Sodium's own receive time:
/// the page's clock is not trusted. `tag` is the page's own
/// notification tag (v0.14.1) when it set one — the
/// Notification API treats a repeated tag as the same
/// notification updated, and the store mirrors that (see
/// record_notification). Serde-defaulted so stores written
/// before v0.14.1 (no tag field) still load.
#[derive(Clone, serde::Serialize, serde::Deserialize)]
struct PageNotification {
    service_id: String,
    title: String,
    body: String,
    at_ms: u64,
    #[serde(default)]
    tag: String,
}

fn unix_ms() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

/// youtube.com and any of its subdomains (www., m., music., ...).
fn is_youtube_host(host: &str) -> bool {
    host == "youtube.com" || host.ends_with(".youtube.com")
}

fn label_for(id: &str) -> String {
    format!("service-{id}")
}

fn id_from_label(label: &str) -> &str {
    label.strip_prefix("service-").unwrap_or(label)
}

/// Service ids are minted by the UI (catalog slugs, "<slug>-<n>"
/// clones, "custom-<base36>"): lowercase letters, digits, dashes.
/// Anything else is rejected before it can reach a filesystem path.
fn valid_id(id: &str) -> bool {
    !id.is_empty()
        && id.len() <= 64
        && id.bytes()
            .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-')
}

/// Only web URLs may be loaded into a service or popup webview.
fn valid_url(url: &str) -> bool {
    let lower = url.to_ascii_lowercase();
    lower.starts_with("https://") || lower.starts_with("http://")
}

fn logical_inner_size(window: &tauri::Window) -> LogicalSize<f64> {
    let size = window
        .inner_size()
        .unwrap_or(tauri::PhysicalSize { width: 1280, height: 800 });
    let scale = window.scale_factor().unwrap_or(1.0);
    LogicalSize::new(size.width as f64 / scale, size.height as f64 / scale)
}

/// Bounds for Sodium's own UI webview: the full window.
fn full_bounds(window: &tauri::Window) -> (LogicalPosition<f64>, LogicalSize<f64>) {
    (LogicalPosition::new(0.0, 0.0), logical_inner_size(window))
}

/// Bounds for a service webview: right of the sidebar, below the top
/// bar.
fn service_bounds(window: &tauri::Window) -> (LogicalPosition<f64>, LogicalSize<f64>) {
    let size = logical_inner_size(window);
    let w = size.width.max(SIDEBAR_W + 100.0);
    let h = size.height.max(TOPBAR_H + 100.0);
    (
        LogicalPosition::new(SIDEBAR_W, TOPBAR_H),
        LogicalSize::new(w - SIDEBAR_W, h - TOPBAR_H),
    )
}

/// Where inactive service webviews are parked: far outside every
/// monitor, at their normal service-area size.
const PARK_POS: f64 = -32000.0;

/// Park a service webview off-screen instead of hiding it.
///
/// A hidden WebView2 controller reports its page as not visible, and
/// Chromium then throttles the page's background work (timers, sync)
/// hard after a few minutes. WhatsApp Web loses its session that way
/// and demands a fresh QR scan — even for pinned services, which are
/// never destroyed but used to sit hidden from startup. A parked
/// webview stays shown, so the browser keeps treating the page as
/// visible and it runs exactly as if it were on screen; only its
/// position is off-screen. (Eviction still destroys webviews as
/// before — parking only replaces hiding.)
fn park_webview(wv: &tauri::Webview) {
    let _ = wv.set_position(LogicalPosition::new(PARK_POS, PARK_POS));
    let _ = wv.show();
}

fn normalize_split_layout(layout: &str) -> &'static str {
    match layout {
        "3-col" => "3-col",
        "3-grid" => "3-grid",
        "4-grid" => "4-grid",
        _ => "2-col",
    }
}

fn split_pane_count(layout: &str) -> usize {
    match layout {
        "3-col" | "3-grid" => 3,
        "4-grid" => 4,
        _ => 2,
    }
}

fn clamp_split_ratio(ratio: f64, content_w: f64) -> f64 {
    let avail = (content_w - DIVIDER_W).max(0.0);
    if avail <= 0.0 {
        return 0.5;
    }
    let min_main = MIN_PANE_W.min(avail / 2.0);
    let main = (avail * ratio).clamp(min_main, avail - min_main);
    main / avail
}

fn clamp_split_vratio(vratio: f64, content_h: f64) -> f64 {
    let avail = (content_h - DIVIDER_W).max(0.0);
    if avail <= 0.0 {
        return 0.5;
    }
    let min_h = MIN_PANE_H.min(avail / 2.0);
    let top = (avail * vratio).clamp(min_h, avail - min_h);
    top / avail
}

fn compute_pane_rects(
    layout: &str,
    cpos: LogicalPosition<f64>,
    csize: LogicalSize<f64>,
    ratio: f64,
    ratio2: f64,
    vratio: f64,
) -> Vec<PaneRect> {
    let cx = cpos.x;
    let cy = cpos.y;
    let cw = csize.width.max(0.0);
    let ch = csize.height.max(0.0);
    match layout {
        "3-col" => {
            let avail = (cw - 2.0 * DIVIDER_W).max(0.0);
            let min3 = MIN_PANE_W3.min(avail / 3.0);
            let w0 = (avail * ratio).clamp(min3, (avail - 2.0 * min3).max(min3));
            let rem = (avail - w0).max(0.0);
            let min2 = MIN_PANE_W3.min(rem / 2.0);
            let w1 = (rem * ratio2).clamp(min2, (rem - min2).max(min2));
            let w2 = (rem - w1).max(0.0);
            vec![
                PaneRect { x: cx, y: cy, w: w0, h: ch },
                PaneRect { x: cx + w0 + DIVIDER_W, y: cy, w: w1, h: ch },
                PaneRect { x: cx + w0 + DIVIDER_W + w1 + DIVIDER_W, y: cy, w: w2, h: ch },
            ]
        }
        "3-grid" => {
            let avail_w = (cw - DIVIDER_W).max(0.0);
            let r1 = clamp_split_ratio(ratio, cw);
            let w0 = avail_w * r1;
            let wr = (avail_w - w0).max(0.0);
            let avail_h = (ch - DIVIDER_W).max(0.0);
            let rv = clamp_split_vratio(vratio, ch);
            let ht = avail_h * rv;
            let hb = (avail_h - ht).max(0.0);
            vec![
                PaneRect { x: cx, y: cy, w: w0, h: ch },
                PaneRect { x: cx + w0 + DIVIDER_W, y: cy, w: wr, h: ht },
                PaneRect { x: cx + w0 + DIVIDER_W, y: cy + ht + DIVIDER_W, w: wr, h: hb },
            ]
        }
        "4-grid" => {
            let avail_w = (cw - DIVIDER_W).max(0.0);
            let r1 = clamp_split_ratio(ratio, cw);
            let wl = avail_w * r1;
            let wr = (avail_w - wl).max(0.0);
            let avail_h = (ch - DIVIDER_W).max(0.0);
            let rv = clamp_split_vratio(vratio, ch);
            let ht = avail_h * rv;
            let hb = (avail_h - ht).max(0.0);
            vec![
                PaneRect { x: cx, y: cy, w: wl, h: ht },
                PaneRect { x: cx + wl + DIVIDER_W, y: cy, w: wr, h: ht },
                PaneRect { x: cx, y: cy + ht + DIVIDER_W, w: wl, h: hb },
                PaneRect { x: cx + wl + DIVIDER_W, y: cy + ht + DIVIDER_W, w: wr, h: hb },
            ]
        }
        _ => {
            let avail_w = (cw - DIVIDER_W).max(0.0);
            let r1 = clamp_split_ratio(ratio, cw);
            let w0 = avail_w * r1;
            let w1 = (avail_w - w0).max(0.0);
            vec![
                PaneRect { x: cx, y: cy, w: w0, h: ch },
                PaneRect { x: cx + w0 + DIVIDER_W, y: cy, w: w1, h: ch },
            ]
        }
    }
}

fn main_hwnd_raw(window: &tauri::Window) -> Option<isize> {
    #[cfg(target_os = "windows")]
    {
        window.hwnd().ok().map(|h| h.0 as isize)
    }
    #[cfg(not(target_os = "windows"))]
    {
        let _ = window;
        None
    }
}

fn restore_docked_hwnd(state: &AppState, hwnd: isize) {
    if let Some((orig_rect, was_topmost)) = state.docked_origins.lock().unwrap().remove(&hwnd) {
        win_dock::restore_rect(hwnd, orig_rect, was_topmost);
    }
}

fn restore_all_docked(state: &AppState) {
    let hwnds: Vec<isize> = {
        let mut slots = state.split_slots.lock().unwrap();
        let mut out = Vec::new();
        for slot in slots.iter_mut() {
            if let SplitSlot::External { hwnd, .. } = slot {
                out.push(*hwnd);
                *slot = SplitSlot::Empty;
            }
        }
        out
    };
    for h in hwnds {
        restore_docked_hwnd(state, h);
    }
}

/// Synchronize all docked external Windows apps with Ludiem's split panes.
fn sync_docked_windows(
    app: &tauri::AppHandle,
    state: &AppState,
    window: &tauri::Window,
    raise_visible: bool,
) {
    let Some(host_hwnd) = main_hwnd_raw(window) else {
        return;
    };
    let slots = state.split_slots.lock().unwrap().clone();
    let has_external = slots
        .iter()
        .any(|s| matches!(s, SplitSlot::External { .. }));
    if !has_external {
        return;
    }
    let scale = window.scale_factor().unwrap_or(1.0);
    if scale <= 0.0 {
        return;
    }
    let (cpos, csize) = service_bounds(window);
    let split = *state.split_mode.lock().unwrap() && *state.gate_ok.lock().unwrap();
    let layout = state.split_layout.lock().unwrap().clone();
    let picking = *state.split_picking.lock().unwrap();
    let drawer = *state.drawer_open.lock().unwrap();
    let blocked = *state.services_hidden.lock().unwrap() || *state.link_open.lock().unwrap();
    let hidden_win =
        win_dock::is_minimized(host_hwnd) || !window.is_visible().unwrap_or(true);
    let r1 = *state.split_ratio.lock().unwrap();
    let r2 = *state.split_ratio2.lock().unwrap();
    let rv = *state.split_vratio.lock().unwrap();
    let rects = compute_pane_rects(&layout, cpos, csize, r1, r2, rv);
    let count = rects.len();

    let docked_hwnds: Vec<isize> = slots
        .iter()
        .filter_map(|s| match s {
            SplitSlot::External { hwnd, .. } => Some(*hwnd),
            _ => None,
        })
        .collect();
    let fg = win_dock::foreground_hwnd();
    let app_focused = fg == host_hwnd || docked_hwnds.contains(&fg);
    let was_topmost_map: HashMap<isize, bool> = state
        .docked_origins
        .lock()
        .unwrap()
        .iter()
        .map(|(k, (_, tm))| (*k, *tm))
        .collect();

    let mut closed_panes: Vec<(usize, isize)> = Vec::new();
    for (idx, slot) in slots.iter().enumerate() {
        let SplitSlot::External { hwnd, .. } = *slot else {
            continue;
        };
        let pane_idx = idx + 1;
        if !win_dock::is_valid(hwnd) {
            closed_panes.push((pane_idx, hwnd));
            continue;
        }
        let was_tm = was_topmost_map.get(&hwnd).copied().unwrap_or(false);
        let visible_slot = split
            && pane_idx < count
            && !blocked
            && !drawer
            && !hidden_win
            && !picking[idx];
        if !visible_slot {
            win_dock::unpin_topmost(hwnd, host_hwnd, was_tm);
            continue;
        }
        let rect = rects[pane_idx];
        let body_y = rect.y + COMPANION_STRIP_H;
        let body_h = (rect.h - COMPANION_STRIP_H).max(80.0);
        if !app_focused {
            // User switched to another desktop app (or a separate dialog): remove
            // temporary topmost so the docked window never covers other apps.
            win_dock::unpin_topmost(hwnd, fg, was_tm);
            continue;
        }
        if let Some(srect) = win_dock::client_rect_to_screen(
            host_hwnd,
            (rect.x * scale).round() as i32,
            (body_y * scale).round() as i32,
            (rect.w * scale).round() as i32,
            (body_h * scale).round() as i32,
        ) {
            let _ = win_dock::position_docked(hwnd, srect, raise_visible || app_focused);
        }
    }

    if !closed_panes.is_empty() {
        let mut s_guard = state.split_slots.lock().unwrap();
        let mut origins = state.docked_origins.lock().unwrap();
        for (pane_idx, hwnd) in closed_panes {
            let idx = pane_idx - 1;
            if matches!(s_guard[idx], SplitSlot::External { hwnd: h, .. } if h == hwnd) {
                s_guard[idx] = SplitSlot::Empty;
            }
            origins.remove(&hwnd);
            let _ = app.emit_to(UI_LABEL, "split-external-closed", pane_idx);
        }
    }
}

/// Lightweight watcher that keeps docked external windows synchronized with
/// Ludiem's position, foreground focus (pinning HWND_TOPMOST only while Ludiem
/// or a docked app is active and unpinning immediately when switching away),
/// and closed-window cleanup.
fn spawn_dock_watcher(app: tauri::AppHandle) {
    std::thread::spawn(move || {
        let mut last_pos: Option<(i32, i32)> = None;
        let mut last_pinned: Option<bool> = None;
        loop {
            std::thread::sleep(std::time::Duration::from_millis(80));
            let state = app.state::<AppState>();
            if state
                .shutting_down
                .load(std::sync::atomic::Ordering::Relaxed)
            {
                return;
            }
            let slots_snap = state.split_slots.lock().unwrap().clone();
            let has_ext = slots_snap
                .iter()
                .any(|s| matches!(s, SplitSlot::External { .. }));
            if !has_ext {
                last_pos = None;
                last_pinned = None;
                continue;
            }
            let Some(window) = state.main_window.lock().unwrap().clone() else {
                continue;
            };
            let pos_now = window.outer_position().ok().map(|p| (p.x, p.y));
            let moved = pos_now.is_some() && pos_now != last_pos;
            if moved {
                last_pos = pos_now;
            }
            let any_dead = slots_snap.iter().any(|s| {
                matches!(s, SplitSlot::External { hwnd, .. } if !win_dock::is_valid(*hwnd))
            });
            let mut needs_sync = moved || any_dead;
            if let Some(host_hwnd) = main_hwnd_raw(&window) {
                let fg = win_dock::foreground_hwnd();
                let docked_hwnds: Vec<isize> = slots_snap
                    .iter()
                    .filter_map(|s| match s {
                        SplitSlot::External { hwnd, .. } => Some(*hwnd),
                        _ => None,
                    })
                    .collect();
                let split = *state.split_mode.lock().unwrap() && *state.gate_ok.lock().unwrap();
                let blocked = *state.services_hidden.lock().unwrap()
                    || *state.link_open.lock().unwrap()
                    || *state.drawer_open.lock().unwrap();
                let hidden_win = win_dock::is_minimized(host_hwnd)
                    || !window.is_visible().unwrap_or(true);
                let picking = *state.split_picking.lock().unwrap();
                let layout = state.split_layout.lock().unwrap().clone();
                let count = match layout.as_str() {
                    "3-col" | "3-grid" => 3usize,
                    "4-grid" => 4usize,
                    _ => 2usize,
                };
                let app_focused = fg == host_hwnd || docked_hwnds.contains(&fg);
                let should_pin = split && !blocked && !hidden_win && app_focused;
                if last_pinned != Some(should_pin) {
                    last_pinned = Some(should_pin);
                    needs_sync = true;
                } else if should_pin {
                    for (idx, s) in slots_snap.iter().enumerate() {
                        if let SplitSlot::External { hwnd, .. } = *s {
                            if idx + 1 < count
                                && !picking[idx]
                                && win_dock::is_valid(hwnd)
                                && !win_dock::is_minimized(hwnd)
                                && (!win_dock::is_topmost(hwnd)
                                    || win_dock::is_above(host_hwnd, hwnd))
                            {
                                needs_sync = true;
                                break;
                            }
                        }
                    }
                }
            }
            if needs_sync {
                sync_docked_windows(&app, &state, &window, true);
            }
        }
    });
}

/// Width of a right-side drawer (v0.11.1 for the
/// notification drawer; shared with the downloads drawer
/// since v0.14.0): mirrors the CSS `min(380px, 100vw -
/// 108px)` on .drawer, computed from the window's logical
/// inner width (the UI webview spans the whole window, so
/// its 100vw is the inner width). The layout pass shrinks
/// the active service by exactly this much while a drawer
/// is open, so the HTML drawer and the native service never
/// overlap.
fn drawer_width(window: &tauri::Window) -> f64 {
    (380.0f64)
        .min(logical_inner_size(window).width - 108.0)
        .max(0.0)
}

/// A logical inner size below this is not a real window: it is
/// the transient size Windows reports while a window is being
/// minimized, restored, or moved between monitors (v0.18.0 —
/// the shrunken-webview bug: a layout pass applied at such a
/// size froze the service at the 100x100 service_bounds floor
/// and the UI at a postage stamp, until the next healthy
/// Resized repaired it). A healthy Sodium window is never
/// below its 900x600 minimum, so 200 is far below any real
/// size and far above the transient ones.
const MIN_HEALTHY_SIZE: f64 = 200.0;

/// True while the window cannot be laid out: minimized, or
/// reporting a degenerate inner size. Callers skip the layout
/// pass whole and wait for the next healthy size instead of
/// applying a bogus one.
fn layout_is_degenerate(window: &tauri::Window) -> bool {
    if window.is_minimized().unwrap_or(false) {
        return true;
    }
    let size = logical_inner_size(window);
    size.width < MIN_HEALTHY_SIZE || size.height < MIN_HEALTHY_SIZE
}

/// The one layout pass for the whole window (v0.18.0): the UI
/// webview to the full window, the link popup to its bounds,
/// and the service webviews through layout_services. Skipped
/// whole while the size is degenerate (see
/// layout_is_degenerate). Runs on Resized and on focus regain,
/// so a restore that first reports a tiny size and only later
/// the real one can no longer strand the webviews small.
fn apply_window_layout(app: &tauri::AppHandle, window: &tauri::Window) {
    if layout_is_degenerate(window) {
        return;
    }
    let (ui_pos, ui_size) = full_bounds(window);
    if let Some(wv) = app.get_webview(UI_LABEL) {
        let _ = wv.set_position(ui_pos);
        let _ = wv.set_size(ui_size);
    }
    if let Some(wv) = app.get_webview(POPUP_LABEL) {
        let (ppos, psize) = popup_bounds(window);
        let _ = wv.set_position(ppos);
        let _ = wv.set_size(psize);
    }
    // Service webviews follow the one layout pass:
    // the active service (and a split companion) get
    // their new bounds, parked ones just track the
    // new full size so they are already correct when
    // activated.
    let state = app.state::<AppState>();
    layout_services(app, &state, window);
    schedule_gate_check(app);
}

/// The one layout pass for service webviews: who sits where.
/// Single mode: the active service fills the content area. Split
/// mode (on + gate passing): the active service is the main
/// (left) pane at the split ratio and the companion — when one
/// is chosen and alive — the right one, with the divider gap
/// between them; with no companion the right side stays empty
/// for the UI's companion picker. A shown companion sits below
/// the UI's companion header strip (v0.9.1, COMPANION_STRIP_H);
/// while the UI is re-picking a companion (companion_picking)
/// the current one is parked like any inactive service.
/// While a right-side drawer is open (v0.11.1, drawer_open)
/// the single-mode active service shrinks by the drawer's
/// width (the drawer pushes it), and in split mode the
/// companion is parked like a re-pick, so the drawer overlays
/// the right pane with the pane geometry untouched.
/// Everything else is parked off-screen at full content size. While a UI panel or the link
/// popup owns the screen (services_hidden / link_open) nothing
/// is shown, but positions are still updated so the restore is
/// exact.
fn layout_services(app: &tauri::AppHandle, state: &AppState, window: &tauri::Window) {
    if layout_is_degenerate(window) {
        return;
    }
    let (cpos, csize) = service_bounds(window);
    let active = state.active.lock().unwrap().clone();
    let slots = state.split_slots.lock().unwrap().clone();
    let layout = state.split_layout.lock().unwrap().clone();
    let split = *state.split_mode.lock().unwrap() && *state.gate_ok.lock().unwrap();
    let picking = *state.split_picking.lock().unwrap();
    let drawer = *state.drawer_open.lock().unwrap();
    let blocked = *state.services_hidden.lock().unwrap() || *state.link_open.lock().unwrap();
    let r1 = *state.split_ratio.lock().unwrap();
    let r2 = *state.split_ratio2.lock().unwrap();
    let rv = *state.split_vratio.lock().unwrap();
    let rects = compute_pane_rects(&layout, cpos, csize, r1, r2, rv);
    let pane_count = rects.len();

    let mut visible_companions: HashMap<String, PaneRect> = HashMap::new();
    if split && !drawer {
        for (idx, slot) in slots.iter().enumerate() {
            let pane_idx = idx + 1;
            if pane_idx >= pane_count || picking[idx] {
                continue;
            }
            if let SplitSlot::Service { label } = slot {
                visible_companions.insert(label.clone(), rects[pane_idx]);
            }
        }
    }

    for wv in app.webviews().values() {
        let label = wv.label();
        if !label.starts_with("service-") {
            continue;
        }
        if Some(label) == active.as_deref() {
            if split {
                let r0 = rects[0];
                let _ = wv.set_position(LogicalPosition::new(r0.x, r0.y));
                let _ = wv.set_size(LogicalSize::new(r0.w, r0.h));
            } else if drawer {
                let _ = wv.set_position(cpos);
                let _ = wv.set_size(LogicalSize::new(
                    (csize.width - drawer_width(window)).max(0.0),
                    csize.height,
                ));
            } else {
                let _ = wv.set_position(cpos);
                let _ = wv.set_size(csize);
            }
            if blocked {
                let _ = wv.hide();
            } else {
                let _ = wv.show();
            }
        } else if let Some(rect) = visible_companions.get(label) {
            let _ = wv.set_position(LogicalPosition::new(rect.x, rect.y + COMPANION_STRIP_H));
            let _ = wv.set_size(LogicalSize::new(
                rect.w,
                (rect.h - COMPANION_STRIP_H).max(80.0),
            ));
            if blocked {
                let _ = wv.hide();
            } else {
                let _ = wv.show();
            }
        } else {
            let _ = wv.set_size(csize);
            if blocked {
                let _ = wv.set_position(LogicalPosition::new(PARK_POS, PARK_POS));
                let _ = wv.hide();
            } else {
                park_webview(wv);
            }
        }
    }
    sync_docked_windows(app, state, window, false);
}

/// Split view gate (Ludiem): relaxed to 820 logical px window width so
/// 2, 3, and 4-pane split layouts work smoothly on laptops as well as
/// wide monitors.
fn compute_split_gate(window: &tauri::Window) -> bool {
    logical_inner_size(window).width >= 820.0
}

fn refresh_split_gate(app: &tauri::AppHandle) {
    let state = app.state::<AppState>();
    let window = match state.main_window.lock().unwrap().clone() {
        Some(w) => w,
        None => return,
    };
    let ok = compute_split_gate(&window);
    let changed = {
        let mut g = state.gate_ok.lock().unwrap();
        let changed = *g != ok;
        *g = ok;
        changed
    };
    if !changed {
        return;
    }
    if !ok && *state.split_mode.lock().unwrap() {
        *state.split_mode.lock().unwrap() = false;
        *state.split_picking.lock().unwrap() = [false; 3];
        layout_services(app, &state, &window);
    }
    let _ = app.emit_to(UI_LABEL, "split-gate", ok);
}

/// Debounced gate recheck (~150ms): dragging the window between
/// monitors fires move events continuously, so each event only
/// bumps the generation and arms a single worker thread; the
/// worker recomputes once the generation has stayed quiet for
/// a full debounce window. One worker per burst, never one
/// thread per event (one-worker pattern adopted from PR #2).
fn schedule_gate_check(app: &tauri::AppHandle) {
    let state = app.state::<AppState>();
    state
        .gate_gen
        .fetch_add(1, std::sync::atomic::Ordering::SeqCst);
    if state
        .gate_check_worker
        .swap(true, std::sync::atomic::Ordering::SeqCst)
    {
        return;
    }
    let handle = app.clone();
    std::thread::spawn(move || {
        let state = handle.state::<AppState>();
        loop {
            std::thread::sleep(std::time::Duration::from_millis(150));
            let gen = state.gate_gen.load(std::sync::atomic::Ordering::SeqCst);
            std::thread::sleep(std::time::Duration::from_millis(150));
            if state.gate_gen.load(std::sync::atomic::Ordering::SeqCst) == gen {
                // Release the worker slot BEFORE recomputing, so
                // the flag can never wedge shut if the refresh
                // panics; a later event simply arms a fresh
                // worker.
                state
                    .gate_check_worker
                    .store(false, std::sync::atomic::Ordering::SeqCst);
                refresh_split_gate(&handle);
                return;
            }
        }
    });
}

/// Labels exempt from eviction while split view is on: the two
/// visible panes. They are treated exactly like pinned services
/// for eviction purposes — excluded from the alive count and
/// from victimhood — because a pane the user is looking at must
/// never be destroyed under them. Outside split mode this is
/// empty, so single-mode eviction behaves exactly as before.
fn split_protected_labels(state: &AppState) -> HashSet<String> {
    let mut set = HashSet::new();
    if *state.split_mode.lock().unwrap() {
        if let Some(a) = state.active.lock().unwrap().clone() {
            set.insert(a);
        }
        let count = split_pane_count(&state.split_layout.lock().unwrap());
        let slots = state.split_slots.lock().unwrap();
        for (idx, slot) in slots.iter().enumerate() {
            if idx + 1 < count {
                if let SplitSlot::Service { label } = slot {
                    set.insert(label.clone());
                }
            }
        }
    }
    set
}

/// Download handler for a service or popup webview: without it,
/// downloads silently go nowhere. Answers with the native Save As
/// dialog (Downloads first, then the last folder used) and reports
/// start/finish to the UI for its indicator and history.
fn make_download_handler(
    app: tauri::AppHandle,
    download_dir: std::sync::Arc<Mutex<std::path::PathBuf>>,
    source: String,
) -> impl Fn(tauri::Webview, DownloadEvent) -> bool + Send + Sync + 'static {
    move |_webview, event| {
        match event {
            DownloadEvent::Requested { destination, .. } => {
                let suggested = destination
                    .file_name()
                    .map(|n| n.to_string_lossy().into_owned())
                    .filter(|n| !n.trim().is_empty())
                    .unwrap_or_else(|| "sodium-download".to_string());
                let start_dir = download_dir.lock().unwrap().clone();
                let mut dialog = rfd::FileDialog::new().set_file_name(&suggested);
                if !start_dir.as_os_str().is_empty() {
                    dialog = dialog.set_directory(&start_dir);
                }
                match dialog.save_file() {
                    Some(path) => {
                        if let Some(parent) = path.parent() {
                            *download_dir.lock().unwrap() = parent.to_path_buf();
                        }
                        let name = path
                            .file_name()
                            .map(|n| n.to_string_lossy().into_owned())
                            .unwrap_or(suggested);
                        *destination = path;
                        let _ = app.emit_to(UI_LABEL, "download-started", name);
                        true
                    }
                    None => false,
                }
            }
            DownloadEvent::Finished { path, success, .. } => {
                let saved = if success {
                    path.as_ref().map(|p| p.to_string_lossy().into_owned())
                } else {
                    None
                };
                let _ = app.emit_to(
                    UI_LABEL,
                    "download-finished",
                    (saved, source.clone(), success),
                );
                true
            }
            _ => true,
        }
    }
}

/// Global shortcuts owned by Sodium: Ctrl+1..9 (switch service),
/// Ctrl+Tab / Ctrl+Shift+Tab (step through services in sidebar
/// order, v0.18.0), Alt+Space (quick switcher), Ctrl+, (settings
/// panel, v0.12.0) and Alt+Shift+L (lock the app, v0.15.0 — the
/// Rambox pattern). They are registered only while the
/// Sodium window is focused (and released on blur, so other apps keep
/// their keys): keydown events inside a service webview never reach
/// Sodium's own UI, so without this the shortcuts would be dead
/// exactly while the user is chatting.
fn focus_shortcuts() -> Vec<tauri_plugin_global_shortcut::Shortcut> {
    use tauri_plugin_global_shortcut::{Code, Modifiers, Shortcut};
    let mut list: Vec<Shortcut> = [
        Code::Digit1,
        Code::Digit2,
        Code::Digit3,
        Code::Digit4,
        Code::Digit5,
        Code::Digit6,
        Code::Digit7,
        Code::Digit8,
        Code::Digit9,
    ]
    .iter()
    .map(|c| Shortcut::new(Some(Modifiers::CONTROL), *c))
    .collect();
    list.push(Shortcut::new(Some(Modifiers::ALT), Code::Space));
    list.push(Shortcut::new(Some(Modifiers::CONTROL), Code::Comma));
    // Ctrl+Tab steps forward, Ctrl+Shift+Tab steps back through
    // the services in sidebar order (v0.18.0 — the order set in
    // Settings, not most-recently-used; Agung, 8 Des 2026).
    list.push(Shortcut::new(Some(Modifiers::CONTROL), Code::Tab));
    list.push(Shortcut::new(
        Some(Modifiers::CONTROL | Modifiers::SHIFT),
        Code::Tab,
    ));
    list.push(Shortcut::new(
        Some(Modifiers::ALT | Modifiers::SHIFT),
        Code::KeyL,
    ));
    list
}

fn shortcut_index(code: tauri_plugin_global_shortcut::Code) -> Option<usize> {
    use tauri_plugin_global_shortcut::Code;
    match code {
        Code::Digit1 => Some(0),
        Code::Digit2 => Some(1),
        Code::Digit3 => Some(2),
        Code::Digit4 => Some(3),
        Code::Digit5 => Some(4),
        Code::Digit6 => Some(5),
        Code::Digit7 => Some(6),
        Code::Digit8 => Some(7),
        Code::Digit9 => Some(8),
        _ => None,
    }
}

/// Unread count from a service page title: the first "(n)" in the
/// first 40 characters — "(3) WhatsApp", "Inbox (3)", "Kotak Masuk
/// (3)". Capped at 999 so title years like "(2024)" read as 0.
fn parse_unread(title: &str) -> usize {
    let head: String = title.chars().take(40).collect();
    let Some(open) = head.find('(') else { return 0 };
    let rest = &head[open + 1..];
    let Some(close) = rest.find(')') else { return 0 };
    let inner = &rest[..close];
    if inner.is_empty() || !inner.bytes().all(|b| b.is_ascii_digit()) {
        return 0;
    }
    inner.parse().ok().filter(|&n| n <= 999).unwrap_or(0)
}

/// Saved main-window geometry (logical pixels), restored on startup so
/// Sodium reopens where and how big the user left it.
#[derive(serde::Serialize, serde::Deserialize)]
struct WindowStateFile {
    width: f64,
    height: f64,
    x: Option<f64>,
    y: Option<f64>,
}

fn load_window_state(app: &tauri::AppHandle) -> Option<WindowStateFile> {
    let path = app.path().app_data_dir().ok()?.join("window-state.json");
    let text = std::fs::read_to_string(path).ok()?;
    let saved: WindowStateFile = serde_json::from_str(&text).ok()?;
    if saved.width < 900.0 || saved.height < 600.0 || saved.width > 10000.0 || saved.height > 10000.0
    {
        return None;
    }
    if let (Some(x), Some(y)) = (saved.x, saved.y) {
        if x < -10000.0 || x > 10000.0 || y < -10000.0 || y > 10000.0 {
            return None;
        }
    }
    Some(saved)
}

fn save_window_state(app: &tauri::AppHandle, window: &tauri::Window) {
    let (Ok(size), Ok(pos)) = (window.inner_size(), window.outer_position()) else {
        return;
    };
    let scale = window.scale_factor().unwrap_or(1.0);
    let saved = WindowStateFile {
        width: size.width as f64 / scale,
        height: size.height as f64 / scale,
        x: Some(pos.x as f64 / scale),
        y: Some(pos.y as f64 / scale),
    };
    if let Ok(dir) = app.path().app_data_dir() {
        let _ = std::fs::create_dir_all(&dir);
        if let Ok(text) = serde_json::to_string(&saved) {
            let _ = std::fs::write(dir.join("window-state.json"), text);
        }
    }
}

/// Bounds for the link popup: floating over the content area with a
/// margin on every side, below the top bar and the UI's link bar.
fn popup_bounds(window: &tauri::Window) -> (LogicalPosition<f64>, LogicalSize<f64>) {
    let size = logical_inner_size(window);
    let x = SIDEBAR_W + 24.0;
    let y = TOPBAR_H + LINKBAR_H + 16.0;
    let w = (size.width - x - 24.0).max(200.0);
    let h = (size.height - y - 24.0).max(200.0);
    (LogicalPosition::new(x, y), LogicalSize::new(w, h))
}

/// Create one service webview (not yet shown): its own profile
/// folder, link clicks diverted to the popup, downloads handled,
/// title changes forwarded as unread counts.
fn create_service_webview(
    app: &tauri::AppHandle,
    state: &AppState,
    window: &tauri::Window,
    id: &str,
    url: &str,
) -> Result<(), String> {
    let label = label_for(id);
    // Bump this id's profile generation BEFORE its folder is
    // (re)created (v0.16.3): a profile-delete retry still
    // running from an earlier close_service of the same id
    // sees the generation move and abandons its loop instead
    // of deleting this new incarnation's folder mid-flight.
    {
        let mut gen = state.profile_gen.lock().unwrap();
        *gen.entry(id.to_string()).or_insert(0) += 1;
    }
    let data_dir = app
        .path()
        .app_data_dir()
        .map_err(|e| e.to_string())?
        .join("profiles")
        .join(id);
    std::fs::create_dir_all(&data_dir).map_err(|e| e.to_string())?;
    let parsed = tauri::Url::parse(url).map_err(|e| e.to_string())?;
    // Links that ask for a new window (target=_blank, window.open)
    // would be silently dropped by WebView2. Deny the window and
    // tell the UI instead: it shows the link popup over the service.
    let app_for_links = app.clone();
    let app_for_title = app.clone();
    let app_for_perm = app.clone();
    let id_for_title = id.to_string();
    let id_for_perm = id.to_string();
    let mut builder = WebviewBuilder::new(&label, WebviewUrl::External(parsed.clone()))
        .data_directory(data_dir)
        // Tauri's own drop handler replaces WebView2's on Windows,
        // so dropped files would never reach the page (no attaching
        // files in WhatsApp). Disabling it lets the page handle drops.
        .disable_drag_drop_handler()
        .on_new_window(move |u, _features| {
            let _ = app_for_links.emit_to(UI_LABEL, "link-clicked", u.to_string());
            NewWindowResponse::Deny
        })
        .on_download(make_download_handler(
            app.clone(),
            state.download_dir.clone(),
            id.to_string(),
        ))
        .on_document_title_changed(move |_wv, title| {
            let count = parse_unread(&title);
            let _ = app_for_title.emit_to(
                UI_LABEL,
                "unread-changed",
                (id_for_title.clone(), count),
            );
        })
        // Notification permission is answered HERE, on the service
        // webview itself. The app-level handler on the Builder does
        // not reach webviews created at runtime, so service pages
        // were silently denied by WebView2's unanswered-request
        // default (Shopee Seller Chat showed a "browser is blocking
        // notifications" banner). The per-service policy comes from
        // AppState (UI setting, see set_service_notif); no entry
        // means "allow", the historical intent. Microphone and
        // camera requests (v0.8.8) are answered the same way from
        // the media policy (see set_service_media): before this,
        // they fell through to the Default arm and WebView2 denied
        // them silently, so calls could never get the mic/camera.
        .on_permission_request(move |_, kind| match kind {
            PermissionKind::Notifications => {
                let state = app_for_perm.state::<AppState>();
                // Mode Senyap (v0.13.0): the global override is
                // checked BEFORE the per-service policy and wins
                // over it; the policy map itself is never written
                // by the mute, so ending the mute restores the
                // exact previous answers.
                if *state.global_mute.lock().unwrap() {
                    return PermissionResponse::Deny;
                }
                let policy = state.notif_policy.lock().unwrap();
                match policy.get(&id_for_perm).map(String::as_str) {
                    Some("default") => PermissionResponse::Default,
                    Some("deny") => PermissionResponse::Deny,
                    _ => PermissionResponse::Allow,
                }
            }
            PermissionKind::Microphone | PermissionKind::Camera => {
                let state = app_for_perm.state::<AppState>();
                let policy = state.media_policy.lock().unwrap();
                match policy.get(&id_for_perm).map(String::as_str) {
                    Some("default") => PermissionResponse::Default,
                    Some("deny") => PermissionResponse::Deny,
                    _ => PermissionResponse::Allow,
                }
            }
            _ => PermissionResponse::Default,
        });
    // Bridge (v0.10.0): every service page gets the shared
    // bridge script as an initialization script (main frame).
    // It reports page notifications and a liveness hello back
    // over WebView2 WebMessage; the receiving end is attached
    // right after the webview is created (see attach_bridge).
    //
    // YouTube services with the adblock on get the adblock
    // script too — CONCATENATED behind the bridge script in
    // ONE initialization_script call (v0.10.1). v0.10.0 made
    // two separate calls; if repeated calls replace rather
    // than append in the locked Tauri/wry version, the second
    // call would silently wipe the first script. One call
    // removes the question whatever the semantics are. Bridge
    // first, adblock after, separated by a newline and a stray
    // semicolon so the two files can never fuse into one
    // statement. Webviews that are already alive are not
    // touched — the scripts apply from the next time the
    // service is created.
    let is_yt = parsed.host_str().map(is_youtube_host).unwrap_or(false);
    let mut init_script = String::from(BRIDGE_SCRIPT);
    if *state.adblock_enabled.lock().unwrap() && is_yt {
        let script = state.adblock_script.lock().unwrap().clone();
        if !script.is_empty() {
            init_script.push_str("\n;\n");
            init_script.push_str(&script);
        }
    }
    builder = builder.initialization_script(init_script);
    let (pos, size) = service_bounds(window);
    let wv = window
        .add_child(builder, pos, size)
        .map_err(|e| e.to_string())?;
    attach_bridge(app, &wv, id);
    // Download observer (v0.14.0): progress for this
    // webview's downloads, through the same with_webview
    // channel as the bridge — see attach_download_observer
    // for the observe-only discipline.
    attach_download_observer(app, &wv, id);
    if is_yt {
        attach_yt_adblock_filter(app, &wv);
    }
    Ok(())
}

/// Pure URL predicate for Layer 1 YouTube network ad blocking.
/// Always verified inside WebResourceRequested so even if another
/// WebView2 subscriber registers a wider filter (such as "*"), we
/// NEVER block normal YouTube pages, API calls, or video chunks.
fn is_yt_ad_url(uri: &str) -> bool {
    let Ok(parsed) = tauri::Url::parse(uri) else {
        return false;
    };
    let Some(host) = parsed.host_str() else {
        return false;
    };
    const AD_HOSTS: &[&str] = &[
        "doubleclick.net",
        "googlesyndication.com",
        "googleadservices.com",
        "adservice.google.com",
        "google-analytics.com",
    ];
    if AD_HOSTS
        .iter()
        .any(|d| host == *d || host.ends_with(&format!(".{d}")))
    {
        return true;
    }
    if is_youtube_host(host) {
        let path = parsed.path();
        return path.starts_with("/pagead/")
            || path.starts_with("/api/stats/ads")
            || path.starts_with("/ptracking")
            || path.starts_with("/get_midroll_info")
            || path.starts_with("/pcs/activeview");
    }
    false
}

/// Network-level YouTube ad blocker on WebView2 (Ludiem): registers targeted
/// wildcard filters so only known ad/tracker URLs trigger our callback (zero
/// overhead on video chunks or normal YouTube traffic), re-verifies each URI
/// with `is_yt_ad_url`, and responds with a synthetic 204 No Content when
/// `adblock_enabled` is true.
#[cfg(target_os = "windows")]
fn attach_yt_adblock_filter(app: &tauri::AppHandle, wv: &tauri::Webview) {
    use webview2_com::Microsoft::Web::WebView2::Win32::{
        ICoreWebView2, ICoreWebView2_2, COREWEBVIEW2_WEB_RESOURCE_CONTEXT_ALL,
    };
    use webview2_com::{take_pwstr, WebResourceRequestedEventHandler};
    use windows::core::{Interface, HSTRING, PWSTR};

    const AD_URL_FILTERS: &[&str] = &[
        "*://*.doubleclick.net/*",
        "*://doubleclick.net/*",
        "*://*.googlesyndication.com/*",
        "*://googlesyndication.com/*",
        "*://*.googleadservices.com/*",
        "*://googleadservices.com/*",
        "*://adservice.google.com/*",
        "*://*.google-analytics.com/*",
        "*://*.youtube.com/pagead/*",
        "*://youtube.com/pagead/*",
        "*://*.youtube.com/api/stats/ads*",
        "*://youtube.com/api/stats/ads*",
        "*://*.youtube.com/ptracking*",
        "*://youtube.com/ptracking*",
        "*://*.youtube.com/get_midroll_info*",
        "*://youtube.com/get_midroll_info*",
        "*://*.youtube.com/pcs/activeview*",
        "*://youtube.com/pcs/activeview*",
    ];

    let app = app.clone();
    let _ = wv.with_webview(move |platform| unsafe {
        let Ok(core_wv): Result<ICoreWebView2, _> = platform.controller().CoreWebView2() else {
            return;
        };
        for pat in AD_URL_FILTERS {
            let h = HSTRING::from(*pat);
            let _ = core_wv.AddWebResourceRequestedFilter(&h, COREWEBVIEW2_WEB_RESOURCE_CONTEXT_ALL);
        }
        let Ok(wv2) = core_wv.cast::<ICoreWebView2_2>() else {
            return;
        };
        let Ok(env) = wv2.Environment() else {
            return;
        };
        let handler = WebResourceRequestedEventHandler::create(Box::new(move |_sender, args| {
            let Some(args) = args else {
                return Ok(());
            };
            let state = app.state::<AppState>();
            if !*state.adblock_enabled.lock().unwrap() {
                return Ok(());
            }
            let Ok(req) = args.Request() else {
                return Ok(());
            };
            let mut raw_uri = PWSTR::null();
            if req.Uri(&mut raw_uri).is_err() {
                return Ok(());
            }
            let uri = take_pwstr(raw_uri);
            if !is_yt_ad_url(&uri) {
                return Ok(());
            }
            if let Ok(resp) = env.CreateWebResourceResponse(
                None,
                204,
                windows::core::w!("No Content"),
                windows::core::w!("Access-Control-Allow-Origin: *"),
            ) {
                let _ = args.SetResponse(&resp);
            }
            Ok(())
        }));
        let mut token = Default::default();
        let _ = core_wv.add_WebResourceRequested(&handler, &mut token);
    });
}

#[cfg(not(target_os = "windows"))]
fn attach_yt_adblock_filter(_app: &tauri::AppHandle, _wv: &tauri::Webview) {}

/// Attach the receiving end of the bridge (v0.10.0) to
/// one service webview.
///
/// The bridge channel is WebView2's own host messaging: the
/// page calls `window.chrome.webview.postMessage(json)` and the
/// host hears it as the CoreWebView2 `WebMessageReceived`
/// event. The controller comes from Tauri's `with_webview`
/// (`PlatformWebview::controller()`); the handler registration
/// mirrors the one wry itself uses for Tauri's IPC, and the two
/// coexist — WebView2 events are multi-subscriber, and our
/// parser ignores everything that is not a bridge report
/// (Tauri's IPC strings included). The alternatives were
/// weighed and rejected (BLUEPRINT seksi 16): a Tauri remote
/// capability would hand arbitrary user-chosen origins an
/// invoke surface, and a localhost bridge adds a listening
/// server plus token distribution for no gain.
///
/// Security: a page message is untrusted input. It can only
/// ever be DATA for handle_bridge_message — no message shape
/// reaches a command, a shell, or an eval.
///
/// v0.10.1 hardening: v0.10.0 swallowed every failure on this
/// path (the with_webview result, a CoreWebView2 error, the
/// registration result), so a dead registration was silent
/// and permanent — one of the two suspects for Agung's
/// "no media detected at all" test. Now the handler counts
/// RAW contact before anything else.
///
/// v0.14.1 — the mark is CLAIMED synchronously, before the
/// closure is queued, and released inside the closure when
/// registration actually fails, so ensure_bridge_attached
/// can still retry a failed registration. The v0.10.1
/// version marked the label inside the closure, after
/// registration returned Ok — but with_webview only QUEUES
/// the closure on the event loop (tauri-runtime-wry's
/// with_webview is a send_user_message), and the show paths
/// call ensure_bridge_attached synchronously right after
/// create_service_webview. They always saw an empty set and
/// attached a second handler; WebMessageReceived is
/// multi-subscriber, so every bridge report was delivered
/// twice and every notification recorded twice (Agung's
/// duplicate-panel report, 29 Nov 2026). The up-front claim
/// makes registration exactly-once however the calls
/// interleave.
#[cfg(target_os = "windows")]
fn attach_bridge(app: &tauri::AppHandle, wv: &tauri::Webview, id: &str) {
    use webview2_com::Microsoft::Web::WebView2::Win32::ICoreWebView2;
    use webview2_com::{take_pwstr, WebMessageReceivedEventHandler};
    use windows::core::PWSTR;

    let app = app.clone();
    let id = id.to_string();
    // Claim the label before queueing anything (v0.14.1,
    // see the doc comment): a label already claimed is
    // never attached twice, however the callers interleave.
    {
        let state = app.state::<AppState>();
        if !state
            .bridge_attached
            .lock()
            .unwrap()
            .insert(label_for(&id))
        {
            return;
        }
    }
    let _ = wv.with_webview(move |platform| {
        let controller = platform.controller();
        let core: ICoreWebView2 = match unsafe { controller.CoreWebView2() } {
            Ok(c) => c,
            Err(_) => {
                // Release the claim so the show paths can
                // retry instead of leaving the bridge dead.
                let state = app.state::<AppState>();
                state
                    .bridge_attached
                    .lock()
                    .unwrap()
                    .remove(&label_for(&id));
                return;
            }
        };
        let label = label_for(&id);
        let handler_app = app.clone();
        let handler_id = id.clone();
        let handler = WebMessageReceivedEventHandler::create(Box::new(move |_sender, args| {
            // Liveness before everything (v0.10.1): count the
            // RAW callback — before the message is extracted,
            // let alone parsed. The count measures whether the
            // channel itself is alive.
            {
                let state = handler_app.state::<AppState>();
                let mut contacts = state.bridge_contacts.lock().unwrap();
                let contact = contacts.entry(handler_id.clone()).or_default();
                contact.count += 1;
                contact.last_ms = unix_ms();
            }
            let Some(args) = args else {
                return Ok(());
            };
            let mut raw = PWSTR::null();
            if unsafe { args.TryGetWebMessageAsString(&mut raw) }.is_err() {
                // Not a string message (an object post): not a
                // bridge report — our script always posts a
                // JSON string.
                return Ok(());
            }
            let text = take_pwstr(raw);
            handle_bridge_message(&handler_app, &handler_id, &text);
            Ok(())
        }));
        let mut token = Default::default();
        if unsafe { core.add_WebMessageReceived(&handler, &mut token) }.is_err() {
            // Registration failed: release the v0.14.1 claim
            // so ensure_bridge_attached can retry on the
            // next show (the retry insurance itself is
            // v0.10.1).
            let state = app.state::<AppState>();
            state.bridge_attached.lock().unwrap().remove(&label);
        }
    });
}

/// Sodium ships for Windows only; anywhere else the bridge is
/// simply absent and pages cannot report notifications.
#[cfg(not(target_os = "windows"))]
fn attach_bridge(_app: &tauri::AppHandle, _wv: &tauri::Webview, _id: &str) {}

/// Re-attach insurance (v0.10.1): paths that SHOW a service
/// call this so a live webview whose handler registration
/// failed silently at creation time gets a second chance,
/// instead of a bridge that stays dead for the webview's
/// whole life. bridge_attached is the guard against double
/// registration: a label already in the set is never
/// attached twice.
fn ensure_bridge_attached(app: &tauri::AppHandle, state: &AppState, id: &str) {
    let label = label_for(id);
    if state.bridge_attached.lock().unwrap().contains(&label) {
        return;
    }
    if let Some(wv) = app.get_webview(&label) {
        attach_bridge(app, &wv, id);
    }
}

/// Drop one webview's download-observer state (v0.14.0):
/// its registration mark (so a re-created webview is
/// observed again) and every tracked operation that came
/// from it (their handles aim at a webview that no longer
/// exists). Called everywhere a webview is destroyed —
/// eviction, close_service, close_webview, popup close —
/// next to clear_bridge_state.
///
/// The UI hears about every dropped entry first
/// (v0.16.1, "download-orphaned"): a dropped operation can
/// never report again, so without the event the drawer's
/// row would sit on "downloading" forever, its Jeda /
/// Batal aimed at an id Rust no longer holds — exactly
/// the frozen-popup-download bug this event exists to
/// prevent.
fn clear_download_state(app: &tauri::AppHandle, state: &AppState, label: &str, source: &str) {
    state.dl_observed.lock().unwrap().remove(label);
    let dropped: Vec<String> = {
        let map = state.dl_ops.lock().unwrap();
        map.iter()
            .filter(|(_, e)| e.source == source)
            .map(|(id, _)| id.clone())
            .collect()
    };
    for id in &dropped {
        let _ = app.emit_to(UI_LABEL, "download-orphaned", id.clone());
    }
    if !dropped.is_empty() {
        state
            .dl_ops
            .lock()
            .unwrap()
            .retain(|_, e| e.source != source);
    }
}

/// Attach the download observer (v0.14.0) to one webview
/// that carries the Tauri download handler (services, the
/// link popup, the UI webview itself).
///
/// Tauri's DownloadEvent knows only start and finish — no
/// progress exists anywhere in the Tauri/wry layer — so,
/// exactly like the bridge, this goes one level down: the
/// CoreWebView2 behind `with_webview` is cast to
/// ICoreWebView2_4, which owns add_DownloadStarting, and
/// every DownloadOperation gets BytesReceivedChanged +
/// StateChanged subscriptions feeding the downloads drawer.
///
/// THE OBSERVER ONLY OBSERVES. wry registers its own
/// DownloadStarting handler for the Save As flow and alone
/// decides the final path through SetResultFilePath /
/// SetHandled / SetCancel on the event args. COM events are
/// multi-subscriber but the call order between subscribers
/// is not guaranteed, so this handler must NEVER call those
/// three methods — the moment it writes, whose write lands
/// last becomes a race. The authoritative final path keeps
/// arriving through the existing Tauri download-finished
/// event; the observer reads ResultFilePath off the
/// operation only to label its own progress rows.
#[cfg(target_os = "windows")]
fn attach_download_observer(app: &tauri::AppHandle, wv: &tauri::Webview, source: &str) {
    use webview2_com::Microsoft::Web::WebView2::Win32::{ICoreWebView2, ICoreWebView2_4};
    use webview2_com::DownloadStartingEventHandler;
    use windows::core::Interface;

    let label = wv.label().to_string();
    {
        let state = app.state::<AppState>();
        if !state.dl_observed.lock().unwrap().insert(label.clone()) {
            return; // already observed
        }
    }
    let app = app.clone();
    let source = source.to_string();
    let _ = wv.with_webview(move |platform| {
        let controller = platform.controller();
        let core: ICoreWebView2 = match unsafe { controller.CoreWebView2() } {
            Ok(c) => c,
            Err(_) => {
                let state = app.state::<AppState>();
                state.dl_observed.lock().unwrap().remove(&label);
                return;
            }
        };
        let core4: ICoreWebView2_4 = match core.cast() {
            Ok(c) => c,
            Err(_) => {
                let state = app.state::<AppState>();
                state.dl_observed.lock().unwrap().remove(&label);
                return;
            }
        };
        let handler_app = app.clone();
        let handler_source = source.clone();
        let handler = DownloadStartingEventHandler::create(Box::new(move |_sender, args| {
            let Some(args) = args else {
                return Ok(());
            };
            let op = unsafe { args.DownloadOperation() }?;
            register_download(&handler_app, &handler_source, op);
            Ok(())
        }));
        let mut token = Default::default();
        if unsafe { core4.add_DownloadStarting(&handler, &mut token) }.is_err() {
            // Registration failed: unmark, so a later attach
            // (or the webview's re-creation) can retry instead
            // of leaving the observer silently dead.
            let state = app.state::<AppState>();
            state.dl_observed.lock().unwrap().remove(&label);
        }
    });
}

/// Sodium ships for Windows only; anywhere else there is
/// simply no download observer and the drawer keeps the
/// start/finish behaviour it had before v0.14.0.
#[cfg(not(target_os = "windows"))]
fn attach_download_observer(_app: &tauri::AppHandle, _wv: &tauri::Webview, _source: &str) {}

/// Register one freshly started download with the observer
/// (v0.14.0): mint its id, store the live operation for the
/// Batal / Jeda / Lanjut commands (and as the eviction
/// protection marker), and subscribe to its progress and
/// state events. Terminal bookkeeping lives in the state
/// handler: completed and user-cancelled entries are
/// removed at once; paused entries stay (Lanjut needs the
/// handle); interrupted entries stay only while the server
/// says the download can resume.
#[cfg(target_os = "windows")]
fn register_download(
    app: &tauri::AppHandle,
    source: &str,
    op: webview2_com::Microsoft::Web::WebView2::Win32::ICoreWebView2DownloadOperation,
) {
    use webview2_com::Microsoft::Web::WebView2::Win32::{
        COREWEBVIEW2_DOWNLOAD_STATE, COREWEBVIEW2_DOWNLOAD_STATE_COMPLETED,
        COREWEBVIEW2_DOWNLOAD_STATE_IN_PROGRESS,
        COREWEBVIEW2_DOWNLOAD_INTERRUPT_REASON_USER_CANCELED,
        COREWEBVIEW2_DOWNLOAD_INTERRUPT_REASON_USER_PAUSED,
    };
    use webview2_com::{BytesReceivedChangedEventHandler, StateChangedEventHandler};
    use windows::core::BOOL;

    let id = {
        let state = app.state::<AppState>();
        let seq = state
            .dl_seq
            .fetch_add(1, std::sync::atomic::Ordering::SeqCst)
            + 1;
        let id = format!("dl-{seq}");
        state.dl_ops.lock().unwrap().insert(
            id.clone(),
            DlOp {
                op: DlOperation(op.clone()),
                source: source.to_string(),
                last_emit_ms: 0,
                last_received: -1,
            },
        );
        id
    };

    let progress_app = app.clone();
    let progress_id = id.clone();
    let progress = BytesReceivedChangedEventHandler::create(Box::new(move |sender, _args| {
        if sender.is_some() {
            emit_download_progress(&progress_app, &progress_id, false);
        }
        Ok(())
    }));
    let mut token = Default::default();
    let _ = unsafe { op.add_BytesReceivedChanged(&progress, &mut token) };

    let state_app = app.clone();
    let on_state = StateChangedEventHandler::create(Box::new(move |sender, _args| {
        let Some(op) = sender else {
            return Ok(());
        };
        let mut st = COREWEBVIEW2_DOWNLOAD_STATE::default();
        if unsafe { op.State(&mut st) }.is_err() {
            return Ok(());
        }
        if st == COREWEBVIEW2_DOWNLOAD_STATE_IN_PROGRESS {
            emit_download_progress(&state_app, &id, false);
            return Ok(());
        }
        // Every other state is reported at once (forced past
        // the throttle): the drawer must never sit on a stale
        // "downloading" row.
        emit_download_progress(&state_app, &id, true);
        if st == COREWEBVIEW2_DOWNLOAD_STATE_COMPLETED {
            remove_dl_op(&state_app, &id);
            settle_popup_close(&state_app);
            return Ok(());
        }
        // INTERRUPTED: why decides what happens to the entry.
        let mut reason = Default::default();
        let _ = unsafe { op.InterruptReason(&mut reason) };
        if reason == COREWEBVIEW2_DOWNLOAD_INTERRUPT_REASON_USER_CANCELED {
            // Includes a Save As the user backed out of (wry
            // cancels the operation from its own handler):
            // the UI drops those without a history row, as
            // before v0.14.0.
            remove_dl_op(&state_app, &id);
        } else if reason == COREWEBVIEW2_DOWNLOAD_INTERRUPT_REASON_USER_PAUSED {
            // Paused: the entry (and its eviction protection)
            // stays — Lanjut calls Resume on this very handle.
        } else {
            let mut can = BOOL::default();
            let _ = unsafe { op.CanResume(&mut can) };
            if !can.as_bool() {
                // Dead for good: nothing left to call.
                remove_dl_op(&state_app, &id);
            }
        }
        settle_popup_close(&state_app);
        Ok(())
    }));
    let mut token = Default::default();
    let _ = unsafe { op.add_StateChanged(&on_state, &mut token) };
}

/// Forget one tracked download (v0.14.0): its operation
/// handle, its emit bookkeeping and its eviction protection
/// all end here.
fn remove_dl_op(app: &tauri::AppHandle, id: &str) {
    let state = app.state::<AppState>();
    state.dl_ops.lock().unwrap().remove(id);
}

/// Finish a deferred link-popup close (v0.16.1): the popup
/// was asked to close while one of its downloads was in
/// flight, so it was only hidden (see close_link_popup).
/// Once its last tracked download has left dl_ops, destroy
/// it for real. Called from the observer's state handler —
/// the one place entries leave on state changes — and a
/// no-op unless a close is actually deferred.
fn settle_popup_close(app: &tauri::AppHandle) {
    let state = app.state::<AppState>();
    if !state
        .popup_close_deferred
        .load(std::sync::atomic::Ordering::SeqCst)
    {
        return;
    }
    if state
        .dl_ops
        .lock()
        .unwrap()
        .values()
        .any(|e| e.source == "link-popup")
    {
        return;
    }
    state
        .popup_close_deferred
        .store(false, std::sync::atomic::Ordering::SeqCst);
    if let Some(wv) = app.get_webview(POPUP_LABEL) {
        let _ = wv.close();
    }
    clear_download_state(app, &state, POPUP_LABEL, "link-popup");
}

/// Short localized label for an interrupt reason (v0.14.0),
/// shown on failed rows in the downloads drawer. Grouped
/// coarsely on purpose: the user needs "the network died"
/// vs "the server refused", not a hex code.
#[cfg(target_os = "windows")]
fn dl_reason_label(
    reason: webview2_com::Microsoft::Web::WebView2::Win32::COREWEBVIEW2_DOWNLOAD_INTERRUPT_REASON,
    lang: &str,
) -> String {
    use webview2_com::Microsoft::Web::WebView2::Win32::*;
    let en = lang == "en";
    let text = if reason == COREWEBVIEW2_DOWNLOAD_INTERRUPT_REASON_NETWORK_DISCONNECTED
        || reason == COREWEBVIEW2_DOWNLOAD_INTERRUPT_REASON_NETWORK_FAILED
        || reason == COREWEBVIEW2_DOWNLOAD_INTERRUPT_REASON_NETWORK_SERVER_DOWN
        || reason == COREWEBVIEW2_DOWNLOAD_INTERRUPT_REASON_NETWORK_TIMEOUT
        || reason == COREWEBVIEW2_DOWNLOAD_INTERRUPT_REASON_NETWORK_INVALID_REQUEST
    {
        if en { "Network error" } else { "Jaringan bermasalah" }
    } else if reason == COREWEBVIEW2_DOWNLOAD_INTERRUPT_REASON_SERVER_UNAUTHORIZED
        || reason == COREWEBVIEW2_DOWNLOAD_INTERRUPT_REASON_SERVER_FORBIDDEN
    {
        if en { "Server denied access" } else { "Server menolak akses" }
    } else if reason == COREWEBVIEW2_DOWNLOAD_INTERRUPT_REASON_SERVER_BAD_CONTENT
        || reason == COREWEBVIEW2_DOWNLOAD_INTERRUPT_REASON_SERVER_FAILED
        || reason == COREWEBVIEW2_DOWNLOAD_INTERRUPT_REASON_SERVER_NO_RANGE
        || reason == COREWEBVIEW2_DOWNLOAD_INTERRUPT_REASON_SERVER_CERTIFICATE_PROBLEM
        || reason == COREWEBVIEW2_DOWNLOAD_INTERRUPT_REASON_SERVER_UNEXPECTED_RESPONSE
        || reason == COREWEBVIEW2_DOWNLOAD_INTERRUPT_REASON_SERVER_CONTENT_LENGTH_MISMATCH
        || reason == COREWEBVIEW2_DOWNLOAD_INTERRUPT_REASON_SERVER_CROSS_ORIGIN_REDIRECT
    {
        if en { "Server error" } else { "Server bermasalah" }
    } else if reason == COREWEBVIEW2_DOWNLOAD_INTERRUPT_REASON_FILE_NO_SPACE {
        if en { "Disk full" } else { "Ruang disk habis" }
    } else if reason == COREWEBVIEW2_DOWNLOAD_INTERRUPT_REASON_FILE_ACCESS_DENIED
        || reason == COREWEBVIEW2_DOWNLOAD_INTERRUPT_REASON_FILE_BLOCKED_BY_POLICY
    {
        if en { "File access denied" } else { "Akses berkas ditolak" }
    } else if reason == COREWEBVIEW2_DOWNLOAD_INTERRUPT_REASON_FILE_MALICIOUS
        || reason == COREWEBVIEW2_DOWNLOAD_INTERRUPT_REASON_FILE_SECURITY_CHECK_FAILED
    {
        if en { "Blocked by security check" } else { "Diblokir pemeriksaan keamanan" }
    } else if reason == COREWEBVIEW2_DOWNLOAD_INTERRUPT_REASON_USER_SHUTDOWN {
        if en { "App closed" } else { "Aplikasi ditutup" }
    } else {
        if en { "Interrupted" } else { "Terputus" }
    };
    text.to_string()
}

/// Read one tracked download's operation and report it to
/// the UI as "download-progress" (v0.14.0). Progress emits
/// are throttled to ±4/second per download (a byte event can
/// fire far more often than any bar can move); state changes
/// pass `force` and always land. The status string is
/// derived here, from the operation itself — INTERRUPTED +
/// USER_PAUSED is "paused", INTERRUPTED + USER_CANCELED is
/// "cancelled", any other interruption is "interrupted".
#[cfg(target_os = "windows")]
fn emit_download_progress(app: &tauri::AppHandle, id: &str, force: bool) {
    use webview2_com::Microsoft::Web::WebView2::Win32::{
        COREWEBVIEW2_DOWNLOAD_STATE_COMPLETED, COREWEBVIEW2_DOWNLOAD_STATE_IN_PROGRESS,
        COREWEBVIEW2_DOWNLOAD_INTERRUPT_REASON_USER_CANCELED,
        COREWEBVIEW2_DOWNLOAD_INTERRUPT_REASON_USER_PAUSED,
    };
    use webview2_com::take_pwstr;
    use windows::core::{BOOL, PWSTR};

    let state = app.state::<AppState>();
    let (op, source) = {
        let map = state.dl_ops.lock().unwrap();
        match map.get(id) {
            Some(e) => (e.op.0.clone(), e.source.clone()),
            None => return,
        }
    };
    let mut received: i64 = 0;
    let mut total: i64 = -1;
    let mut st = Default::default();
    let mut reason = Default::default();
    let mut can = BOOL::default();
    let mut raw_path = PWSTR::null();
    unsafe {
        let _ = op.BytesReceived(&mut received);
        let _ = op.TotalBytesToReceive(&mut total);
        let _ = op.State(&mut st);
        let _ = op.InterruptReason(&mut reason);
        let _ = op.CanResume(&mut can);
        let _ = op.ResultFilePath(&mut raw_path);
    }
    let path = take_pwstr(raw_path);
    let status = if st == COREWEBVIEW2_DOWNLOAD_STATE_IN_PROGRESS {
        "downloading"
    } else if st == COREWEBVIEW2_DOWNLOAD_STATE_COMPLETED {
        "completed"
    } else if reason == COREWEBVIEW2_DOWNLOAD_INTERRUPT_REASON_USER_PAUSED {
        "paused"
    } else if reason == COREWEBVIEW2_DOWNLOAD_INTERRUPT_REASON_USER_CANCELED {
        "cancelled"
    } else {
        "interrupted"
    };
    let now = unix_ms();
    {
        let mut map = state.dl_ops.lock().unwrap();
        let Some(entry) = map.get_mut(id) else {
            return;
        };
        if !force && now.saturating_sub(entry.last_emit_ms) < 240 && received != total {
            return; // throttled: nothing the bar would show has changed enough
        }
        entry.last_emit_ms = now;
        entry.last_received = received;
    }
    let name = std::path::Path::new(&path)
        .file_name()
        .map(|n| n.to_string_lossy().into_owned())
        .unwrap_or_default();
    let _ = app.emit_to(
        UI_LABEL,
        "download-progress",
        DownloadProgress {
            id: id.to_string(),
            source,
            name,
            path,
            received,
            total,
            status: status.to_string(),
            can_resume: can.as_bool(),
            reason: if status == "interrupted" {
                let lang = state.lang.lock().unwrap().clone();
                dl_reason_label(reason, &lang)
            } else {
                String::new()
            },
        },
    );
}

/// Call one method on a tracked download's live operation
/// (v0.14.0) — the shared body of the Batal / Jeda / Lanjut
/// commands. The state handler hears about the result and
/// does the bookkeeping; the commands themselves only call.
///
/// Since v0.16.1 the call REPORTS its outcome: an unknown
/// id (the entry is gone — its source webview was destroyed
/// and the handle dropped) or a failed COM call (the
/// operation is dead) comes back as Err, so the UI can tell
/// the user and retire its row instead of the click landing
/// nowhere, silently, forever.
#[cfg(target_os = "windows")]
fn with_dl_op(
    state: &AppState,
    id: &str,
    f: impl Fn(&webview2_com::Microsoft::Web::WebView2::Win32::ICoreWebView2DownloadOperation) -> Result<(), String>,
) -> Result<(), String> {
    let op = {
        state
            .dl_ops
            .lock()
            .unwrap()
            .get(id)
            .map(|e| e.op.0.clone())
    };
    match op {
        Some(op) => f(&op),
        None => {
            let en = state.lang.lock().unwrap().as_str() == "en";
            Err(if en {
                "Download is no longer active."
            } else {
                "Unduhan sudah tidak berjalan."
            }
            .to_string())
        }
    }
}

/// Cancel one in-flight download (v0.14.0). The operation
/// turns INTERRUPTED / USER_CANCELED, the observer reports
/// "cancelled" and drops the entry. When the call itself
/// fails (v0.16.1) the stored entry is dropped here too —
/// a dead handle must not keep vouching for the download
/// (eviction protection, the live-id set) — and the error
/// still reaches the UI so it can retire its row: Batal
/// always makes the row go away.
#[tauri::command]
fn download_cancel(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
    id: String,
) -> Result<(), String> {
    #[cfg(target_os = "windows")]
    {
        let r = with_dl_op(&state, &id, |op| {
            unsafe { op.Cancel() }.map_err(|e| e.to_string())
        });
        if r.is_err() {
            state.dl_ops.lock().unwrap().remove(&id);
            // No state change will follow from a dead
            // operation, so a deferred popup close that was
            // waiting on this entry must settle here.
            settle_popup_close(&app);
        }
        return r;
    }
    #[cfg(not(target_os = "windows"))]
    return Err("Unduhan tidak didukung di platform ini.".to_string());
}

/// Pause one in-flight download (v0.14.0). The operation
/// turns INTERRUPTED / USER_PAUSED and KEEPS its observer
/// entry, so Lanjut can resume this very download.
#[tauri::command]
fn download_pause(state: State<'_, AppState>, id: String) -> Result<(), String> {
    #[cfg(target_os = "windows")]
    return with_dl_op(&state, &id, |op| {
        unsafe { op.Pause() }.map_err(|e| e.to_string())
    });
    #[cfg(not(target_os = "windows"))]
    return Err("Unduhan tidak didukung di platform ini.".to_string());
}

/// Resume one paused or interrupted download (v0.14.0).
/// Only meaningful while WebView2 reports CanResume for it;
/// the UI only offers the button then.
#[tauri::command]
fn download_resume(state: State<'_, AppState>, id: String) -> Result<(), String> {
    #[cfg(target_os = "windows")]
    return with_dl_op(&state, &id, |op| {
        unsafe { op.Resume() }.map_err(|e| e.to_string())
    });
    #[cfg(not(target_os = "windows"))]
    return Err("Unduhan tidak didukung di platform ini.".to_string());
}

/// Ids of the downloads Rust still holds a live operation
/// for (v0.16.1). The downloads drawer reconciles its
/// running rows against this set when it opens: a row
/// whose id is absent has no operation behind it anymore
/// (its source webview is gone) and is retired as
/// interrupted instead of hanging in "Sedang berjalan"
/// forever.
#[tauri::command]
fn download_live_ids(state: State<'_, AppState>) -> Vec<String> {
    state.dl_ops.lock().unwrap().keys().cloned().collect()
}

/// Which of these paths still name an existing file
/// (v0.14.0): the downloads drawer's lazy stale-row check,
/// batched so one render costs one call.
#[tauri::command]
fn files_exist(paths: Vec<String>) -> Vec<bool> {
    paths
        .iter()
        .map(|p| std::path::Path::new(p).is_file())
        .collect()
}

/// SHA-256 of a local file, hex-encoded (S7, v0.17.2): the UI
/// verifies a downloaded update installer against the digest
/// GitHub publishes for that asset before the Install button
/// becomes available. Sync command, no State, no new API
/// surface beyond std::fs and the sha2 crate (already in
/// Cargo.lock as a transitive dependency at 0.11.2).
#[tauri::command]
fn file_sha256(path: String) -> Result<String, String> {
    // R40: stream in 64 KiB chunks instead of reading the whole
    // file into RAM, and refuse files above 1 GiB before reading.
    const MAX_HASH_BYTES: u64 = 1024 * 1024 * 1024;
    let file = std::fs::File::open(&path).map_err(|e| e.to_string())?;
    let len = file.metadata().map_err(|e| e.to_string())?.len();
    if len > MAX_HASH_BYTES {
        return Err("file terlalu besar untuk di-hash (maks 1 GiB)".to_string());
    }
    use sha2::Digest;
    use std::io::Read;
    let mut hasher = sha2::Sha256::new();
    let mut reader = std::io::BufReader::new(file);
    let mut buf = [0u8; 64 * 1024];
    loop {
        let n = reader.read(&mut buf).map_err(|e| e.to_string())?;
        if n == 0 {
            break;
        }
        hasher.update(&buf[..n]);
    }
    // sha2 0.11's digest Output does not implement LowerHex,
    // so encode the hex by hand, byte by byte.
    Ok(hasher
        .finalize()
        .iter()
        .map(|b| format!("{:02x}", b))
        .collect::<String>())
}

/// One bounded string field out of a bridge message: anything
/// that is not a string is empty, anything longer is cut.
fn bridge_str(v: &serde_json::Value, key: &str, max: usize) -> String {
    match v.get(key).and_then(|x| x.as_str()) {
        Some(s) => s.chars().take(max).collect(),
        None => String::new(),
    }
}

/// What record_notification did with one report (v0.14.1).
enum NotifRecord {
    /// A genuinely new entry was appended.
    Added,
    /// A tagged entry was replaced by its update.
    Replaced,
    /// A duplicate report was refused; the store is unchanged.
    Dropped,
}

/// Insert one recorded notification into the store,
/// applying the v0.14.1 dedupe rules, and report what
/// happened. Live reports and the startup load both go
/// through here, so a store already holding doubled
/// entries cleans itself on the first start after the
/// update.
///
/// Why this exists: v0.14.0 and earlier could record one
/// visible notification twice — the root cause was double
/// handler registration (see attach_bridge), fixed there,
/// but the store takes no chances: a duplicate is refused
/// here however it arrived twice (double delivery, two
/// frames reporting the same event, a page calling both
/// hooked doors for one event).
///
/// Rules, in order:
/// - Tag (Notification API semantics): a report with a
///   non-empty tag whose tag matches the most recent entry
///   from the same service REPLACES that entry — contents
///   and time refreshed, the entry moves to the newest
///   position, the count is unchanged.
/// - Identical repeat: a report identical to one already
///   stored (same service, title and body) whose stored
///   time is within the last 5 s is dropped. A genuinely
///   repeated message after the window is a new entry, as
///   it should be.
fn record_notification(list: &mut Vec<PageNotification>, note: PageNotification) -> NotifRecord {
    if !note.tag.is_empty() {
        if let Some(pos) = list
            .iter()
            .rposition(|n| n.service_id == note.service_id && n.tag == note.tag)
        {
            list.remove(pos);
            list.push(note);
            return NotifRecord::Replaced;
        }
    }
    let duplicate = list.iter().any(|n| {
        n.service_id == note.service_id
            && n.title == note.title
            && n.body == note.body
            && note.at_ms >= n.at_ms
            && note.at_ms - n.at_ms <= 5_000
    });
    if duplicate {
        return NotifRecord::Dropped;
    }
    list.push(note);
    NotifRecord::Added
}

/// Handle one raw bridge message from one service's page. The
/// page is untrusted: the payload is size-capped before
/// parsing, the version and type must match the known
/// report shapes ("notif", the v0.10.1 liveness "hello",
/// and the v0.12.2 drawer outside-click "pagepointer"), and
/// every field is type-checked and clamped. Anything else
/// is dropped silently.
fn handle_bridge_message(app: &tauri::AppHandle, id: &str, text: &str) {
    if text.len() > 8192 {
        return;
    }
    let Ok(v) = serde_json::from_str::<serde_json::Value>(text) else {
        return;
    };
    if v.get("v").and_then(|x| x.as_u64()) != Some(1) {
        return;
    }
    let state = app.state::<AppState>();
    match v.get("t").and_then(|x| x.as_str()) {
        Some("notif") => {
            // Recorded for the notification panel (v0.11.0),
            // capped so a notification-happy page cannot grow
            // this without bound. The panel learns about a
            // new entry at once (badge + an open list); the
            // store file follows on a debounce. v0.14.1: the
            // insert goes through record_notification's
            // dedupe — a dropped duplicate changes nothing,
            // so it neither emits nor persists; a tag
            // replacement persists silently (it is an update,
            // not a new notification, and the panel re-reads
            // the list when it opens).
            let note = PageNotification {
                service_id: id.to_string(),
                title: bridge_str(&v, "title", 300),
                body: bridge_str(&v, "body", 1000),
                at_ms: unix_ms(),
                tag: bridge_str(&v, "tag", 200),
            };
            let outcome = {
                let mut list = state.page_notifications.lock().unwrap();
                let outcome = record_notification(&mut list, note.clone());
                if list.len() > 200 {
                    let excess = list.len() - 200;
                    list.drain(..excess);
                }
                outcome
            };
            match outcome {
                NotifRecord::Added => {
                    let _ = app.emit_to(UI_LABEL, "notif-added", note);
                    schedule_persist_notifications(app);
                }
                NotifRecord::Replaced => schedule_persist_notifications(app),
                NotifRecord::Dropped => {}
            }
        }
        Some("hello") => {
            // Liveness hello (v0.10.1): the bridge script is
            // alive in this page — it posts one at script
            // start and one on DOMContentLoaded. The raw
            // contact was already counted in the handler
            // closure; there is nothing else to do with it
            // until the v0.11.0 panel surfaces liveness.
        }
        Some("focus") => {
            if *state.split_mode.lock().unwrap() {
                let _ = app.emit_to(UI_LABEL, "pane-focused", id.to_string());
            }
        }
        Some("pagepointer") => {
            if *state.split_mode.lock().unwrap() {
                let _ = app.emit_to(UI_LABEL, "pane-focused", id.to_string());
            }
            // Outside-click signal for the right-side
            // drawers (v0.12.2 for notifications; generalized
            // to any drawer in v0.14.0): the page reports its
            // pointerdowns (throttled page-side to one per
            // 500 ms), but a press only means "close the
            // drawer" while a drawer is actually open. The
            // gate lives here because the page is never told
            // the drawers' state. Drawer open: the UI hears
            // about it and closes the drawer through
            // closePanels — the same path as the X button
            // and Escape — so the pushed service rect is
            // restored by set_drawer_open(false) exactly as
            // usual. No drawer: dropped right here, no emit,
            // no side effects.
            if *state.drawer_open.lock().unwrap() {
                let _ = app.emit_to(UI_LABEL, "page-pointer", ());
            }
        }
        _ => {}
    }
}

/// Path of the durable notification store (v0.11.0): its own
/// file next to config.json, so the panel's history survives
/// restarts (and a config reset does not take it along).
fn notifications_path(app: &tauri::AppHandle) -> Option<std::path::PathBuf> {
    app.path()
        .app_data_dir()
        .ok()
        .map(|d| d.join("notifications.json"))
}

/// Load the persisted notification store at startup. A missing
/// or damaged file is not an error: the panel simply starts
/// empty. The in-memory cap is re-applied, keeping the newest.
fn load_notifications(app: &tauri::AppHandle) -> Vec<PageNotification> {
    let Some(path) = notifications_path(app) else {
        return Vec::new();
    };
    let Ok(text) = std::fs::read_to_string(path) else {
        return Vec::new();
    };
    let Ok(raw) = serde_json::from_str::<Vec<PageNotification>>(&text) else {
        return Vec::new();
    };
    // v0.14.1: stores written by older versions can hold
    // the doubled entries the duplicate bug produced. Run
    // them through the same dedupe as live reports (the
    // file is chronological, as written) so the panel
    // cleans itself on the first start after the update.
    let mut list = Vec::with_capacity(raw.len());
    for note in raw {
        record_notification(&mut list, note);
    }
    if list.len() > 200 {
        let excess = list.len() - 200;
        list.drain(..excess);
    }
    list
}

/// Write the notification store atomically (temp file +
/// rename), the same pattern as save_config.
fn persist_notifications(app: &tauri::AppHandle) {
    let Some(path) = notifications_path(app) else {
        return;
    };
    let Some(dir) = path.parent() else {
        return;
    };
    let state = app.state::<AppState>();
    let text = {
        let list = state.page_notifications.lock().unwrap();
        serde_json::to_string(&*list).unwrap_or_else(|_| "[]".to_string())
    };
    let _ = std::fs::create_dir_all(dir);
    let tmp = dir.join("notifications.json.tmp");
    if std::fs::write(&tmp, text).is_ok() {
        let _ = std::fs::rename(&tmp, &path);
    }
}

/// Debounced persist (v0.11.0): notifications can arrive in
/// bursts (a chatty group chat), so each new entry only bumps
/// the generation and arms a single worker thread; the worker
/// snapshots whatever the store holds once the generation has
/// stayed quiet for a full debounce window (~400 ms). One
/// worker per burst, never one thread per entry (one-worker
/// pattern adopted from PR #2; same shape as
/// schedule_gate_check).
fn schedule_persist_notifications(app: &tauri::AppHandle) {
    let state = app.state::<AppState>();
    state
        .notif_save_gen
        .fetch_add(1, std::sync::atomic::Ordering::SeqCst);
    if state
        .notif_save_worker
        .swap(true, std::sync::atomic::Ordering::SeqCst)
    {
        return;
    }
    let handle = app.clone();
    std::thread::spawn(move || {
        let state = handle.state::<AppState>();
        loop {
            std::thread::sleep(std::time::Duration::from_millis(400));
            let gen = state
                .notif_save_gen
                .load(std::sync::atomic::Ordering::SeqCst);
            std::thread::sleep(std::time::Duration::from_millis(400));
            if state
                .notif_save_gen
                .load(std::sync::atomic::Ordering::SeqCst)
                == gen
            {
                // Release the worker slot BEFORE writing, so
                // the flag can never wedge shut if the write
                // panics; a later entry simply arms a fresh
                // worker.
                state
                    .notif_save_worker
                    .store(false, std::sync::atomic::Ordering::SeqCst);
                persist_notifications(&handle);
                return;
            }
        }
    });
}

/// The notification panel's snapshot (v0.11.0): newest first,
/// the order the panel renders.
#[tauri::command]
fn notifications_list(state: State<'_, AppState>) -> Vec<PageNotification> {
    let list = state.page_notifications.lock().unwrap();
    list.iter().rev().cloned().collect()
}

/// Empty the notification store (v0.11.0) and its file. The
/// write goes out immediately, not on the debounce, so a
/// restart right after clearing cannot resurrect the list;
/// bumping the generation first retires any debounced writer
/// still in flight.
#[tauri::command]
fn notifications_clear(app: tauri::AppHandle, state: State<'_, AppState>) {
    state.page_notifications.lock().unwrap().clear();
    state
        .notif_save_gen
        .fetch_add(1, std::sync::atomic::Ordering::SeqCst);
    persist_notifications(&app);
}

/// Forget a service's per-webview bridge state (its webview
/// is gone): the registration mark and the contact record go
/// with it, so liveness never describes a dead webview as
/// connected, and a re-created webview starts from a clean
/// slate (its fresh attach marks the label again).
fn clear_bridge_state(state: &AppState, id: &str) {
    state.bridge_attached.lock().unwrap().remove(&label_for(id));
    state.bridge_contacts.lock().unwrap().remove(id);
}

/// Create a pinned service's webview at startup, parked off-screen
/// (not hidden — see park_webview), so its notifications work from
/// boot. Async for the same WebView2 reason as switch_service.
#[tauri::command]
async fn start_service_hidden(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
    id: String,
    url: String,
) -> Result<(), String> {
    // Lifecycle serialization (v0.16.3): see AppState.lifecycle.
    let _lifecycle = state.lifecycle.lock().unwrap();
    if !valid_id(&id) {
        return Err("invalid service id".into());
    }
    if !valid_url(&url) {
        return Err("invalid service url".into());
    }
    let label = label_for(&id);
    if app.get_webview(&label).is_some() {
        return Ok(());
    }
    let window = state
        .main_window
        .lock()
        .unwrap()
        .clone()
        .ok_or("main window missing")?;
    create_service_webview(&app, &state, &window, &id, &url)?;
    if let Some(wv) = app.get_webview(&label) {
        let z = state.zoom.lock().unwrap().get(&id).copied().unwrap_or(1.0);
        let _ = wv.set_zoom(z);
        park_webview(&wv);
    }
    // Same MRU discipline as switch_service (v0.16.3): newest
    // at the front. The old push() put a just-started service
    // at the LRU tail, making the newest service the first
    // eviction victim.
    {
        let mut mru = state.alive_mru.lock().unwrap();
        mru.retain(|l| l != &label);
        mru.insert(0, label.clone());
    }
    // Hidden starts count toward the "Hidup bareng" limit too
    // (v0.16.3): starting a whole group (or the pinned set at
    // boot) used to leave every member alive until the next
    // switch trimmed the set — a limit of 1 with a 6-service
    // group meant 6 live webviews and their RAM in between.
    // Pinned services, split panes and downloading services
    // stay exempt inside evict_down_to, as with a switch.
    evict_over_limit(&app, &state);
    // Keep the layout authoritative: if split view is on and this
    // service is one of the panes, it belongs in its pane, not in
    // the park.
    layout_services(&app, &state, &window);
    Ok(())
}

fn show_main_window(app: &tauri::AppHandle) {
    if let Some(window) = app.get_window("main") {
        let _ = window.unminimize();
        let _ = window.show();
        let _ = window.set_focus();
    }
}

/// Graceful shutdown: close every service webview (and the link
/// popup) first so WebView2 gets a chance to flush its on-disk
/// profiles, wait a moment, then exit. Without this the process
/// dies wherever it happens to be — worst case Windows kills it at
/// shutdown while the window is only hidden in the tray — and a
/// half-written profile is left behind. WhatsApp's session lives
/// across several stores, so the mixed old/new state a hard kill
/// leaves behind makes it reject the session on the next run and
/// demand a fresh QR scan.
fn begin_graceful_shutdown(app: &tauri::AppHandle) {
    let state = app.state::<AppState>();
    if state
        .shutting_down
        .swap(true, std::sync::atomic::Ordering::SeqCst)
    {
        return;
    }
    restore_all_docked(&state);
    for wv in app.webviews().values() {
        if wv.label().starts_with("service-") || wv.label() == POPUP_LABEL {
            let _ = wv.close();
        }
    }
    // Give WebView2 a window to flush the profiles it just closed
    // before the process goes away; ~1.2 s still fits inside the
    // grace Windows grants apps while the machine shuts down.
    let handle = app.clone();
    std::thread::spawn(move || {
        std::thread::sleep(std::time::Duration::from_millis(1200));
        handle.exit(0);
    });
}

/// System tray icon: left-click brings the window back, the menu
/// offers Buka/Keluar. Quitting only happens from that menu —
/// closing the window hides it instead (see on_window_event).
/// The tray menu, rebuilt whenever the Mode Senyap state
/// flips so the check mark always shows the effective state
/// the UI last pushed (see set_global_mute). The menu events
/// are handled by the tray icon's on_menu_event regardless of
/// which menu instance is attached, so replacing the menu
/// does not disturb the handler.
fn make_tray_menu(
    app: &tauri::AppHandle,
    muted: bool,
    lock_configured: bool,
    lang: &str,
) -> tauri::Result<tauri::menu::Menu<tauri::Wry>> {
    use tauri::menu::{CheckMenuItem, MenuBuilder, MenuItem};
    let en = lang == "en";
    let open_item = MenuItem::with_id(
        app,
        "tray-open",
        if en { "Open Ludiem" } else { "Buka Ludiem" },
        true,
        None::<&str>,
    )?;
    let mute_item = CheckMenuItem::with_id(
        app,
        "tray-mute",
        if en { "Quiet Mode" } else { "Mode Senyap" },
        true,
        muted,
        None::<&str>,
    )?;
    // App lock (v0.15.0): enabled only while a PIN exists —
    // a lock item that does nothing would be a dead control.
    // The click is forwarded to the UI as an event, exactly
    // like tray-mute: the UI owns the locking itself.
    let lock_item = MenuItem::with_id(
        app,
        "tray-lock",
        if en { "Lock Ludiem" } else { "Kunci Ludiem" },
        lock_configured,
        None::<&str>,
    )?;
    // "Bebaskan RAM" (v0.18.0): forwarded to the UI as an event,
    // exactly like tray-mute — the UI owns the action and its
    // toast (see the "free-ram" event).
    let free_ram_item = MenuItem::with_id(
        app,
        "tray-free-ram",
        if en { "Free RAM" } else { "Bebaskan RAM" },
        true,
        None::<&str>,
    )?;
    let quit_item = MenuItem::with_id(
        app,
        "tray-quit",
        if en { "Quit" } else { "Keluar" },
        true,
        None::<&str>,
    )?;
    MenuBuilder::new(app)
        .item(&open_item)
        .item(&mute_item)
        .item(&lock_item)
        .item(&free_ram_item)
        .separator()
        .item(&quit_item)
        .build()
}

fn build_tray(app: &tauri::AppHandle) -> tauri::Result<()> {
    use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
    let lang = app.state::<AppState>().lang.lock().unwrap().clone();
    let menu = make_tray_menu(app, false, false, &lang)?;
    let mut builder = TrayIconBuilder::with_id("main-tray")
        .tooltip("Ludiem")
        .menu(&menu)
        .show_menu_on_left_click(false)
        .on_menu_event(|app, event| match event.id.as_ref() {
            "tray-open" => show_main_window(app),
            // Mode Senyap from the tray is a plain until-off
            // toggle. The mute model (durations, schedule,
            // persistence) lives in the UI, so the click is
            // forwarded there as an event; the UI flips its
            // manual state and pushes the new effective bool
            // back through set_global_mute, which rebuilds
            // this menu with the authoritative check mark.
            "tray-mute" => {
                let _ = app.emit_to(UI_LABEL, "mute-toggle", ());
            }
            // App lock (v0.15.0): forwarded to the UI, which
            // owns the lock screen; see the "lock-app" event.
            "tray-lock" => {
                let _ = app.emit_to(UI_LABEL, "lock-app", ());
            }
            // "Bebaskan RAM" (v0.18.0): forwarded to the UI,
            // which runs free_ram and shows the toast.
            "tray-free-ram" => {
                let _ = app.emit_to(UI_LABEL, "free-ram", ());
            }
            "tray-quit" => begin_graceful_shutdown(app),
            _ => {}
        })
        .on_tray_icon_event(|tray, event| {
            if let TrayIconEvent::Click {
                button: MouseButton::Left,
                button_state: MouseButtonState::Up,
                ..
            } = event
            {
                show_main_window(tray.app_handle());
            }
        });
    if let Some(icon) = app.default_window_icon() {
        builder = builder.icon(icon.clone());
    }
    builder.build(app)?;
    Ok(())
}

/// Switch to a service. Over the "Hidup bareng" limit, the
/// least-recently-used non-pinned webview is destroyed (sessions
/// survive in its on-disk profile). Async on purpose: creating a
/// webview from a sync command can deadlock on Windows.
#[tauri::command]
async fn switch_service(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
    id: String,
    url: String,
) -> Result<(), String> {
    // Lifecycle serialization (v0.16.3): see AppState.lifecycle.
    let _lifecycle = state.lifecycle.lock().unwrap();
    if !valid_id(&id) {
        return Err("invalid service id".into());
    }
    if !valid_url(&url) {
        return Err("invalid service url".into());
    }
    let label = label_for(&id);
    let window = state
        .main_window
        .lock()
        .unwrap()
        .clone()
        .ok_or("main window missing")?;

    if app.get_webview(&label).is_none() {
        // Make room first: creating first and evicting after would
        // peak at limit+1 webviews (and their RAM) for a moment.
        if !state.pinned.lock().unwrap().contains(&id) {
            let max = *state.max_alive.lock().unwrap();
            if max > 0 {
                evict_down_to(&app, &state, max - 1);
            }
        }
        create_service_webview(&app, &state, &window, &id, &url)?;
    }

    // Apply this service's own zoom level to the (possibly just created)
    // webview.
    if let Some(wv) = app.get_webview(&label) {
        let z = state.zoom.lock().unwrap().get(&id).copied().unwrap_or(1.0);
        let _ = wv.set_zoom(z);
    }

    // Bridge attach insurance (v0.10.1): if this webview's
    // handler registration failed silently at creation time,
    // retry it now instead of leaving the bridge dead.
    ensure_bridge_attached(&app, &state, &id);

    // Native webviews stack with the newest on top, so only the
    // target may sit in the service area; the layout pass puts it
    // there (full area, or the main pane in split view), keeps a
    // split companion in its pane, and parks the rest off-screen
    // (not hidden — see park_webview) so their pages keep running
    // unthrottled.
    *state.active.lock().unwrap() = Some(label.clone());
    layout_services(&app, &state, &window);
    if let Some(wv) = app.get_webview(&label) {
        let _ = wv.set_focus();
    }

    {
        let mut mru = state.alive_mru.lock().unwrap();
        mru.retain(|l| l != &label);
        mru.insert(0, label.clone());
    }

    evict_over_limit(&app, &state);
    Ok(())
}

/// Hand OS keyboard focus back to the active service webview
/// (v0.16.7). The UI calls this when the quick switcher is
/// dismissed without a choice (Escape / outside click): while
/// the palette is up the UI webview holds the focus, and DOM
/// focus alone cannot hand it across native webview controls.
/// No active service (welcome screen) is a successful no-op.
#[tauri::command]
fn focus_active_service(app: tauri::AppHandle, state: State<'_, AppState>) {
    let label = state.active.lock().unwrap().clone();
    if let Some(label) = label {
        if let Some(wv) = app.get_webview(&label) {
            let _ = wv.set_focus();
        }
    }
}

/// Destroy least-recently-used non-pinned webviews while more of
/// them are alive than the user's "Hidup bareng" limit. Called after
/// every switch and immediately when the limit itself changes, so
/// lowering the limit takes effect at once instead of on the next
/// switch.
fn evict_over_limit(app: &tauri::AppHandle, state: &AppState) {
    let max_alive = *state.max_alive.lock().unwrap();
    if max_alive == 0 {
        return;
    }
    evict_down_to(app, state, max_alive);
}

/// Destroy LRU non-pinned webviews until at most `target` remain.
fn evict_down_to(app: &tauri::AppHandle, state: &AppState, target: usize) {
    loop {
        let victim: Option<String> = {
            let mru = state.alive_mru.lock().unwrap();
            let pinned = state.pinned.lock().unwrap();
            // While split view is on, its two panes are exempt
            // exactly like pinned services: they neither count
            // towards the limit nor can be chosen as victims.
            let protected = split_protected_labels(state);
            // Services with a download in flight (v0.14.0) are
            // exempt the same way: a DownloadOperation dies
            // with its webview, so evicting its source would
            // silently kill the download mid-flight. (Sources
            // that are not services — "link-popup",
            // "sodium-update" — map to labels that never match
            // a service webview, so they exempt nothing.)
            let downloading: HashSet<String> = state
                .dl_ops
                .lock()
                .unwrap()
                .values()
                .map(|e| label_for(&e.source))
                .collect();
            let non_pinned: Vec<&String> = mru
                .iter()
                .filter(|l| {
                    !pinned.contains(id_from_label(l))
                        && !protected.contains(*l)
                        && !downloading.contains(*l)
                })
                .collect();
            if non_pinned.len() <= target {
                None
            } else {
                // Last non-pinned in MRU order = least recently used.
                non_pinned.last().map(|s| (*s).clone())
            }
        };
        match victim {
            Some(v) => {
                if let Some(wv) = app.get_webview(&v) {
                    let _ = wv.close();
                }
                // A destroyed webview has no live count: clear its
                // badge instead of leaving a stale number behind.
                let _ = app.emit_to(
                    UI_LABEL,
                    "unread-changed",
                    (id_from_label(&v).to_string(), 0usize),
                );
                // Same for its per-webview bridge state: a dead
                // webview must not stay marked as attached.
                clear_bridge_state(state, id_from_label(&v));
                // And its download-observer state (v0.14.0).
                // Eviction can no longer pick a downloading
                // service, so this is belt-and-braces today —
                // but a stale op must never outlive its webview.
                clear_download_state(app, state, &v, id_from_label(&v));
                state.alive_mru.lock().unwrap().retain(|l| l != &v);
                // (T7) The victim can be the active service or
                // the split companion: MRU order does not always
                // put the active service first
                // (split_set_companion inserts the companion at
                // the front; split_swap swaps the panes without
                // touching MRU), and split_exit leaves both
                // panes alive above the limit. A destroyed
                // webview must not stay the active or companion
                // slot — clear it and tell the UI, mirroring
                // close_service / close_webview.
                let victim_id = id_from_label(&v).to_string();
                let was_active = {
                    let mut active = state.active.lock().unwrap();
                    let hit = active.as_deref() == Some(v.as_str());
                    if hit {
                        *active = None;
                    }
                    hit
                };
                let was_companion = {
                    let mut slots = state.split_slots.lock().unwrap();
                    let mut hit = false;
                    for slot in slots.iter_mut() {
                        if matches!(slot, SplitSlot::Service { label } if label == &v) {
                            *slot = SplitSlot::Empty;
                            hit = true;
                        }
                    }
                    hit
                };
                if was_active || was_companion {
                    let _ = app.emit_to(UI_LABEL, "service-evicted", victim_id);
                }
            }
            None => break,
        }
    }
}

/// Hide or show all alive service webviews while a UI panel is
/// open: native webviews layer above the UI, so they would cover
/// the panel. Hiding is not destroying; sessions stay alive. When
/// the panels close, the layout pass restores the arrangement —
/// the active service (and a split companion) in their panes,
/// the rest parked off-screen (see park_webview). While the link
/// popup is open, the services stay hidden behind it.
#[tauri::command]
fn set_services_visible(app: tauri::AppHandle, state: State<'_, AppState>, visible: bool) {
    *state.services_hidden.lock().unwrap() = !visible;
    let link_open = *state.link_open.lock().unwrap();
    if !visible || link_open {
        for wv in app.webviews().values() {
            if wv.label().starts_with("service-") {
                let _ = wv.hide();
            } else if wv.label() == POPUP_LABEL {
                if visible && link_open {
                    let _ = wv.show();
                } else {
                    let _ = wv.hide();
                }
            }
        }
        if let Some(window) = state.main_window.lock().unwrap().clone() {
            sync_docked_windows(&app, &state, &window, false);
        }
        return;
    }
    if let Some(window) = state.main_window.lock().unwrap().clone() {
        layout_services(&app, &state, &window);
        sync_docked_windows(&app, &state, &window, true);
    }
    if let Some(wv) = app.get_webview(POPUP_LABEL) {
        let _ = wv.hide();
    }
}

/// Open or close a right-side drawer (v0.11.1 as
/// set_inbox_open for the notification drawer; generalized
/// to set_drawer_open in v0.14.0 for the downloads drawer).
/// Unlike the modal panels, a drawer does NOT hide the
/// services: the flag is all the layout pass needs — in
/// single mode it shrinks the active service by the drawer
/// width (push), in split mode it parks the companion so
/// the drawer overlays the right pane. The UI calls this on
/// every drawer open / close path (the shared panel
/// machinery routes through it) and once with `false` at
/// startup, so the flag can never outlive a drawer.
#[tauri::command]
fn set_drawer_open(app: tauri::AppHandle, state: State<'_, AppState>, open: bool) {
    *state.drawer_open.lock().unwrap() = open;
    if let Some(window) = state.main_window.lock().unwrap().clone() {
        layout_services(&app, &state, &window);
    }
}

/// Open the link popup over the active service, or navigate it if it is
/// already open. The active service webview is hidden while the popup is
/// open: the UI's link bar sits in the strip above the popup and would
/// otherwise be covered by the (native) service webview.
/// Async for the same WebView2 reason as switch_service.
#[tauri::command]
async fn open_link_popup(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
    url: String,
) -> Result<(), String> {
    if !valid_url(&url) {
        return Err("invalid url".into());
    }
    let window = state
        .main_window
        .lock()
        .unwrap()
        .clone()
        .ok_or("main window missing")?;
    let parsed = tauri::Url::parse(&url).map_err(|e| e.to_string())?;
    *state.link_open.lock().unwrap() = true;
    // The popup is wanted again (v0.16.1): any deferred
    // close standing from a download still running in it
    // is cancelled — the webview stays in use.
    state
        .popup_close_deferred
        .store(false, std::sync::atomic::Ordering::SeqCst);
    let active = state.active.lock().unwrap().clone();
    if let Some(active_label) = &active {
        if let Some(wv) = app.get_webview(active_label) {
            let _ = wv.hide();
        }
    }
    // Hide all visible companion service webviews and tuck docked external windows
    // while the link popup owns the screen.
    let slots = state.split_slots.lock().unwrap().clone();
    for slot in &slots {
        if let SplitSlot::Service { label: comp_label } = slot {
            if let Some(wv) = app.get_webview(comp_label) {
                let _ = wv.hide();
            }
        }
    }
    sync_docked_windows(&app, &state, &window, false);
    if let Some(wv) = app.get_webview(POPUP_LABEL) {
        let _ = wv.navigate(parsed);
        let (pos, size) = popup_bounds(&window);
        let _ = wv.set_position(pos);
        let _ = wv.set_size(size);
        let _ = wv.show();
    } else {
        let data_dir = app
            .path()
            .app_data_dir()
            .map_err(|e| e.to_string())?
            .join("profiles")
            .join("link-popup");
        std::fs::create_dir_all(&data_dir).map_err(|e| e.to_string())?;
        let app_for_links = app.clone();
        let builder = WebviewBuilder::new(POPUP_LABEL, WebviewUrl::External(parsed))
            .data_directory(data_dir)
            .disable_drag_drop_handler()
            .on_new_window(move |u, _features| {
                let _ = app_for_links.emit_to(UI_LABEL, "link-clicked", u.to_string());
                NewWindowResponse::Deny
            })
            .on_download(make_download_handler(
                app.clone(),
                state.download_dir.clone(),
                "link-popup".to_string(),
            ));
        let (pos, size) = popup_bounds(&window);
        let wv = window
            .add_child(builder, pos, size)
            .map_err(|e| e.to_string())?;
        // Download observer (v0.14.0), same as the services.
        attach_download_observer(&app, &wv, "link-popup");
    }
    Ok(())
}

/// Close the link popup and bring the service layout back
/// (single mode or both split panes, via the layout pass).
///
/// A popup with a download in flight is NOT destroyed
/// (v0.16.1): the DownloadOperation dies with its webview —
/// the same fact that exempts a downloading service from
/// eviction — so destroying it here orphaned the download:
/// its handle was dropped by clear_download_state, no
/// terminal event could ever reach the UI, and the
/// drawer's row froze mid-download with Jeda / Batal
/// calling into nothing. Instead the popup is only hidden
/// and the close is deferred; settle_popup_close destroys
/// it once its last download leaves dl_ops.
#[tauri::command]
fn close_link_popup(app: tauri::AppHandle, state: State<'_, AppState>) {
    *state.link_open.lock().unwrap() = false;
    let popup_busy = state
        .dl_ops
        .lock()
        .unwrap()
        .values()
        .any(|e| e.source == "link-popup");
    if popup_busy {
        state
            .popup_close_deferred
            .store(true, std::sync::atomic::Ordering::SeqCst);
        if let Some(wv) = app.get_webview(POPUP_LABEL) {
            let _ = wv.hide();
        }
        if let Some(window) = state.main_window.lock().unwrap().clone() {
            layout_services(&app, &state, &window);
        }
        return;
    }
    if let Some(wv) = app.get_webview(POPUP_LABEL) {
        let _ = wv.close();
    }
    // The popup webview is destroyed: its download-observer
    // registration must not outlive it, or a re-opened popup
    // would never be observed again (v0.14.0).
    clear_download_state(&app, &state, POPUP_LABEL, "link-popup");
    if let Some(window) = state.main_window.lock().unwrap().clone() {
        layout_services(&app, &state, &window);
    }
}

/// Open a link in the user's default browser (the link bar's escape
/// hatch). http/https only, passed as a single argument (no shell).
#[tauri::command]
fn open_external(url: String) -> Result<(), String> {
    let parsed = tauri::Url::parse(&url).map_err(|e| e.to_string())?;
    if parsed.scheme() != "http" && parsed.scheme() != "https" {
        return Err("only http/https links can be opened externally".into());
    }
    // Porting Fase 0: the opener differs per OS — Explorer on
    // Windows, `open` on macOS, `xdg-open` on Linux/other Unix.
    // The URL still goes as a single argument (no shell).
    #[cfg(target_os = "windows")]
    let opener = "explorer";
    #[cfg(target_os = "macos")]
    let opener = "open";
    #[cfg(not(any(target_os = "windows", target_os = "macos")))]
    let opener = "xdg-open";
    std::process::Command::new(opener)
        .arg(parsed.as_str())
        .spawn()
        .map_err(|e| e.to_string())?;
    Ok(())
}

/// Launch a downloaded Sodium installer, then exit so the installer
/// can replace the running app. Only existing .exe files are
/// accepted; the path comes from the app's own download history,
/// never from free-form input.
#[tauri::command]
fn run_installer(app: tauri::AppHandle, path: String) -> Result<(), String> {
    let p = std::path::PathBuf::from(&path);
    let is_exe = p
        .extension()
        .and_then(|e| e.to_str())
        .map(|e| e.eq_ignore_ascii_case("exe"))
        .unwrap_or(false);
    if !is_exe || !p.is_file() {
        return Err("installer file not found".into());
    }
    if let Some(window) = app.get_window("main") {
        save_window_state(&app, &window);
    }
    std::process::Command::new(&p)
        .spawn()
        .map_err(|e| e.to_string())?;
    app.exit(0);
    Ok(())
}

/// Destroy one service's webview and forget it (used when the user
/// deletes the service from the sidebar).
#[tauri::command]
async fn close_service(app: tauri::AppHandle, state: State<'_, AppState>, id: String) -> Result<(), String> {
    // Lifecycle serialization (v0.16.3): see AppState.lifecycle.
    let _lifecycle = state.lifecycle.lock().unwrap();
    let label = label_for(&id);
    if let Some(wv) = app.get_webview(&label) {
        let _ = wv.close();
    }
    let _ = app.emit_to(UI_LABEL, "unread-changed", (id.clone(), 0usize));
    clear_bridge_state(&state, &id);
    // The webview is gone, so its downloads die with it
    // (v0.14.0): drop their observer entries rather than
    // leaving Batal / Jeda / Lanjut aimed at a dead object.
    // The UI is told about each dropped entry (v0.16.1).
    clear_download_state(&app, &state, &label, &id);
    state.alive_mru.lock().unwrap().retain(|l| l != &label);
    let mut active = state.active.lock().unwrap();
    if active.as_deref() == Some(label.as_str()) {
        *active = None;
    }
    drop(active);
    let mut slots = state.split_slots.lock().unwrap();
    for slot in slots.iter_mut() {
        if matches!(slot, SplitSlot::Service { label: l } if l == &label) {
            *slot = SplitSlot::Empty;
        }
    }
    drop(slots);
    // The per-service settings die with the service (v0.16.3):
    // a service re-added later under the same id starts from
    // the same defaults as a brand-new one — no inherited
    // notification/media policy, no inherited pin — instead of
    // silently keeping this incarnation's entries, and the
    // maps stop growing for the app's whole lifetime. (Zoom is
    // re-pushed by the UI on every switchTo, so dropping it
    // here cannot strand a re-added service at a wrong zoom.)
    state.zoom.lock().unwrap().remove(&id);
    state.notif_policy.lock().unwrap().remove(&id);
    state.media_policy.lock().unwrap().remove(&id);
    state.pinned.lock().unwrap().remove(&id);
    // Delete the profile folder too: it holds cookies and session
    // tokens that must not outlive the service. WebView2 can keep
    // the files locked briefly after the webview closes, so a
    // failed first attempt retries in the background.
    if valid_id(&id) {
        if let Ok(dir) = app.path().app_data_dir() {
            let profile = dir.join("profiles").join(&id);
            if profile.exists() && std::fs::remove_dir_all(&profile).is_err() {
                // Capture this id's profile generation before
                // spawning the retry (v0.16.3): if the service
                // is created again while the retries are still
                // running — same catalog slug, same id, same
                // folder — create_service_webview bumps the
                // generation, and the retry must abandon its
                // loop rather than delete the NEW incarnation's
                // live session folder. The webview-existence
                // check is a second layer on top of the epoch.
                let gen_at_close = state
                    .profile_gen
                    .lock()
                    .unwrap()
                    .get(&id)
                    .copied()
                    .unwrap_or(0);
                let app_retry = app.clone();
                let id_retry = id.clone();
                std::thread::spawn(move || {
                    for _ in 0..5 {
                        std::thread::sleep(std::time::Duration::from_secs(2));
                        let retry_state = app_retry.state::<AppState>();
                        let gen_now = retry_state
                            .profile_gen
                            .lock()
                            .unwrap()
                            .get(&id_retry)
                            .copied()
                            .unwrap_or(0);
                        if gen_now != gen_at_close
                            || app_retry.get_webview(&label).is_some()
                        {
                            break;
                        }
                        if !profile.exists() || std::fs::remove_dir_all(&profile).is_ok() {
                            break;
                        }
                    }
                });
            }
        }
    }
    Ok(())
}

/// Destroy one service's webview and forget it, but KEEP its
/// profile folder (session survives). Used by config import, where
/// a removed or re-URLed service must stop running without losing
/// the login it may need again if the config is re-imported.
/// Shared with free_ram below; the caller holds the lifecycle
/// lock (v0.16.3), so this helper takes none.
fn destroy_webview(app: &tauri::AppHandle, state: &AppState, id: &str) {
    let label = label_for(id);
    if let Some(wv) = app.get_webview(&label) {
        let _ = wv.close();
    }
    let _ = app.emit_to(UI_LABEL, "unread-changed", (id.to_string(), 0usize));
    clear_bridge_state(state, id);
    // Same download-observer cleanup as close_service
    // (v0.14.0): the webview is gone, its downloads with it.
    clear_download_state(app, state, &label, id);
    state.alive_mru.lock().unwrap().retain(|l| l != &label);
    let mut active = state.active.lock().unwrap();
    if active.as_deref() == Some(label.as_str()) {
        *active = None;
    }
    drop(active);
    let mut slots = state.split_slots.lock().unwrap();
    for slot in slots.iter_mut() {
        if matches!(slot, SplitSlot::Service { label: l } if l == &label) {
            *slot = SplitSlot::Empty;
        }
    }
}

#[tauri::command]
async fn close_webview(app: tauri::AppHandle, state: State<'_, AppState>, id: String) -> Result<(), String> {
    // Lifecycle serialization (v0.16.3): see AppState.lifecycle.
    let _lifecycle = state.lifecycle.lock().unwrap();
    destroy_webview(&app, &state, &id);
    Ok(())
}

/// "Bebaskan RAM" (v0.18.0): destroy every alive service webview
/// except the active one, pinned ones, the split companion, and
/// services with a download in flight. The exemptions reuse the
/// eviction machine's own sets (split_protected_labels +
/// dl_ops), so the two paths cannot drift apart; the active
/// service is the one extra exemption, because eviction may
/// take it (see T7 in evict_down_to) while freeing RAM must
/// never blank the screen. Sessions survive: destroy_webview
/// keeps the profile folder, so a closed service re-opens in
/// 1-3 s when picked again. Returns how many were closed, so
/// the UI toast can say the honest number.
#[tauri::command]
async fn free_ram(app: tauri::AppHandle, state: State<'_, AppState>) -> Result<usize, String> {
    // S28: async + lifecycle, like the five lifecycle commands —
    // a sync command runs on the main thread, and evicting from
    // there while a switch holds the lock would deadlock.
    let _lifecycle = state.lifecycle.lock().unwrap();
    let victims: Vec<String> = {
        let alive = state.alive_mru.lock().unwrap().clone();
        let pinned = state.pinned.lock().unwrap();
        // While split view is on, its two panes are exempt
        // exactly like pinned services (see evict_down_to).
        let protected = split_protected_labels(&state);
        // Services with a download in flight (v0.14.0) are
        // exempt the same way: a DownloadOperation dies
        // with its webview, so closing its source would
        // silently kill the download mid-flight.
        let downloading: HashSet<String> = state
            .dl_ops
            .lock()
            .unwrap()
            .values()
            .map(|e| label_for(&e.source))
            .collect();
        let active = state.active.lock().unwrap().clone();
        alive
            .into_iter()
            .filter(|l| {
                Some(l.as_str()) != active.as_deref()
                    && !pinned.contains(id_from_label(l))
                    && !protected.contains(l)
                    && !downloading.contains(l)
            })
            .collect()
    };
    let count = victims.len();
    for label in &victims {
        destroy_webview(&app, &state, id_from_label(label));
    }
    Ok(count)
}

#[tauri::command]
async fn set_pinned(app: tauri::AppHandle, state: State<'_, AppState>, id: String, pinned: bool) -> Result<(), String> {
    // S28: async + lifecycle, like the five lifecycle commands —
    // a sync command runs on the main thread, and evicting from
    // there while a switch holds the lock would deadlock.
    let _lifecycle = state.lifecycle.lock().unwrap();
    {
        let mut set = state.pinned.lock().unwrap();
        if pinned {
            set.insert(id);
        } else {
            set.remove(&id);
        }
    }
    // Unpinning can put the alive count over the limit; evict now
    // instead of waiting for the next switch.
    if !pinned {
        evict_over_limit(&app, &state);
    }
    Ok(())
}

/// Set how many non-pinned services may be alive at once. 0 = unlimited.
#[tauri::command]
async fn set_max_alive(app: tauri::AppHandle, state: State<'_, AppState>, max: usize) -> Result<(), String> {
    // S28: async + lifecycle, like the five lifecycle commands —
    // a sync command runs on the main thread, and evicting from
    // there while a switch holds the lock would deadlock.
    let _lifecycle = state.lifecycle.lock().unwrap();
    *state.max_alive.lock().unwrap() = max;
    evict_over_limit(&app, &state);
    Ok(())
}

/// Set the page zoom for one service (1.0 = 100%). Stored per service so
/// a newly created webview gets its own service's zoom, and applied at
/// once when that service's webview is already alive.
#[tauri::command]
fn set_service_zoom(app: tauri::AppHandle, state: State<'_, AppState>, id: String, scale: f64) {
    // S29: defence in depth — a wild scale from an import is
    // clamped here too, like split_set_ratio clamps its ratio.
    let scale = scale.clamp(0.5, 2.0);
    state.zoom.lock().unwrap().insert(id.clone(), scale);
    if let Some(wv) = app.get_webview(&label_for(&id)) {
        let _ = wv.set_zoom(scale);
    }
}

/// Set one service's notification permission policy: "allow"
/// (answer Allow), "default" (leave the request to WebView2) or
/// "deny". Unknown values fall back to "allow", the historical
/// behaviour. The service webview's permission handler reads this
/// map on every request, so the change also reaches webviews that
/// are already alive.
#[tauri::command]
fn set_service_notif(state: State<'_, AppState>, id: String, mode: String) {
    let mode = match mode.as_str() {
        "default" | "deny" => mode,
        _ => "allow".to_string(),
    };
    state.notif_policy.lock().unwrap().insert(id, mode);
}

/// Set one service's microphone/camera permission policy:
/// "allow" (answer Allow), "default" (leave the request to
/// WebView2) or "deny". Unknown values fall back to "allow",
/// mirroring set_service_notif. The service webview's permission
/// handler reads this map on every request, so the change also
/// reaches webviews that are already alive.
#[tauri::command]
fn set_service_media(state: State<'_, AppState>, id: String, mode: String) {
    let mode = match mode.as_str() {
        "default" | "deny" => mode,
        _ => "allow".to_string(),
    };
    state.media_policy.lock().unwrap().insert(id, mode);
}

/// Set the global Mode Senyap override (v0.13.0): while on,
/// the service webviews' permission handler answers Deny to
/// every notification request, ahead of the per-service
/// policies (which stay untouched underneath). The UI owns
/// the whole model — manual duration, the Jadwal Tenang
/// schedule, persistence — and pushes only the effective
/// bool: at startup, on every settings change, and on a
/// periodic re-evaluation tick so a schedule boundary or an
/// expiring duration lands on time. The permission handler
/// reads the flag on every request, so the change also
/// reaches webviews that are already alive (for their NEXT
/// request; a permission a page already holds is stored in
/// its WebView2 profile and cannot be revoked from here).
/// When the value actually flips, the tray menu is rebuilt
/// so its Mode Senyap check mark shows the new state.
#[tauri::command]
fn set_global_mute(app: tauri::AppHandle, state: State<'_, AppState>, muted: bool) {
    let flipped = {
        let mut flag = state.global_mute.lock().unwrap();
        let flipped = *flag != muted;
        *flag = muted;
        flipped
    };
    if flipped {
        refresh_tray_menu(&app, &state);
    }
}

#[tauri::command]
fn set_lang(app: tauri::AppHandle, state: State<'_, AppState>, lang: String) {
    let norm = if lang == "en" { "en" } else { "id" };
    let flipped = {
        let mut cur = state.lang.lock().unwrap();
        let flipped = *cur != norm;
        if flipped {
            *cur = norm.to_string();
        }
        flipped
    };
    if flipped {
        refresh_tray_menu(&app, &state);
    }
}

/// Rebuild the tray menu from the current mute, lock, and language
/// state. Called whenever any of them flips.
fn refresh_tray_menu(app: &tauri::AppHandle, state: &AppState) {
    if let Some(tray) = app.tray_by_id("main-tray") {
        let muted = *state.global_mute.lock().unwrap();
        let lock_on = *state.lock_configured.lock().unwrap();
        let lang = state.lang.lock().unwrap().clone();
        if let Ok(menu) = make_tray_menu(app, muted, lock_on, &lang) {
            let _ = tray.set_menu(Some(menu));
        }
    }
}

/// Enter multi-pane split view (2, 3, or 4 panes).
#[tauri::command]
fn split_enter(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
    layout: String,
    ratio: f64,
    ratio2: f64,
    vratio: f64,
) {
    *state.split_layout.lock().unwrap() = normalize_split_layout(&layout).to_string();
    *state.split_ratio.lock().unwrap() = ratio.clamp(0.1, 0.9);
    *state.split_ratio2.lock().unwrap() = ratio2.clamp(0.1, 0.9);
    *state.split_vratio.lock().unwrap() = vratio.clamp(0.1, 0.9);
    *state.split_mode.lock().unwrap() = true;
    *state.split_picking.lock().unwrap() = [false; 3];
    if let Some(window) = state.main_window.lock().unwrap().clone() {
        layout_services(&app, &state, &window);
        sync_docked_windows(&app, &state, &window, true);
    }
}

/// Switch active split layout ("2-col", "3-col", "3-grid", "4-grid") live.
/// Any external window docked in a slot beyond the new pane count is restored
/// cleanly back to its original desktop bounds.
#[tauri::command]
fn split_set_layout(app: tauri::AppHandle, state: State<'_, AppState>, layout: String) {
    let norm = normalize_split_layout(&layout);
    let count = split_pane_count(norm);
    *state.split_layout.lock().unwrap() = norm.to_string();
    *state.split_picking.lock().unwrap() = [false; 3];
    let to_restore: Vec<isize> = {
        let mut slots = state.split_slots.lock().unwrap();
        let mut out = Vec::new();
        for idx in 0..3 {
            if idx + 1 >= count {
                if let SplitSlot::External { hwnd, .. } = slots[idx] {
                    out.push(hwnd);
                    slots[idx] = SplitSlot::Empty;
                }
            }
        }
        out
    };
    for h in to_restore {
        restore_docked_hwnd(&state, h);
    }
    if let Some(window) = state.main_window.lock().unwrap().clone() {
        layout_services(&app, &state, &window);
        sync_docked_windows(&app, &state, &window, true);
    }
}

/// Leave split view: companion webviews are parked, docked external windows
/// are restored to their original desktop rects, and eviction enforces max_alive.
#[tauri::command]
async fn split_exit(app: tauri::AppHandle, state: State<'_, AppState>) -> Result<(), String> {
    let _lifecycle = state.lifecycle.lock().unwrap();
    *state.split_mode.lock().unwrap() = false;
    *state.split_picking.lock().unwrap() = [false; 3];
    restore_all_docked(&state);
    if let Some(window) = state.main_window.lock().unwrap().clone() {
        layout_services(&app, &state, &window);
    }
    evict_over_limit(&app, &state);
    Ok(())
}

/// Assign a web service (or clear with None) to companion slot 1..=3.
#[tauri::command]
async fn split_set_slot_service(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
    slot: usize,
    id: Option<String>,
    url: Option<String>,
) -> Result<(), String> {
    if !(1..=3).contains(&slot) {
        return Err("invalid split slot".into());
    }
    let idx = slot - 1;
    let _lifecycle = state.lifecycle.lock().unwrap();
    let window = state
        .main_window
        .lock()
        .unwrap()
        .clone()
        .ok_or("main window missing")?;

    // If this slot currently holds a docked external window, restore it first.
    let old_ext = {
        let slots = state.split_slots.lock().unwrap();
        match slots[idx] {
            SplitSlot::External { hwnd, .. } => Some(hwnd),
            _ => None,
        }
    };
    if let Some(h) = old_ext {
        restore_docked_hwnd(&state, h);
    }

    if let (Some(id), Some(url)) = (id, url) {
        if !valid_id(&id) {
            return Err("invalid service id".into());
        }
        if !valid_url(&url) {
            return Err("invalid service url".into());
        }
        let label = label_for(&id);
        if app.get_webview(&label).is_none() {
            create_service_webview(&app, &state, &window, &id, &url)?;
            if let Some(wv) = app.get_webview(&label) {
                let z = state.zoom.lock().unwrap().get(&id).copied().unwrap_or(1.0);
                let _ = wv.set_zoom(z);
            }
        }
        ensure_bridge_attached(&app, &state, &id);
        {
            let mut slots = state.split_slots.lock().unwrap();
            // Prevent the same service webview from occupying two companion slots.
            for (i, s) in slots.iter_mut().enumerate() {
                if i != idx && matches!(s, SplitSlot::Service { label: l } if l == &label) {
                    *s = SplitSlot::Empty;
                }
            }
            slots[idx] = SplitSlot::Service {
                label: label.clone(),
            };
        }
        let mut mru = state.alive_mru.lock().unwrap();
        mru.retain(|l| l != &label);
        mru.insert(0, label);
    } else {
        state.split_slots.lock().unwrap()[idx] = SplitSlot::Empty;
    }
    state.split_picking.lock().unwrap()[idx] = false;
    layout_services(&app, &state, &window);
    Ok(())
}

/// Enumerate visible desktop windows eligible for docking into a split pane.
#[tauri::command]
fn list_external_windows() -> Vec<win_dock::ExternalWindowInfo> {
    win_dock::list_windows()
}

/// Whether Ludiem itself is currently running elevated (as Administrator).
#[tauri::command]
fn is_app_elevated() -> bool {
    win_dock::is_self_elevated()
}

/// Relaunch Ludiem as Administrator via the standard Windows UAC prompt so
/// elevated desktop apps (such as CCTV viewers) can be docked into split panes.
#[tauri::command]
fn relaunch_as_admin(app: tauri::AppHandle, state: State<'_, AppState>) -> Result<(), String> {
    let en = state.lang.lock().unwrap().as_str() == "en";
    if let Some(window) = state.main_window.lock().unwrap().clone() {
        save_window_state(&app, &window);
    }
    restore_all_docked(&state);
    win_dock::relaunch_as_admin().map_err(|_| {
        if en {
            "Administrator elevation was cancelled."
        } else {
            "Permintaan akses Administrator dibatalkan."
        }
        .to_string()
    })?;
    begin_graceful_shutdown(&app);
    Ok(())
}

/// Dock an open external Windows application window into companion slot 1..=3.
#[tauri::command]
fn split_dock_window(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
    slot: usize,
    hwnd: isize,
    title: String,
    process: String,
) -> Result<(), String> {
    if !(1..=3).contains(&slot) {
        return Err("invalid split slot".into());
    }
    let en = state.lang.lock().unwrap().as_str() == "en";
    if !win_dock::is_valid(hwnd) {
        return Err(if en {
            "Selected window is no longer open."
        } else {
            "Jendela yang dipilih sudah tertutup."
        }
        .to_string());
    }
    let window = state
        .main_window
        .lock()
        .unwrap()
        .clone()
        .ok_or("main window missing")?;
    let host_hwnd = main_hwnd_raw(&window).ok_or_else(|| {
        if en {
            "Window docking is only supported on Windows."
        } else {
            "Dock jendela aplikasi hanya didukung di Windows."
        }
        .to_string()
    })?;
    let idx = slot - 1;

    // Save original window rect & topmost flag before first dock so Detach restores cleanly.
    {
        let mut origins = state.docked_origins.lock().unwrap();
        if !origins.contains_key(&hwnd) {
            if let Some(r) = win_dock::get_rect(hwnd) {
                let was_tm = win_dock::is_topmost(hwnd);
                origins.insert(hwnd, (r, was_tm));
            }
        }
    }

    // Compute this slot's screen rect and test-position immediately to detect UIPI/Admin errors.
    let (cpos, csize) = service_bounds(&window);
    let scale = window.scale_factor().unwrap_or(1.0).max(1.0);
    let layout = state.split_layout.lock().unwrap().clone();
    let r1 = *state.split_ratio.lock().unwrap();
    let r2 = *state.split_ratio2.lock().unwrap();
    let rv = *state.split_vratio.lock().unwrap();
    let rects = compute_pane_rects(&layout, cpos, csize, r1, r2, rv);
    if slot >= rects.len() {
        return Err("slot out of range for current layout".into());
    }
    let rect = rects[slot];
    let body_y = rect.y + COMPANION_STRIP_H;
    let body_h = (rect.h - COMPANION_STRIP_H).max(80.0);
    let srect = win_dock::client_rect_to_screen(
        host_hwnd,
        (rect.x * scale).round() as i32,
        (body_y * scale).round() as i32,
        (rect.w * scale).round() as i32,
        (body_h * scale).round() as i32,
    )
    .ok_or("could not map pane coordinates")?;

    if let Err(dock_err) = win_dock::position_docked(hwnd, srect, true) {
        state.docked_origins.lock().unwrap().remove(&hwnd);
        let msg = match dock_err {
            win_dock::DockError::AccessDenied => {
                if en {
                    "ACCESS_DENIED|This app is running as Administrator. Click \"Run as Admin\" below to dock it."
                } else {
                    "ACCESS_DENIED|Aplikasi ini berjalan sebagai Administrator. Klik \"Jalankan sebagai Admin\" di bawah untuk menempelkannya."
                }
                .to_string()
            }
            win_dock::DockError::Closed => {
                if en {
                    "Selected window is no longer open."
                } else {
                    "Jendela yang dipilih sudah tertutup."
                }
                .to_string()
            }
            win_dock::DockError::Win32(detail) => {
                if en {
                    format!("Windows refused resizing this window ({detail}).")
                } else {
                    format!("Windows menolak mengubah ukuran jendela ini ({detail}).")
                }
            }
        };
        return Err(msg);
    }

    // Restore any previous different external window that occupied this slot.
    let old_ext = {
        let mut slots = state.split_slots.lock().unwrap();
        let prev = match slots[idx] {
            SplitSlot::External { hwnd: old_h, .. } if old_h != hwnd => Some(old_h),
            _ => None,
        };
        for (i, s) in slots.iter_mut().enumerate() {
            if i != idx && matches!(s, SplitSlot::External { hwnd: h, .. } if *h == hwnd) {
                *s = SplitSlot::Empty;
            }
        }
        slots[idx] = SplitSlot::External {
            hwnd,
            title,
            process,
        };
        prev
    };
    if let Some(old_h) = old_ext {
        restore_docked_hwnd(&state, old_h);
    }
    state.split_picking.lock().unwrap()[idx] = false;
    layout_services(&app, &state, &window);
    sync_docked_windows(&app, &state, &window, true);
    // Delayed follow-up sync for Qt / MFC / Direct3D apps (like CCTV viewers)
    // whose un-maximize animation finishes asynchronously after SW_RESTORE.
    let app_delay = app.clone();
    let win_delay = window.clone();
    std::thread::spawn(move || {
        std::thread::sleep(std::time::Duration::from_millis(200));
        let st = app_delay.state::<AppState>();
        sync_docked_windows(&app_delay, &st, &win_delay, true);
    });
    Ok(())
}

/// Detach an external window from slot 1..=3 and restore its original desktop rect.
#[tauri::command]
fn split_detach_window(app: tauri::AppHandle, state: State<'_, AppState>, slot: usize) {
    if !(1..=3).contains(&slot) {
        return;
    }
    let idx = slot - 1;
    let old_hwnd = {
        let mut slots = state.split_slots.lock().unwrap();
        match slots[idx] {
            SplitSlot::External { hwnd, .. } => {
                slots[idx] = SplitSlot::Empty;
                Some(hwnd)
            }
            _ => None,
        }
    };
    if let Some(h) = old_hwnd {
        restore_docked_hwnd(&state, h);
    }
    state.split_picking.lock().unwrap()[idx] = false;
    if let Some(window) = state.main_window.lock().unwrap().clone() {
        layout_services(&app, &state, &window);
    }
}

/// Bring the docked external window in slot 1..=3 to foreground.
#[tauri::command]
fn split_focus_window(state: State<'_, AppState>, slot: usize) {
    if !(1..=3).contains(&slot) {
        return;
    }
    let idx = slot - 1;
    let hwnd = {
        let slots = state.split_slots.lock().unwrap();
        match slots[idx] {
            SplitSlot::External { hwnd, .. } => Some(hwnd),
            _ => None,
        }
    };
    if let Some(h) = hwnd {
        win_dock::focus_window(h);
    }
}

/// Enter or leave replace-picking mode for companion slot 1..=3.
#[tauri::command]
fn split_set_picking(app: tauri::AppHandle, state: State<'_, AppState>, slot: usize, picking: bool) {
    if !(1..=3).contains(&slot) {
        return;
    }
    state.split_picking.lock().unwrap()[slot - 1] = picking;
    if let Some(window) = state.main_window.lock().unwrap().clone() {
        layout_services(&app, &state, &window);
        if !picking {
            sync_docked_windows(&app, &state, &window, true);
        }
    }
}

/// Swap the main active service (pane 0) with a service in companion slot 1..=3.
#[tauri::command]
fn split_swap_slot(app: tauri::AppHandle, state: State<'_, AppState>, slot: usize) {
    if !(1..=3).contains(&slot) {
        return;
    }
    let idx = slot - 1;
    let active = state.active.lock().unwrap().clone();
    let comp_label = {
        let slots = state.split_slots.lock().unwrap();
        match &slots[idx] {
            SplitSlot::Service { label } => Some(label.clone()),
            _ => None,
        }
    };
    if let (Some(a), Some(c)) = (active, comp_label) {
        *state.active.lock().unwrap() = Some(c);
        state.split_slots.lock().unwrap()[idx] = SplitSlot::Service { label: a };
    }
    state.split_picking.lock().unwrap()[idx] = false;
    if let Some(window) = state.main_window.lock().unwrap().clone() {
        layout_services(&app, &state, &window);
    }
}

/// Set split ratios (keyboard control or double-click reset).
#[tauri::command]
fn split_set_ratios(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
    ratio: f64,
    ratio2: f64,
    vratio: f64,
) {
    *state.split_ratio.lock().unwrap() = ratio.clamp(0.1, 0.9);
    *state.split_ratio2.lock().unwrap() = ratio2.clamp(0.1, 0.9);
    *state.split_vratio.lock().unwrap() = vratio.clamp(0.1, 0.9);
    if let Some(window) = state.main_window.lock().unwrap().clone() {
        layout_services(&app, &state, &window);
    }
}

#[tauri::command]
fn split_gate(state: State<'_, AppState>) -> bool {
    match state.main_window.lock().unwrap().clone() {
        Some(w) => compute_split_gate(&w),
        None => false,
    }
}

#[cfg(target_os = "windows")]
fn left_button_down() -> bool {
    extern "system" {
        fn GetAsyncKeyState(v_key: i32) -> i16;
    }
    const VK_LBUTTON: i32 = 0x01;
    (unsafe { GetAsyncKeyState(VK_LBUTTON) } as u16 & 0x8000) != 0
}

#[cfg(not(target_os = "windows"))]
fn left_button_down() -> bool {
    true
}

/// Begin a split-divider drag session for axis "v1", "v2", or "h".
#[tauri::command]
fn split_drag_start(app: tauri::AppHandle, state: State<'_, AppState>, axis: String) {
    if state
        .split_dragging
        .swap(true, std::sync::atomic::Ordering::SeqCst)
    {
        return;
    }
    std::thread::spawn(move || {
        let deadline = std::time::Instant::now() + std::time::Duration::from_secs(120);
        loop {
            std::thread::sleep(std::time::Duration::from_millis(16));
            let state = app.state::<AppState>();
            let stop = !state.split_dragging.load(std::sync::atomic::Ordering::SeqCst)
                || !left_button_down()
                || !*state.split_mode.lock().unwrap()
                || std::time::Instant::now() > deadline;
            if stop {
                state
                    .split_dragging
                    .store(false, std::sync::atomic::Ordering::SeqCst);
                let payload = SplitRatiosPayload {
                    ratio: *state.split_ratio.lock().unwrap(),
                    ratio2: *state.split_ratio2.lock().unwrap(),
                    vratio: *state.split_vratio.lock().unwrap(),
                };
                let _ = app.emit_to(UI_LABEL, "split-drag-end", payload);
                return;
            }
            let window = match state.main_window.lock().unwrap().clone() {
                Some(w) => w,
                None => continue,
            };
            let Ok(pos) = window.cursor_position() else {
                continue;
            };
            let scale = window.scale_factor().unwrap_or(1.0);
            if scale <= 0.0 {
                continue;
            }
            let size = logical_inner_size(&window);
            let content_w = size.width - SIDEBAR_W;
            let content_h = size.height - TOPBAR_H;
            if content_w <= DIVIDER_W * 2.0 + 4.0 || content_h <= DIVIDER_W + 4.0 {
                continue;
            }
            let layout = state.split_layout.lock().unwrap().clone();
            let mut changed = false;
            if axis == "h" {
                let y = pos.y / scale - TOPBAR_H;
                let nv = clamp_split_vratio(y / (content_h - DIVIDER_W), content_h);
                let mut cur = state.split_vratio.lock().unwrap();
                if (*cur - nv).abs() > 0.0005 {
                    *cur = nv;
                    changed = true;
                }
            } else if axis == "v2" && layout == "3-col" {
                let avail = (content_w - 2.0 * DIVIDER_W).max(1.0);
                let min3 = MIN_PANE_W3.min(avail / 3.0);
                let r1 = *state.split_ratio.lock().unwrap();
                let w0 = (avail * r1).clamp(min3, (avail - 2.0 * min3).max(min3));
                let rem = (avail - w0).max(1.0);
                let min2 = MIN_PANE_W3.min(rem / 2.0);
                let x_in_rem = (pos.x / scale - SIDEBAR_W) - w0 - DIVIDER_W;
                let w1 = x_in_rem.clamp(min2, (rem - min2).max(min2));
                let nr2 = (w1 / rem).clamp(0.1, 0.9);
                let mut cur = state.split_ratio2.lock().unwrap();
                if (*cur - nr2).abs() > 0.0005 {
                    *cur = nr2;
                    changed = true;
                }
            } else {
                let x = pos.x / scale - SIDEBAR_W;
                let nr1 = if layout == "3-col" {
                    let avail = (content_w - 2.0 * DIVIDER_W).max(1.0);
                    let min3 = MIN_PANE_W3.min(avail / 3.0);
                    let w0 = x.clamp(min3, (avail - 2.0 * min3).max(min3));
                    (w0 / avail).clamp(0.1, 0.85)
                } else {
                    clamp_split_ratio(x / (content_w - DIVIDER_W), content_w)
                };
                let mut cur = state.split_ratio.lock().unwrap();
                if (*cur - nr1).abs() > 0.0005 {
                    *cur = nr1;
                    changed = true;
                }
            }
            if changed {
                layout_services(&app, &state, &window);
                let payload = SplitRatiosPayload {
                    ratio: *state.split_ratio.lock().unwrap(),
                    ratio2: *state.split_ratio2.lock().unwrap(),
                    vratio: *state.split_vratio.lock().unwrap(),
                };
                let _ = app.emit_to(UI_LABEL, "split-ratios", payload);
            }
        }
    });
}

#[tauri::command]
fn alive_services(state: State<'_, AppState>) -> Vec<String> {
    state.alive_mru.lock().unwrap().clone()
}

/// Reload the active service's page (a hung WhatsApp Web tab
/// otherwise needs a service round-trip to recover).
#[tauri::command]
fn reload_service(app: tauri::AppHandle, state: State<'_, AppState>) {
    let active = state.active.lock().unwrap().clone();
    if let Some(label) = active {
        if let Some(wv) = app.get_webview(&label) {
            let _ = wv.reload();
        }
    }
}

/// Show a downloaded file selected in the file manager
/// (Explorer on Windows, Finder on macOS). On Linux there is
/// no portable "select this file" verb, so the containing
/// folder is opened with `xdg-open` instead (Fase 0).
#[tauri::command]
fn reveal_file(path: String) -> Result<(), String> {
    #[cfg(target_os = "windows")]
    {
        // S31: path as a separate argument — never interpolated
        // into one string, so a quote inside the path cannot
        // split the /select argument (opener-crate pattern).
        std::process::Command::new("explorer")
            .arg("/select,")
            .arg(&path)
            .spawn()
            .map_err(|e| e.to_string())?;
        return Ok(());
    }
    #[cfg(target_os = "macos")]
    {
        std::process::Command::new("open")
            .arg("-R")
            .arg(&path)
            .spawn()
            .map_err(|e| e.to_string())?;
        return Ok(());
    }
    #[cfg(not(any(target_os = "windows", target_os = "macos")))]
    {
        let target = std::path::Path::new(&path)
            .parent()
            .map(|p| p.to_path_buf())
            .unwrap_or_else(|| std::path::PathBuf::from(&path));
        std::process::Command::new("xdg-open")
            .arg(target)
            .spawn()
            .map_err(|e| e.to_string())?;
        Ok(())
    }
}

/// Open a downloaded file with its default application
/// (v0.14.0), the Buka file button in the downloads drawer.
/// ShellExecuteW with the "open" verb is the canonical
/// Windows route — unlike `cmd /C start` it does not mangle
/// paths with spaces or quotes. Guarded like run_installer:
/// the file must exist, and the path only ever comes from
/// the drawer's own rows (live downloads and Sodium's own
/// history), never from free-form input.
#[tauri::command]
fn open_file(path: String) -> Result<(), String> {
    let p = std::path::PathBuf::from(&path);
    if !p.is_file() {
        return Err("file not found".into());
    }
    #[cfg(target_os = "windows")]
    {
        use windows::core::{w, PCWSTR};
        use windows::Win32::UI::Shell::ShellExecuteW;
        use windows::Win32::UI::WindowsAndMessaging::SW_SHOWNORMAL;
        let wide: Vec<u16> = path.encode_utf16().chain(std::iter::once(0)).collect();
        let r = unsafe {
            ShellExecuteW(
                None,
                w!("open"),
                PCWSTR(wide.as_ptr()),
                PCWSTR::null(),
                PCWSTR::null(),
                SW_SHOWNORMAL,
            )
        };
        // ShellExecuteW reports success as a value above 32.
        if (r.0 as isize) <= 32 {
            return Err("could not open file".into());
        }
        Ok(())
    }
    #[cfg(target_os = "macos")]
    {
        // `open` hands the file to its default application,
        // the macOS counterpart of the ShellExecuteW "open"
        // verb above (Fase 0).
        std::process::Command::new("open")
            .arg(&path)
            .spawn()
            .map_err(|e| e.to_string())?;
        Ok(())
    }
    #[cfg(not(any(target_os = "windows", target_os = "macos")))]
    {
        std::process::Command::new("xdg-open")
            .arg(&path)
            .spawn()
            .map_err(|e| e.to_string())?;
        Ok(())
    }
}

/// Replace the active YouTube adblock script (the UI downloaded a
/// newer one from the repo). Applies to service webviews created
/// after this call; alive ones keep the script they started with.
#[tauri::command]
fn set_adblock_script(state: State<'_, AppState>, script: String) -> Result<(), String> {
    // S6 (v0.17.2): the script is code injected into YouTube
    // webviews — refuse anything above 128 KB, so a compromised
    // or corrupted download cannot smuggle a large payload in.
    // The JS side already checks the SHA-256 of the download
    // against the hash pinned in main.js; this is the second gate.
    if script.len() > 128 * 1024 {
        return Err("adblock script too large".into());
    }
    *state.adblock_script.lock().unwrap() = script;
    Ok(())
}

/// Switch the YouTube adblock on or off (applies at webview
/// creation, like the script itself).
#[tauri::command]
fn set_adblock_enabled(state: State<'_, AppState>, enabled: bool) {
    *state.adblock_enabled.lock().unwrap() = enabled;
}

/// Read the durable settings file (config.json), if it exists.
/// The UI keeps its working copy in localStorage, which dies with
/// the webview profile data; this file survives that.
#[tauri::command]
fn load_config(app: tauri::AppHandle) -> Option<String> {
    let path = app.path().app_data_dir().ok()?.join("config.json");
    std::fs::read_to_string(path).ok()
}

/// Write the settings file atomically (temp file + rename), so a
/// crash mid-write cannot corrupt the only copy.
///
/// The app-lock credential (v0.15.0) lives in this same file
/// under the top-level "sodium.lock" key but is managed ONLY by
/// the lock commands — the UI's snapshot never contains it, so
/// without preservation every UI save would wipe the PIN. The
/// existing key is carried over verbatim; when the lock has
/// been disabled the key is absent from disk and nothing is
/// resurrected.
#[tauri::command]
fn save_config(app: tauri::AppHandle, data: String) -> Result<(), String> {
    // S27: serialize with write_lock_store — both write
    // config.json through the same .tmp file.
    // (E0716 fix: bind the state first so the guard's borrow
    // outlives the temporary `app.state::<AppState>()`.)
    let state = app.state::<AppState>();
    let _config_guard = state.config_lock.lock().unwrap();
    let dir = app.path().app_data_dir().map_err(|e| e.to_string())?;
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let data = preserve_lock_key(&dir.join("config.json"), data);
    let tmp = dir.join("config.json.tmp");
    std::fs::write(&tmp, data).map_err(|e| e.to_string())?;
    std::fs::rename(&tmp, dir.join("config.json")).map_err(|e| e.to_string())?;
    Ok(())
}

/// Carry the top-level "sodium.lock" entry of the on-disk
/// config over into an incoming UI snapshot that lacks it.
/// Any parse failure along the way leaves the incoming data
/// untouched (the pre-v0.15.0 behaviour).
fn preserve_lock_key(path: &std::path::Path, data: String) -> String {
    let Ok(mut incoming) = serde_json::from_str::<serde_json::Value>(&data) else {
        return data;
    };
    let Some(obj) = incoming.as_object_mut() else {
        return data;
    };
    if obj.contains_key("sodium.lock") {
        return data;
    }
    let Ok(text) = std::fs::read_to_string(path) else {
        return data;
    };
    let Ok(existing) = serde_json::from_str::<serde_json::Value>(&text) else {
        return data;
    };
    if let Some(lock) = existing.get("sodium.lock") {
        obj.insert("sodium.lock".to_string(), lock.clone());
        if let Ok(out) = serde_json::to_string(&incoming) {
            return out;
        }
    }
    data
}

// ------------------------------------------------------------------
// App lock (v0.15.0) — Kunci Aplikasi PIN, Opsi B.
//
// The PIN is never stored and never hashed. Setting a PIN
// mints a random 32-byte token and DPAPI-encrypts it with the
// PIN as optional entropy; only the blob is kept, in this
// file's top-level "sodium.lock" key, managed ONLY by the
// commands below: the key never enters the UI's CFG_KEYS
// mirror (so it is never exported), imports ignore it, and
// save_config carries it over verbatim (see preserve_lock_key
// above). Unlocking = a trial decryption: DPAPI integrity
// makes a wrong PIN fail, a right one succeed. Windows Hello
// is the alternative opener: a second blob of the SAME token,
// DPAPI-encrypted with NO entropy, created only after the PIN
// has been presented once; opening via Hello means the OS
// verification succeeded AND that blob decrypts. Deleting the
// "sodium.lock" key from config.json by hand is the documented
// last-resort reset — login sessions live in the per-service
// profile folders and are untouched by it.
//
// Honest scope (also stated in the Settings UI): this is a
// screen gate, not encryption. Service profiles on disk stay
// readable, and DPAPI blobs are bound to this Windows user on
// this machine — useless copied elsewhere, openable by any
// process running as the same user.

/// The stored credential: two DPAPI blobs of one random token.
#[derive(serde::Serialize, serde::Deserialize)]
struct LockStore {
    v: u32,
    /// Base64 DPAPI blob of the token, PIN as entropy.
    pin: String,
    /// Base64 DPAPI blob of the same token, no entropy — the
    /// Windows Hello path, gated by the OS verification.
    #[serde(default)]
    hello: Option<String>,
    #[serde(default)]
    hello_on: bool,
}

fn config_file_path(app: &tauri::AppHandle) -> Option<std::path::PathBuf> {
    app.path().app_data_dir().ok().map(|d| d.join("config.json"))
}

fn read_config_value(app: &tauri::AppHandle) -> serde_json::Value {
    let Some(path) = config_file_path(app) else {
        return serde_json::Value::Null;
    };
    let Ok(text) = std::fs::read_to_string(path) else {
        return serde_json::Value::Null;
    };
    serde_json::from_str(&text).unwrap_or(serde_json::Value::Null)
}

fn write_config_value(app: &tauri::AppHandle, value: &serde_json::Value) -> Result<(), String> {
    let dir = app.path().app_data_dir().map_err(|e| e.to_string())?;
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let tmp = dir.join("config.json.tmp");
    let text = serde_json::to_string(value).map_err(|e| e.to_string())?;
    std::fs::write(&tmp, text).map_err(|e| e.to_string())?;
    std::fs::rename(&tmp, dir.join("config.json")).map_err(|e| e.to_string())?;
    Ok(())
}

fn read_lock_store(app: &tauri::AppHandle) -> Option<LockStore> {
    let cfg = read_config_value(app);
    serde_json::from_value(cfg.get("sodium.lock")?.clone()).ok()
}

fn read_saved_lang(app: &tauri::AppHandle) -> String {
    let cfg = read_config_value(app);
    match cfg
        .get("data")
        .and_then(|d| d.get("sodium.lang"))
        .and_then(|v| v.as_str())
    {
        Some("en") => "en".to_string(),
        _ => "id".to_string(),
    }
}

fn write_lock_store(app: &tauri::AppHandle, store: Option<&LockStore>) -> Result<(), String> {
    // S27: serialize with save_config — both write config.json
    // through the same .tmp file. Callers must not hold
    // config_lock already (write_config_value does not take it).
    // (E0716 fix: bind the state first so the guard's borrow
    // outlives the temporary `app.state::<AppState>()`.)
    let state = app.state::<AppState>();
    let _config_guard = state.config_lock.lock().unwrap();
    let mut cfg = read_config_value(app);
    if !cfg.is_object() {
        cfg = serde_json::json!({});
    }
    let obj = cfg.as_object_mut().expect("config object");
    match store {
        Some(s) => {
            obj.insert(
                "sodium.lock".to_string(),
                serde_json::to_value(s).map_err(|e| e.to_string())?,
            );
        }
        None => {
            obj.remove("sodium.lock");
        }
    }
    write_config_value(app, &cfg)
}

/// Minimal standard-base64 codec for the DPAPI blobs — small
/// enough to write by hand rather than take a dependency for.
fn b64_encode(data: &[u8]) -> String {
    const T: &[u8] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let mut out = String::with_capacity((data.len() + 2) / 3 * 4);
    for chunk in data.chunks(3) {
        let b = [
            chunk[0] as u32,
            *chunk.get(1).unwrap_or(&0) as u32,
            *chunk.get(2).unwrap_or(&0) as u32,
        ];
        let n = (b[0] << 16) | (b[1] << 8) | b[2];
        out.push(T[(n >> 18) as usize & 63] as char);
        out.push(T[(n >> 12) as usize & 63] as char);
        out.push(if chunk.len() > 1 { T[(n >> 6) as usize & 63] as char } else { '=' });
        out.push(if chunk.len() > 2 { T[n as usize & 63] as char } else { '=' });
    }
    out
}

fn b64_decode(text: &str) -> Option<Vec<u8>> {
    fn val(c: u8) -> Option<u32> {
        match c {
            b'A'..=b'Z' => Some((c - b'A') as u32),
            b'a'..=b'z' => Some((c - b'a') as u32 + 26),
            b'0'..=b'9' => Some((c - b'0') as u32 + 52),
            b'+' => Some(62),
            b'/' => Some(63),
            _ => None,
        }
    }
    let bytes: Vec<u8> = text.bytes().filter(|c| !c.is_ascii_whitespace()).collect();
    if bytes.is_empty() || bytes.len() % 4 != 0 {
        return None;
    }
    let mut out = Vec::with_capacity(bytes.len() / 4 * 3);
    for chunk in bytes.chunks(4) {
        let pad = chunk.iter().filter(|&&c| c == b'=').count();
        if pad > 2 {
            return None;
        }
        let mut n: u32 = 0;
        for (i, &c) in chunk.iter().enumerate() {
            n |= if c == b'=' {
                0
            } else {
                val(c)? << (18 - 6 * i)
            };
        }
        out.push((n >> 16) as u8);
        if pad < 2 {
            out.push((n >> 8) as u8);
        }
        if pad < 1 {
            out.push(n as u8);
        }
    }
    Some(out)
}

/// DPAPI-protect `data`, optionally with `entropy` mixed in
/// (the PIN). CRYPTPROTECT_UI_FORBIDDEN guarantees no system
/// prompt can ever appear from this call.
#[cfg(windows)]
fn dpapi_protect(data: &[u8], entropy: Option<&[u8]>) -> Result<Vec<u8>, String> {
    use windows::Win32::Foundation::{LocalFree, HLOCAL};
    use windows::Win32::Security::Cryptography::{
        CryptProtectData, CRYPTPROTECT_UI_FORBIDDEN, CRYPT_INTEGER_BLOB,
    };
    unsafe {
        let in_blob = CRYPT_INTEGER_BLOB {
            cbData: data.len() as u32,
            pbData: data.as_ptr() as *mut u8,
        };
        let entropy_blob = entropy.map(|e| CRYPT_INTEGER_BLOB {
            cbData: e.len() as u32,
            pbData: e.as_ptr() as *mut u8,
        });
        let entropy_ref = entropy_blob
            .as_ref()
            .map(|b| b as *const CRYPT_INTEGER_BLOB);
        let mut out_blob = CRYPT_INTEGER_BLOB::default();
        CryptProtectData(
            &in_blob,
            windows::core::PCWSTR::null(),
            entropy_ref,
            None,
            None,
            CRYPTPROTECT_UI_FORBIDDEN,
            &mut out_blob,
        )
        .map_err(|e| e.to_string())?;
        let out = std::slice::from_raw_parts(out_blob.pbData, out_blob.cbData as usize).to_vec();
        let _ = LocalFree(Some(HLOCAL(out_blob.pbData as *mut core::ffi::c_void)));
        Ok(out)
    }
}

#[cfg(not(windows))]
fn dpapi_protect(_data: &[u8], _entropy: Option<&[u8]>) -> Result<Vec<u8>, String> {
    Err("DPAPI hanya tersedia di Windows.".to_string())
}

/// Trial decryption is the PIN check: DPAPI integrity makes a
/// wrong entropy fail instead of returning garbage.
#[cfg(windows)]
fn dpapi_unprotect(blob: &[u8], entropy: Option<&[u8]>) -> Result<Vec<u8>, String> {
    use windows::Win32::Foundation::{LocalFree, HLOCAL};
    use windows::Win32::Security::Cryptography::{
        CryptUnprotectData, CRYPTPROTECT_UI_FORBIDDEN, CRYPT_INTEGER_BLOB,
    };
    unsafe {
        let in_blob = CRYPT_INTEGER_BLOB {
            cbData: blob.len() as u32,
            pbData: blob.as_ptr() as *mut u8,
        };
        let entropy_blob = entropy.map(|e| CRYPT_INTEGER_BLOB {
            cbData: e.len() as u32,
            pbData: e.as_ptr() as *mut u8,
        });
        let entropy_ref = entropy_blob
            .as_ref()
            .map(|b| b as *const CRYPT_INTEGER_BLOB);
        let mut out_blob = CRYPT_INTEGER_BLOB::default();
        CryptUnprotectData(
            &in_blob,
            None,
            entropy_ref,
            None,
            None,
            CRYPTPROTECT_UI_FORBIDDEN,
            &mut out_blob,
        )
        .map_err(|e| e.to_string())?;
        let out = std::slice::from_raw_parts(out_blob.pbData, out_blob.cbData as usize).to_vec();
        let _ = LocalFree(Some(HLOCAL(out_blob.pbData as *mut core::ffi::c_void)));
        Ok(out)
    }
}

#[cfg(not(windows))]
fn dpapi_unprotect(_blob: &[u8], _entropy: Option<&[u8]>) -> Result<Vec<u8>, String> {
    Err("DPAPI hanya tersedia di Windows.".to_string())
}

/// The lock token: 32 bytes from the Windows cryptographic
/// RNG (BCryptGenRandom with the system-preferred RNG).
#[cfg(windows)]
fn random_token() -> Result<Vec<u8>, String> {
    use windows::Win32::Security::Cryptography::{
        BCryptGenRandom, BCRYPT_USE_SYSTEM_PREFERRED_RNG,
    };
    let mut buf = vec![0u8; 32];
    let status = unsafe { BCryptGenRandom(None, &mut buf, BCRYPT_USE_SYSTEM_PREFERRED_RNG) };
    if status.0 < 0 {
        return Err(format!("BCryptGenRandom gagal (0x{:08x})", status.0 as u32));
    }
    Ok(buf)
}

#[cfg(not(windows))]
fn random_token() -> Result<Vec<u8>, String> {
    Err("RNG sistem hanya tersedia di Windows.".to_string())
}

fn valid_pin(pin: &str) -> bool {
    (4..=6).contains(&pin.len()) && pin.bytes().all(|b| b.is_ascii_digit())
}

/// Recover the token with a PIN, or None when the PIN is wrong
/// (or the store is damaged). The length check keeps a fluke
/// decryption from ever counting as success.
fn unlock_token(store: &LockStore, pin: &str) -> Option<Vec<u8>> {
    let blob = b64_decode(&store.pin)?;
    let token = dpapi_unprotect(&blob, Some(pin.as_bytes())).ok()?;
    if token.len() == 32 {
        Some(token)
    } else {
        None
    }
}

#[derive(serde::Serialize)]
struct LockStatus {
    configured: bool,
    hello_on: bool,
}

/// Whether a PIN credential exists, and whether the Windows
/// Hello opener is armed. The UI asks at boot (the startup
/// gate) and whenever Settings → Umum is painted.
#[tauri::command]
fn lock_status(app: tauri::AppHandle) -> LockStatus {
    match read_lock_store(&app) {
        Some(s) => LockStatus {
            configured: true,
            hello_on: s.hello_on && s.hello.is_some(),
        },
        None => LockStatus {
            configured: false,
            hello_on: false,
        },
    }
}

/// Create the credential: mint the token, encrypt it with the
/// PIN, store only the blob. Any previous Hello blob is
/// dropped — it wrapped a token that no longer exists.
#[tauri::command]
fn lock_setup(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
    pin: String,
) -> Result<(), String> {
    let en = state.lang.lock().unwrap().as_str() == "en";
    if !valid_pin(&pin) {
        return Err(if en {
            "PIN must be 4–6 digits."
        } else {
            "PIN harus 4–6 digit angka."
        }
        .to_string());
    }
    // R42: setup must not silently replace an existing PIN —
    // changing the PIN goes through lock_change (old PIN first).
    if read_lock_store(&app).is_some() {
        return Err(if en {
            "PIN is already set — use Change PIN."
        } else {
            "PIN sudah diatur — pakai Ganti PIN."
        }
        .to_string());
    }
    let token = random_token()?;
    let blob = dpapi_protect(&token, Some(pin.as_bytes()))?;
    let store = LockStore {
        v: 1,
        pin: b64_encode(&blob),
        hello: None,
        hello_on: false,
    };
    write_lock_store(&app, Some(&store))?;
    *state.lock_configured.lock().unwrap() = true;
    refresh_tray_menu(&app, &state);
    Ok(())
}

/// The lock screen's PIN check: true only when the trial
/// decryption recovers the token.
#[tauri::command]
fn lock_verify(app: tauri::AppHandle, pin: String) -> bool {
    let Some(store) = read_lock_store(&app) else {
        return false;
    };
    unlock_token(&store, &pin).is_some()
}

/// Change the PIN (the old one is always required first):
/// decrypt the token with the old PIN, re-encrypt the SAME
/// token with the new one. A Hello blob, if any, stays valid —
/// it wraps the same token.
#[tauri::command]
fn lock_change(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
    old_pin: String,
    new_pin: String,
) -> Result<bool, String> {
    if !valid_pin(&new_pin) {
        let en = state.lang.lock().unwrap().as_str() == "en";
        return Err(if en {
            "New PIN must be 4–6 digits."
        } else {
            "PIN baru harus 4–6 digit angka."
        }
        .to_string());
    }
    let Some(mut store) = read_lock_store(&app) else {
        return Ok(false);
    };
    let Some(token) = unlock_token(&store, &old_pin) else {
        return Ok(false);
    };
    store.pin = b64_encode(&dpapi_protect(&token, Some(new_pin.as_bytes()))?);
    write_lock_store(&app, Some(&store))?;
    Ok(true)
}

/// Turn the lock off (the current PIN is always required
/// first): the whole credential is removed from config.json.
#[tauri::command]
fn lock_disable(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
    pin: String,
) -> Result<bool, String> {
    let Some(store) = read_lock_store(&app) else {
        return Ok(false);
    };
    if unlock_token(&store, &pin).is_none() {
        return Ok(false);
    }
    write_lock_store(&app, None)?;
    *state.lock_configured.lock().unwrap() = false;
    *state.app_locked.lock().unwrap() = false;
    refresh_tray_menu(&app, &state);
    Ok(true)
}

/// Run a WinRT consent-verifier call on a dedicated thread
/// with its own COM apartment: Tauri's command threads are
/// not guaranteed one, and the verifier's prompt is hosted by
/// a system process, so blocking this thread on the result is
/// the documented desktop pattern (the caller thread waits on
/// an event inside `join`, it does not spin).
#[cfg(windows)]
fn run_on_com_thread<T: Send + 'static>(f: impl FnOnce() -> T + Send + 'static) -> Option<T> {
    std::thread::spawn(move || {
        use windows::Win32::System::Com::{CoInitializeEx, CoUninitialize, COINIT_MULTITHREADED};
        let inited = unsafe { CoInitializeEx(None, COINIT_MULTITHREADED) }.is_ok();
        let out = f();
        if inited {
            unsafe { CoUninitialize() };
        }
        out
    })
    .join()
    .ok()
}

#[cfg(not(windows))]
fn run_on_com_thread<T: Send + 'static>(f: impl FnOnce() -> T + Send + 'static) -> Option<T> {
    let _ = f;
    None
}

#[cfg(windows)]
fn hello_available_blocking() -> bool {
    use windows::Security::Credentials::UI::{
        UserConsentVerifier, UserConsentVerifierAvailability,
    };
    // No windows_future::Async import: in windows-future 0.3
    // `.join()` on IAsyncOperation is an inherent method, and
    // the Async trait itself is not nameable from outside the
    // crate (its module is private — CI E0603).
    (|| -> windows::core::Result<bool> {
        let avail = UserConsentVerifier::CheckAvailabilityAsync()?.join()?;
        Ok(avail == UserConsentVerifierAvailability::Available)
    })()
    .unwrap_or(false)
}

#[cfg(not(windows))]
fn hello_available_blocking() -> bool {
    false
}

/// The Hello prompt itself, bound to the main window through
/// the consent-verifier interop (the plain statics call has
/// no window to attach to from a desktop app). True only when
/// the system reports the user Verified.
#[cfg(windows)]
fn hello_verify_blocking(hwnd: windows::Win32::Foundation::HWND, lang: &str) -> bool {
    use windows::Security::Credentials::UI::{UserConsentVerificationResult, UserConsentVerifier};
    use windows::Win32::System::WinRT::IUserConsentVerifierInterop;
    use windows_future::IAsyncOperation;
    (|| -> windows::core::Result<bool> {
        let interop: IUserConsentVerifierInterop =
            windows::core::factory::<UserConsentVerifier, IUserConsentVerifierInterop>()?;
        let prompt = if lang == "en" {
            "Unlock Ludiem"
        } else {
            "Buka kunci Ludiem"
        };
        let message = windows::core::HSTRING::from(prompt);
        let op: IAsyncOperation<UserConsentVerificationResult> =
            unsafe { interop.RequestVerificationForWindowAsync(hwnd, &message) }?;
        Ok(op.join()? == UserConsentVerificationResult::Verified)
    })()
    .unwrap_or(false)
}

#[cfg(not(windows))]
fn hello_verify_blocking(_hwnd: (), _lang: &str) -> bool {
    false
}

/// Whether Windows Hello is set up on this device at all.
/// Settings shows the Hello row disabled with an explanation
/// when this is false, rather than hiding it.
#[tauri::command]
fn lock_hello_available() -> bool {
    run_on_com_thread(hello_available_blocking).unwrap_or(false)
}

/// Arm the Hello opener: the PIN is required once, to recover
/// the token, which is then re-encrypted with NO entropy into
/// the second blob. From then on the OS verification is the
/// only gate on that blob.
#[tauri::command]
fn lock_hello_setup(app: tauri::AppHandle, pin: String) -> Result<bool, String> {
    let Some(mut store) = read_lock_store(&app) else {
        return Ok(false);
    };
    let Some(token) = unlock_token(&store, &pin) else {
        return Ok(false);
    };
    store.hello = Some(b64_encode(&dpapi_protect(&token, None)?));
    store.hello_on = true;
    write_lock_store(&app, Some(&store))?;
    Ok(true)
}

/// Disarm Hello: the second blob is destroyed, not merely
/// flagged off, so nothing recoverable without the PIN stays
/// behind.
#[tauri::command]
fn lock_hello_disable(app: tauri::AppHandle) -> Result<(), String> {
    if let Some(mut store) = read_lock_store(&app) {
        store.hello = None;
        store.hello_on = false;
        write_lock_store(&app, Some(&store))?;
    }
    Ok(())
}

/// Open via Windows Hello: the system verification must
/// succeed AND the no-entropy blob must decrypt to the token —
/// either one alone is not enough.
#[tauri::command]
fn lock_hello_verify(app: tauri::AppHandle, state: State<'_, AppState>) -> bool {
    let Some(store) = read_lock_store(&app) else {
        return false;
    };
    if !store.hello_on {
        return false;
    }
    let Some(blob_b64) = store.hello.clone() else {
        return false;
    };
    #[cfg(windows)]
    {
        let Some(window) = state.main_window.lock().unwrap().clone() else {
            return false;
        };
        let Ok(hwnd) = window.hwnd() else {
            return false;
        };
        // HWND wraps a raw pointer, so it is not Send and
        // cannot cross into the COM thread as-is. Window
        // handles are valid process-wide, so send the handle
        // value as a usize and rebuild the HWND inside the
        // closure (the standard pattern for HWND + threads).
        let hwnd_raw = hwnd.0 as usize;
        let lang = state.lang.lock().unwrap().clone();
        let verified = run_on_com_thread(move || {
            hello_verify_blocking(
                windows::Win32::Foundation::HWND(hwnd_raw as *mut std::ffi::c_void),
                &lang,
            )
        })
        .unwrap_or(false);
        if !verified {
            return false;
        }
    }
    #[cfg(not(windows))]
    {
        return false;
    }
    let Some(blob) = b64_decode(&blob_b64) else {
        return false;
    };
    dpapi_unprotect(&blob, None)
        .map(|t| t.len() == 32)
        .unwrap_or(false)
}

/// The UI pushes the auto-lock delay (minutes, 0 = off) at
/// startup and on every change — the idle watcher thread
/// reads it from here.
#[tauri::command]
fn set_lock_idle(state: State<'_, AppState>, minutes: u32) {
    *state.lock_idle_minutes.lock().unwrap() = minutes;
}

/// The UI pushes its locked state so the idle watcher does
/// not re-fire the lock event at a locked UI.
#[tauri::command]
fn set_app_locked(state: State<'_, AppState>, locked: bool) {
    *state.app_locked.lock().unwrap() = locked;
}

/// Seconds since the last keyboard/mouse input anywhere in
/// the system (GetLastInputInfo), the Rambox-style idle
/// measure. Tick-count subtraction wraps correctly.
#[cfg(windows)]
fn system_idle_seconds() -> u64 {
    use windows::Win32::System::SystemInformation::GetTickCount;
    use windows::Win32::UI::Input::KeyboardAndMouse::{GetLastInputInfo, LASTINPUTINFO};
    unsafe {
        let mut lii = LASTINPUTINFO {
            cbSize: std::mem::size_of::<LASTINPUTINFO>() as u32,
            dwTime: 0,
        };
        if !GetLastInputInfo(&mut lii).as_bool() {
            return 0;
        }
        (GetTickCount().wrapping_sub(lii.dwTime) / 1000) as u64
    }
}

#[cfg(not(windows))]
fn system_idle_seconds() -> u64 {
    0
}

/// Auto-lock watcher: every ±30 s, when a PIN is configured,
/// the app is not already locked, and the system has been
/// idle past the configured delay, ask the UI to lock (the
/// "lock-app" event — the UI owns the actual locking, like
/// the tray's mute toggle).
fn spawn_idle_watcher(app: tauri::AppHandle) {
    std::thread::spawn(move || loop {
        std::thread::sleep(std::time::Duration::from_secs(30));
        let state = app.state::<AppState>();
        let minutes = *state.lock_idle_minutes.lock().unwrap();
        if minutes == 0 {
            continue;
        }
        if !*state.lock_configured.lock().unwrap() {
            continue;
        }
        if *state.app_locked.lock().unwrap() {
            continue;
        }
        if system_idle_seconds() >= (minutes as u64) * 60 {
            let _ = app.emit_to(UI_LABEL, "lock-app", ());
        }
    });
}

/// Export the settings snapshot to a JSON file the user picks.
/// Returns false when the dialog was cancelled.
#[tauri::command]
fn export_config(data: String) -> Result<bool, String> {
    let Some(path) = rfd::FileDialog::new()
        .set_file_name("ludiem-config.json")
        .add_filter("JSON", &["json"])
        .save_file()
    else {
        return Ok(false);
    };
    std::fs::write(&path, data).map_err(|e| e.to_string())?;
    Ok(true)
}

/// Import a settings snapshot from a JSON file the user picks.
/// Returns None when the dialog was cancelled. Files over
/// 16 MB are refused up front (v0.12.0): a real snapshot is
/// orders of magnitude smaller, and the UI validates the
/// contents before anything is applied.
#[tauri::command]
fn import_config(state: State<'_, AppState>) -> Result<Option<String>, String> {
    let Some(path) = rfd::FileDialog::new()
        .add_filter("JSON", &["json"])
        .pick_file()
    else {
        return Ok(None);
    };
    let size = std::fs::metadata(&path).map(|m| m.len()).unwrap_or(0);
    if size > 16 * 1024 * 1024 {
        let en = state.lang.lock().unwrap().as_str() == "en";
        return Err(if en {
            "File is too large (max 16 MB)."
        } else {
            "Berkas terlalu besar (maks 16 MB)."
        }
        .to_string());
    }
    let text = std::fs::read_to_string(&path).map_err(|e| e.to_string())?;
    Ok(Some(text))
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    win_dock::wait_for_relaunch_arg();
    tauri::Builder::default()
        // Single instance: a second launch must not fight the first one
        // over the same WebView2 profile folders (they are locked per
        // process). Focus the existing window instead. This plugin has
        // to be registered first.
        .plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| {
            if let Some(window) = app.get_window("main") {
                let _ = window.unminimize();
                let _ = window.show();
                let _ = window.set_focus();
            }
        }))
        .plugin(
            tauri_plugin_global_shortcut::Builder::new()
                .with_handler(|app, shortcut, event| {
                    use tauri_plugin_global_shortcut::{Code, Modifiers, ShortcutState};
                    if event.state() == ShortcutState::Pressed {
                        if shortcut.key == Code::Space && shortcut.mods == Modifiers::ALT {
                            // Focus the UI webview first (v0.16.7): the
                            // event alone only reaches the page — while
                            // the user sits inside a service webview,
                            // that control holds the OS keyboard focus,
                            // so keystrokes would keep landing in the
                            // service page instead of the palette.
                            if let Some(wv) = app.get_webview(UI_LABEL) {
                                let _ = wv.set_focus();
                            }
                            let _ = app.emit_to(UI_LABEL, "quick-switch", ());
                        } else if shortcut.key == Code::Comma && shortcut.mods == Modifiers::CONTROL {
                            if let Some(wv) = app.get_webview(UI_LABEL) {
                                let _ = wv.set_focus();
                            }
                            let _ = app.emit_to(UI_LABEL, "shortcut-settings", ());
                        } else if shortcut.key == Code::KeyL
                            && shortcut.mods == (Modifiers::ALT | Modifiers::SHIFT)
                        {
                            if let Some(wv) = app.get_webview(UI_LABEL) {
                                let _ = wv.set_focus();
                            }
                            let _ = app.emit_to(UI_LABEL, "lock-app", ());
                        } else if shortcut.key == Code::Tab
                            && shortcut.mods == Modifiers::CONTROL
                        {
                            // Ctrl+Tab: next service in sidebar order.
                            let _ = app.emit_to(UI_LABEL, "shortcut-cycle", 1i32);
                        } else if shortcut.key == Code::Tab
                            && shortcut.mods == (Modifiers::CONTROL | Modifiers::SHIFT)
                        {
                            // Ctrl+Shift+Tab: previous service in sidebar order.
                            let _ = app.emit_to(UI_LABEL, "shortcut-cycle", -1i32);
                        } else if let Some(idx) = shortcut_index(shortcut.key) {
                            let _ = app.emit_to(UI_LABEL, "shortcut-switch", idx);
                        }
                    }
                })
                .build(),
        )
        .manage(AppState {
            max_alive: Mutex::new(1),
            split_layout: Mutex::new("2-col".to_string()),
            split_ratio: Mutex::new(0.5),
            split_ratio2: Mutex::new(0.5),
            split_vratio: Mutex::new(0.5),
            zoom: Mutex::new(HashMap::new()),
            adblock_script: Mutex::new(BUNDLED_YT_ADBLOCK.to_string()),
            adblock_enabled: Mutex::new(true),
            lifecycle: Mutex::new(()),
            config_lock: Mutex::new(()),
            profile_gen: Mutex::new(HashMap::new()),
            gate_check_worker: std::sync::atomic::AtomicBool::new(false),
            notif_save_worker: std::sync::atomic::AtomicBool::new(false),
            lang: Mutex::new("id".to_string()),
            ..Default::default()
        })
        .setup(|app| {
            // The main window is built here as a plain `tauri::Window`
            // (tauri.conf.json declares no windows) because only `Window`
            // supports `add_child`; a config-created window is a
            // WebviewWindow, which cannot host service webviews.
            let mut win_builder = tauri::window::WindowBuilder::new(app, "main")
                .title("Ludiem")
                .inner_size(1280.0, 800.0)
                .min_inner_size(900.0, 600.0);
            if let Some(saved) = load_window_state(app.handle()) {
                win_builder = win_builder.inner_size(saved.width, saved.height);
                if let (Some(x), Some(y)) = (saved.x, saved.y) {
                    win_builder = win_builder.position(x, y);
                }
            }
            let window = win_builder.build()?;
            {
                use tauri_plugin_global_shortcut::GlobalShortcutExt;
                let _ = app
                    .handle()
                    .global_shortcut()
                    .register_multiple(focus_shortcuts());
            }
            let size = window.inner_size()?;
            let state = app.state::<AppState>();
            // The split gate's initial value, so the very first
            // layout decisions and the UI's first query agree.
            *state.gate_ok.lock().unwrap() = compute_split_gate(&window);
            // The notification panel's history (v0.11.0):
            // reload the persisted store so it survives the
            // restart. A missing or damaged file starts empty.
            let saved_notifs = load_notifications(app.handle());
            if !saved_notifs.is_empty() {
                *state.page_notifications.lock().unwrap() = saved_notifs;
            }
            // The UI webview gets the download handler too (source
            // "sodium-update") so update installers download inside
            // Sodium instead of opening the system browser.
            let ui_builder = WebviewBuilder::new(UI_LABEL, WebviewUrl::App("index.html".into()))
                .on_download(make_download_handler(
                    app.handle().clone(),
                    state.download_dir.clone(),
                    "sodium-update".to_string(),
                ));
            let ui_wv = window.add_child(ui_builder, LogicalPosition::new(0.0, 0.0), size)?;
            // Download observer (v0.14.0) for the UI webview
            // too — but its downloads are the app's own
            // update installers (source "sodium-update"),
            // which keep their separate updater flow: the UI
            // never shows them in the downloads drawer.
            attach_download_observer(app.handle(), &ui_wv, "sodium-update");
            *state.main_window.lock().unwrap() = Some(window);
            if let Ok(dir) = app.path().download_dir() {
                *state.download_dir.lock().unwrap() = dir;
            }
            *state.lang.lock().unwrap() = read_saved_lang(app.handle());
            if build_tray(app.handle()).is_ok() {
                state
                    .tray_ok
                    .store(true, std::sync::atomic::Ordering::Relaxed);
            }
            // App lock (v0.15.0): seed the in-memory configured
            // flag from the credential store (the tray menu's
            // Kunci Sodium item and the idle watcher read it),
            // then start the auto-lock watcher. The tray menu
            // was built before this seeding, so rebuild it once
            // with the real lock state.
            if read_lock_store(app.handle()).is_some() {
                *state.lock_configured.lock().unwrap() = true;
                refresh_tray_menu(app.handle(), &state);
            }
            spawn_idle_watcher(app.handle().clone());
            spawn_dock_watcher(app.handle().clone());
            Ok(())
        })
        // Allow notification requests (unanswered, WebView2 denies
        // them — WhatsApp's "turn on notifications" could never be
        // enabled before this); everything else keeps the default.
        .on_permission_request(|_, kind| match kind {
            PermissionKind::Notifications => PermissionResponse::Allow,
            _ => PermissionResponse::Default,
        })
        .invoke_handler(tauri::generate_handler![
            switch_service,
            focus_active_service,
            start_service_hidden,
            set_services_visible,
            set_drawer_open,
            close_service,
            close_webview,
            free_ram,
            set_pinned,
            set_max_alive,
            set_service_zoom,
            set_service_notif,
            set_service_media,
            set_global_mute,
            set_lang,
            split_enter,
            split_exit,
            split_set_layout,
            split_set_slot_service,
            split_dock_window,
            split_detach_window,
            split_focus_window,
            split_set_picking,
            split_swap_slot,
            split_set_ratios,
            split_drag_start,
            split_gate,
            list_external_windows,
            is_app_elevated,
            relaunch_as_admin,
            open_link_popup,
            close_link_popup,
            open_external,
            run_installer,
            alive_services,
            reload_service,
            reveal_file,
            open_file,
            download_cancel,
            download_pause,
            download_resume,
            download_live_ids,
            files_exist,
            file_sha256,
            load_config,
            save_config,
            export_config,
            import_config,
            set_adblock_script,
            set_adblock_enabled,
            notifications_list,
            notifications_clear,
            lock_status,
            lock_setup,
            lock_verify,
            lock_change,
            lock_disable,
            lock_hello_available,
            lock_hello_setup,
            lock_hello_disable,
            lock_hello_verify,
            set_lock_idle,
            set_app_locked
        ])
        .on_window_event(|window, event| {
            if window.label() != "main" {
                return;
            }
            {
                use tauri_plugin_global_shortcut::GlobalShortcutExt;
                match event {
                    // Ctrl+1..9, Alt+Space and Ctrl+, belong to Sodium only
                    // while its window is focused; release them when
                    // it blurs.
                    WindowEvent::Focused(true) => {
                        let _ = window
                            .app_handle()
                            .global_shortcut()
                            .register_multiple(focus_shortcuts());
                        // v0.18.0: re-run the layout pass on focus
                        // regain (alt-tab back, tray restore,
                        // restore from minimize). A restore first
                        // reports a tiny size and only later the
                        // real one; the degenerate pass is skipped
                        // inside apply_window_layout, and this
                        // pass restores the full bounds once the
                        // size is healthy again. Layout is
                        // idempotent, so the extra call is cheap.
                        apply_window_layout(&window.app_handle(), window);
                        let state = window.app_handle().state::<AppState>();
                        sync_docked_windows(&window.app_handle(), &state, window, true);
                    }
                    WindowEvent::Focused(false) => {
                        let _ = window
                            .app_handle()
                            .global_shortcut()
                            .unregister_multiple(focus_shortcuts());
                        // Give Windows a short beat to update GetForegroundWindow(),
                        // then unpin docked topmost apps if focus moved to an unrelated app.
                        let handle = window.app_handle().clone();
                        let win_clone = window.clone();
                        std::thread::spawn(move || {
                            std::thread::sleep(std::time::Duration::from_millis(50));
                            let st = handle.state::<AppState>();
                            sync_docked_windows(&handle, &st, &win_clone, true);
                        });
                    }
                    WindowEvent::CloseRequested { api, .. } => {
                        save_window_state(&window.app_handle(), window);
                        let handle = window.app_handle();
                        let state = handle.state::<AppState>();
                        // Tuck docked external windows cleanly behind before hiding.
                        if state.tray_ok.load(std::sync::atomic::Ordering::Relaxed) {
                            api.prevent_close();
                            let _ = window.hide();
                            sync_docked_windows(handle, &state, window, false);
                        } else {
                            restore_all_docked(&state);
                        }
                    }
                    _ => {}
                }
            }
            if let WindowEvent::Resized(_) = event {
                apply_window_layout(&window.app_handle(), window);
            }
            if let WindowEvent::Moved(_) = event {
                schedule_gate_check(&window.app_handle());
                let state = window.app_handle().state::<AppState>();
                sync_docked_windows(&window.app_handle(), &state, window, false);
            }
        })
        .build(tauri::generate_context!())
        .expect("error while building Ludiem")
        .run(|app, event| {
            // Intercept exit requests (Windows shutdown/logoff and
            // any app.exit land here): hold the exit until the
            // service webviews have been closed gracefully, so
            // their profiles are flushed — see
            // begin_graceful_shutdown. Once a graceful shutdown is
            // under way, let its scheduled exit proceed untouched.
            if let tauri::RunEvent::ExitRequested { api, .. } = event {
                let state = app.state::<AppState>();
                if !state
                    .shutting_down
                    .load(std::sync::atomic::Ordering::SeqCst)
                {
                    api.prevent_exit();
                    begin_graceful_shutdown(app);
                }
            }
        });
}

#[cfg(test)]
mod tests {
    use super::{compute_pane_rects, is_yt_ad_url, parse_unread, valid_id, valid_url, DIVIDER_W};
    use tauri::{LogicalPosition, LogicalSize};

    #[test]
    fn yt_ad_url_matching() {
        assert!(is_yt_ad_url("https://googleads.g.doubleclick.net/pagead/id"));
        assert!(is_yt_ad_url("https://pagead2.googlesyndication.com/pagead/js/adsbygoogle.js"));
        assert!(is_yt_ad_url("https://www.googleadservices.com/pagead/conversion"));
        assert!(is_yt_ad_url("https://adservice.google.com/adsid/integrator.js"));
        assert!(is_yt_ad_url("https://www.youtube.com/pagead/adview?ai=123"));
        assert!(is_yt_ad_url("https://www.youtube.com/api/stats/ads?ns=yt"));
        assert!(is_yt_ad_url("https://music.youtube.com/ptracking?ei=abc"));
        assert!(is_yt_ad_url("https://www.youtube.com/get_midroll_info?v=1"));
        assert!(is_yt_ad_url("https://www.youtube.com/pcs/activeview?x=1"));
        // Legitimate YouTube / Google URLs MUST NEVER be blocked:
        assert!(!is_yt_ad_url("https://www.youtube.com/watch?v=dQw4w9WgXcQ"));
        assert!(!is_yt_ad_url("https://www.youtube.com/youtubei/v1/player?key=abc"));
        assert!(!is_yt_ad_url("https://www.youtube.com/youtubei/v1/ad_break?key=abc"));
        assert!(!is_yt_ad_url("https://rr1---sn-abc.googlevideo.com/videoplayback?id=1"));
        assert!(!is_yt_ad_url("https://i.ytimg.com/vi/dQw4w9WgXcQ/hqdefault.jpg"));
        assert!(!is_yt_ad_url("https://accounts.google.com/ServiceLogin"));
        assert!(!is_yt_ad_url("https://music.youtube.com/"));
    }

    #[test]
    fn split_pane_geometry_layouts() {
        let pos = LogicalPosition::new(76.0, 44.0);
        let size = LogicalSize::new(1200.0, 760.0);

        let r2 = compute_pane_rects("2-col", pos, size, 0.5, 0.5, 0.5);
        assert_eq!(r2.len(), 2);
        assert!((r2[0].w + DIVIDER_W + r2[1].w - size.width).abs() < 0.01);
        assert_eq!(r2[1].x, pos.x + r2[0].w + DIVIDER_W);

        let r3c = compute_pane_rects("3-col", pos, size, 1.0 / 3.0, 0.5, 0.5);
        assert_eq!(r3c.len(), 3);
        assert!((r3c[0].w + r3c[1].w + r3c[2].w + 2.0 * DIVIDER_W - size.width).abs() < 0.01);

        let r3g = compute_pane_rects("3-grid", pos, size, 0.5, 0.5, 0.5);
        assert_eq!(r3g.len(), 3);
        assert_eq!(r3g[0].h, size.height);
        assert!((r3g[1].h + DIVIDER_W + r3g[2].h - size.height).abs() < 0.01);

        let r4 = compute_pane_rects("4-grid", pos, size, 0.5, 0.5, 0.5);
        assert_eq!(r4.len(), 4);
        assert!((r4[0].w + DIVIDER_W + r4[1].w - size.width).abs() < 0.01);
        assert!((r4[0].h + DIVIDER_W + r4[2].h - size.height).abs() < 0.01);
        assert_eq!(r4[3].x, r4[1].x);
        assert_eq!(r4[3].y, r4[2].y);
    }

    #[test]
    fn unread_from_titles() {
        assert_eq!(parse_unread("(3) WhatsApp"), 3);
        assert_eq!(parse_unread("Inbox (12) - Gmail"), 12);
        assert_eq!(parse_unread("Kotak Masuk (3) - a@b.com"), 3);
        assert_eq!(parse_unread("(2024) Rekap"), 0);
        assert_eq!(parse_unread("WhatsApp"), 0);
    }

    #[test]
    fn id_guard_rejects_paths_and_junk() {
        assert!(valid_id("wa"));
        assert!(valid_id("wa-1"));
        assert!(valid_id("custom-1a2b"));
        assert!(valid_id(&"x".repeat(64)));
        assert!(!valid_id(""));
        assert!(!valid_id("../etc"));
        assert!(!valid_id("wa/1"));
        assert!(!valid_id("wa\\1"));
        assert!(!valid_id("WA"));
        assert!(!valid_id(&"x".repeat(65)));
    }

    #[test]
    fn url_guard_only_allows_web_schemes() {
        assert!(valid_url("https://web.whatsapp.com/"));
        assert!(valid_url("http://localhost:8080/"));
        assert!(valid_url("HTTPS://example.com"));
        assert!(!valid_url("file:///C:/Windows/calc.exe"));
        assert!(!valid_url("javascript:alert(1)"));
        assert!(!valid_url("ftp://example.com"));
        assert!(!valid_url(""));
    }
}
