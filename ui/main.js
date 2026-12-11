// Sodium UI - no framework, no bundler. Sidebar + service picker.
// The heavy lifting (creating / destroying webviews) happens in Rust:
// see src-tauri/src/lib.rs -> switch_service()

// Catalog of popular services with their official web apps, shown in the
// picker (first run, and whenever "+" is clicked). "slug" points into
// ICON_PATHS (icons.js, Simple Icons paths): the service renders as the
// real brand logo, drawn in the service's iconColor on its colour tile.
// Entries without a slug are not in Simple Icons (Tokopedia, Lazada,
// OpenAI/ChatGPT) and render a generic glyph instead ("glyph" key into
// GLYPHS, icons.js). No emoji anywhere since v0.8.0.
const CATALOG = [
  { id: "whatsapp",  name: "WhatsApp",        url: "https://web.whatsapp.com/",        color: "#1faa55", slug: "whatsapp" },
  { id: "telegram",  name: "Telegram",        url: "https://web.telegram.org/k/",      color: "#229ed9", slug: "telegram" },
  { id: "instagram", name: "Instagram",       url: "https://www.instagram.com/",       color: "#c13584", slug: "instagram" },
  { id: "messenger", name: "Messenger",       url: "https://www.messenger.com/",       color: "#0084ff", slug: "messenger" },
  { id: "discord",   name: "Discord",         url: "https://discord.com/channels/@me", color: "#5865f2", slug: "discord" },
  { id: "gmail",     name: "Gmail",           url: "https://mail.google.com/",         color: "#d93025", slug: "gmail" },
  { id: "facebook",  name: "Facebook",        url: "https://www.facebook.com/",        color: "#1877f2", slug: "facebook" },
  { id: "tiktok",    name: "TikTok",          url: "https://www.tiktok.com/",          color: "#161823", slug: "tiktok" },
  { id: "youtube",   name: "YouTube",         url: "https://www.youtube.com/",         color: "#ff0000", slug: "youtube" },
  { id: "twitter",   name: "X (Twitter)",     url: "https://x.com/",                   color: "#14171a", slug: "x" },
  { id: "slack",     name: "Slack",           url: "https://app.slack.com/client",     color: "#611f69", slug: "slack" },
  { id: "teams",     name: "Microsoft Teams", url: "https://teams.microsoft.com/",     color: "#4b53bc", slug: "microsoftteams" },
  { id: "gcal",      name: "Google Calendar", url: "https://calendar.google.com/",     color: "#4285f4", slug: "googlecalendar" },
  { id: "spotify",   name: "Spotify",         url: "https://open.spotify.com/",        color: "#1db954", slug: "spotify" },
  { id: "github",    name: "GitHub",          url: "https://github.com/",              color: "#24292e", slug: "github" },
  { id: "linkedin",  name: "LinkedIn",        url: "https://www.linkedin.com/",        color: "#0a66c2", slug: "linkedin" },
  { id: "reddit",    name: "Reddit",          url: "https://www.reddit.com/",          color: "#ff4500", slug: "reddit" },
  { id: "pinterest", name: "Pinterest",       url: "https://www.pinterest.com/",       color: "#e60023", slug: "pinterest" },
  { id: "netflix",   name: "Netflix",         url: "https://www.netflix.com/",         color: "#b20710", slug: "netflix" },
  { id: "tokopedia", name: "Tokopedia",       url: "https://www.tokopedia.com/",       color: "#42b549", glyph: "bag" },
  { id: "shopee",    name: "Shopee",          url: "https://shopee.co.id/",            color: "#ee4d2d", slug: "shopee" },
  { id: "lazada",    name: "Lazada",          url: "https://www.lazada.co.id/",        color: "#0f146d", glyph: "bag" },
  { id: "blibli",    name: "Blibli",          url: "https://www.blibli.com/",          color: "#0072ff", slug: "blibli" },
  { id: "bukalapak", name: "Bukalapak",       url: "https://www.bukalapak.com/",       color: "#e31e52", slug: "bukalapak" },
  { id: "threads",   name: "Threads",         url: "https://www.threads.net/",         color: "#14171a", slug: "threads" },
  { id: "chatgpt",   name: "ChatGPT",         url: "https://chatgpt.com/",             color: "#10a37f", glyph: "chat" },
  { id: "gemini",    name: "Google Gemini",   url: "https://gemini.google.com/",       color: "#8e75b2", slug: "googlegemini" },
  { id: "claude",    name: "Claude",          url: "https://claude.ai/",               color: "#d97757", slug: "claude" },
  { id: "notion",    name: "Notion",          url: "https://www.notion.so/",           color: "#14161a", slug: "notion" },
  { id: "zoom",      name: "Zoom",            url: "https://zoom.us/",                 color: "#2d8cff", slug: "zoom" },
  { id: "gdrive",    name: "Google Drive",    url: "https://drive.google.com/",        color: "#0066da", slug: "googledrive" },
];


const DEFAULT_SERVICES = [
  // WhatsApp is pre-added; everything else comes from the picker.
  { id: "whatsapp", name: "WhatsApp", url: "https://web.whatsapp.com/", icon: "Wa", color: "#1faa55", brand: "whatsapp", iconColor: "#ffffff" },
];

const store = {
  load() {
    try { return JSON.parse(localStorage.getItem("sodium.services")) || structuredClone(DEFAULT_SERVICES); }
    catch { return structuredClone(DEFAULT_SERVICES); }
  },
  save(list) { storageSet("sodium.services", JSON.stringify(list)); scheduleConfigSave(); },
  pinned() {
    try { return new Set(JSON.parse(localStorage.getItem("sodium.pinned") || "[]")); }
    catch { return new Set(); }
  },
  savePinned(set) { storageSet("sodium.pinned", JSON.stringify([...set])); scheduleConfigSave(); },
  disabled() {
    try { return new Set(JSON.parse(localStorage.getItem("sodium.disabled") || "[]")); }
    catch { return new Set(); }
  },
  saveDisabled(set) { storageSet("sodium.disabled", JSON.stringify([...set])); scheduleConfigSave(); },
};

// Storage writes that must not fail silently (S4, v0.17.2):
// localStorage.setItem throws QuotaExceededError when the
// profile storage is full, and every caller below used to
// let it propagate (or swallow it). One helper for all of
// them: false on failure, plus a throttled toast so a full
// disk says so instead of losing changes quietly.
let storageFullWarnedAt = 0;
function storageSet(key, value) {
  try { localStorage.setItem(key, value); return true; }
  catch {
    const now = Date.now();
    if (now - storageFullWarnedAt > 10000) {
      storageFullWarnedAt = now;
      showToast(tr("storage.full"));
    }
    return false;
  }
}

// Service ids (v0.16.6). An id names the webview (service-<id>),
// the profile folder (profiles/<id>) and every per-service policy
// key, so two services sharing one id corrupt each other: rename
// and delete hit the wrong twin, and both fight over one profile.
// Ids used to be derived from the display name or a timestamp,
// which could collide (rename "WhatsApp 2" away, add WhatsApp
// again, and the new service reused "whatsapp-2"). New ids are
// minted here instead: a readable stem plus a random suffix,
// checked against every id already in use.
const ID_ALPHABET = "0123456789abcdefghijklmnopqrstuvwxyz";
function randSuffix6() {
  const bytes = new Uint8Array(6);
  crypto.getRandomValues(bytes);
  let out = "";
  for (const b of bytes) out += ID_ALPHABET[b % 36];
  return out;
}
// A safe id stem from arbitrary text: lowercase [a-z0-9-], no
// leading/trailing dash, at most 48 chars, never empty.
function slugPrefix(raw) {
  let s = String(raw == null ? "" : raw).toLowerCase()
    .replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");
  if (s.length > 48) s = s.slice(0, 48).replace(/-+$/g, "");
  return s || "layanan";
}
// stem already carries its trailing separator ("whatsapp-",
// "whatsapp-d"); taken is the Set of ids that must not be reused.
// The result always satisfies Rust's valid_id ([a-z0-9-], <= 64).
function mintServiceId(stem, taken) {
  let candidate = stem + randSuffix6();
  for (let i = 0; i < 100 && (taken.has(candidate) || candidate.length > 64); i++) {
    candidate = stem + randSuffix6();
  }
  return candidate;
}
// Heal a list that already contains duplicate ids (an old config,
// an imported file): the FIRST occurrence keeps its id — and with
// it the profile folder and every keyed setting — while each later
// twin is minted a fresh id and therefore starts with an empty
// profile folder. Mutates the list; returns how many were healed.
// Silent by design: a duplicate was already broken, and no healthy
// data is lost.
function healDuplicateIds(list) {
  const taken = new Set(list.map(s => s.id));
  const seen = new Set();
  let healed = 0;
  for (const s of list) {
    if (!seen.has(s.id)) { seen.add(s.id); continue; }
    const nid = mintServiceId(slugPrefix(s.id) + "-", taken);
    s.id = nid;
    taken.add(nid);
    seen.add(nid);
    healed++;
  }
  return healed;
}

// Durable mirror of the local settings in config.json on the Rust
// side: localStorage is the working copy, but it dies with the
// webview profile data; config.json survives that. Saves are
// debounced and revisioned; at startup a newer config.json wins.
// M1 (5 Des 2026, audit 3 Des 2026): "sodium.ytAdblockScript" is
// deliberately NOT a CFG_KEYS entry. The script is code injected
// into YouTube webviews, so it must never ride config import,
// export, or the config.json mirror — a crafted config file could
// otherwise overwrite it silently. The script lives only in
// localStorage and is updated solely from the repo by
// checkYtAdblock(); the on/off switch (sodium.ytAdblock) and its
// version metadata (sodium.ytAdblockInfo, no script content) stay
// in CFG_KEYS as ordinary settings.
const CFG_KEYS = ["sodium.services", "sodium.pinned", "sodium.disabled", "sodium.groups", "sodium.showNames", "sodium.lastActive", "sodium.onboarded", "sodium.zoom", "sodium.zoomByService", "sodium.maxAlive", "sodium.downloads", "sodium.dlSeenAt", "sodium.lastUpdateCheck", "sodium.iconSize", "sodium.ytAdblock", "sodium.ytAdblockInfo", "sodium.splitRatio", "sodium.splitRatio2", "sodium.splitVRatio", "sodium.splitLayout", "sodium.splitCompanion", "sodium.splitSlots", "sodium.splitOn", "sodium.notifSeenAt", "sodium.mute", "sodium.lockAuto", "sodium.lockTrigger", "sodium.theme", "sodium.lang"];
let cfgRev = parseInt(localStorage.getItem("sodium.cfgRev") || "0", 10) || 0;
let cfgTimer = null;
let applyingConfig = false;
function scheduleConfigSave() {
  if (applyingConfig) return;
  clearTimeout(cfgTimer);
  cfgTimer = setTimeout(() => {
    cfgRev += 1;
    storageSet("sodium.cfgRev", String(cfgRev));
    const data = {};
    for (const k of CFG_KEYS) {
      const v = localStorage.getItem(k);
      if (v !== null) data[k] = v;
    }
    invoke("save_config", { data: JSON.stringify({ rev: cfgRev, data }) }).catch(() => {
      // S4: a failed config.json mirror used to vanish silently.
      const now = Date.now();
      if (now - storageFullWarnedAt > 10000) {
        storageFullWarnedAt = now;
        showToast(tr("storage.configFail"));
      }
    });
  }, 250);
}

let services = store.load();
if (healDuplicateIds(services) > 0) store.save(services);
// Unread counts per service id, reported by Rust from page titles
// ("(3) WhatsApp"). Only alive webviews report; Rust sends 0 when a
// webview is closed or evicted, so a badge never shows a stale count.
const unread = new Map();
let pinned = store.pinned();
let disabled = store.disabled();
let activeId = null;
let showNames = localStorage.getItem("sodium.showNames") === "1";
// Sidebar icon size (40/48/56 px button): a CSS variable the
// stylesheet reads, so low-resolution screens can shrink the icons.
let iconSize = parseInt(localStorage.getItem("sodium.iconSize") || "48", 10) || 48;
function applyIconSize() {
  document.documentElement.style.setProperty("--svc", iconSize + "px");
  document.documentElement.style.setProperty("--svc-sm", Math.round(iconSize * 28 / 48) + "px");
}
function svcGlyphPx() { return Math.round(iconSize * 26 / 48); }
applyIconSize();

// Tema tampilan (v0.18.1): Obsidian Na (bawaan, opak) atau Glass
// (chrome blur, CSS saja). Nilai liar dari impor/config lama
// jatuh ke obsidian, jadi tampilan lama tidak pernah rusak.
let theme = localStorage.getItem("sodium.theme") || "obsidian";
if (theme !== "glass") theme = "obsidian";
function applyTheme() {
  document.documentElement.setAttribute("data-theme", theme);
}
applyTheme();
applyI18nDom();

const nav = document.getElementById("services");
const svcFadeTop = document.getElementById("svcFadeTop");
const svcFadeBottom = document.getElementById("svcFadeBottom");
const { invoke } = window.__TAURI__.core;
const el = (id) => document.getElementById(id);

function hostOf(u) {
  try { return new URL(u).hostname.replace(/^www\./, ""); } catch { return ""; }
}

// Validate a service URL the user typed (add custom / edit
// save, T6): a scheme must be present or implied, the URL must
// parse, the scheme must be http(s), and the host must not be
// empty. The old code only checked for a non-empty string and
// blindly prepended "https://" — "htp://contoh.com" became
// "https://htp://contoh.com" and was stored. Returns { ok, url,
// key }: url is the stored form (scheme fixed, otherwise as
// typed), key is the normalised form used for duplicate checks
// (new URL already lowercases the host).
function validateServiceUrl(raw) {
  const v = String(raw || "").trim();
  if (!v) return { ok: false, error: tr("valid.urlRequired") };
  let url = v;
  if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(url)) url = "https://" + url;
  let parsed;
  try { parsed = new URL(url); } catch { return { ok: false, error: tr("valid.urlInvalid") }; }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return { ok: false, error: tr("valid.urlScheme") };
  if (!parsed.hostname) return { ok: false, error: tr("valid.urlNoHost") };
  // R43: a userinfo URL (https://user:pass@host/) is never a
  // legitimate service address — reject it here so every path
  // (add, edit, import) refuses it the same way.
  if (parsed.username || parsed.password) return { ok: false, error: tr("valid.urlUserinfo") };
  return { ok: true, url, key: parsed.href };
}
// A service already using this URL (normalised key), if any —
// except the service being edited. A duplicate is a warning,
// not a hard error: a second account on the same service
// legitimately shares its URL (see duplicateService).
function serviceUrlInUse(key, exceptId) {
  for (const s of services) {
    if (exceptId && s.id === exceptId) continue;
    try { if (new URL(s.url).href === key) return s; } catch { /* stored URL predates validation */ }
  }
  return null;
}

// A service's group name (free text set in the Kelola panel);
// "" means ungrouped. Groups only affect sidebar separators,
// the quick switcher captions and "Mulai kelompok".
function groupOf(s) {
  return (s && s.group ? String(s.group) : "").trim();
}

// A service's notification permission mode: "allow" (also when
// the field is absent), "default" (leave the request to WebView2)
// or "deny". The answer itself is given by Rust's permission
// handler on the service webview, so the mode is mirrored there
// with set_service_notif — at startup for every service, and
// whenever the edit dialog saves.
function notifModeOf(s) {
  return s && (s.notif === "default" || s.notif === "deny") ? s.notif : "allow";
}
function pushNotifPolicy(s) {
  invoke("set_service_notif", { id: s.id, mode: notifModeOf(s) }).catch(() => {});
}

// A service's microphone/camera permission mode (v0.8.8): one
// shared mode for both kinds, stored and mirrored exactly like
// the notification mode — Rust's permission handler on the
// service webview answers both kinds from it via set_service_media.
function mediaModeOf(s) {
  return s && (s.media === "default" || s.media === "deny") ? s.media : "allow";
}
function pushMediaPolicy(s) {
  invoke("set_service_media", { id: s.id, mode: mediaModeOf(s) }).catch(() => {});
}

// ------------------------------------------------------------------
// Mode Senyap (v0.13.0): one global quiet switch over every
// service. The model lives here in the UI — a manual silence
// (a duration, Slack-style: 30 mnt / 1 jam / 2 jam / sampai
// besok pagi 07.00 / sampai dimatikan) OR the Jadwal Tenang,
// one recurring window (start–end, may cross midnight, with
// a day selection); effective = manual OR schedule. Only the
// effective bool travels to Rust (set_global_mute), whose
// permission handler answers Deny to every notification
// request while it is on — ahead of, and without touching,
// the per-service policies. The bridge recorder is NOT
// involved: the notification panel keeps recording during
// silence, so nothing is lost; only the toasts are held and
// the badges hidden (see the gates in renderInboxBadge,
// updateBadge and render). State persists as one JSON value
// (a CFG_KEYS entry, so it rides config.json and exports);
// a timed manual silence is stored as its end timestamp, so
// it survives a restart and is simply re-evaluated on boot.
const MUTE_DEFAULTS = { manualUntil: 0, manualOn: false, schedOn: false, schedStart: "22:00", schedEnd: "07:00", schedDays: "everyday", schedCustom: [1, 2, 3, 4, 5] };
let muteCfg = loadMuteCfg();
let muteEff = computeMute(new Date());
let mutePushed = null; // last effective bool sent to Rust; null = never
// App lock (v0.15.0): while the app is locked, this hold forces
// the effective mute on (toasts silenced) WITHOUT touching the
// manual/schedule model — clearing it on unlock restores the
// exact previous state through the normal evaluation below.
let lockMuteHold = false;

function loadMuteCfg() {
  let c = {};
  try { c = JSON.parse(localStorage.getItem("sodium.mute") || "{}"); } catch { c = {}; }
  const out = { ...MUTE_DEFAULTS };
  if (c && typeof c === "object") {
    if (typeof c.manualUntil === "number" && c.manualUntil > 0) out.manualUntil = c.manualUntil;
    if (typeof c.manualOn === "boolean") out.manualOn = c.manualOn;
    if (typeof c.schedOn === "boolean") out.schedOn = c.schedOn;
    if (/^\d{2}:\d{2}$/.test(c.schedStart || "")) out.schedStart = c.schedStart;
    if (/^\d{2}:\d{2}$/.test(c.schedEnd || "")) out.schedEnd = c.schedEnd;
    if (["everyday", "weekdays", "weekend", "custom"].includes(c.schedDays)) out.schedDays = c.schedDays;
    if (Array.isArray(c.schedCustom)) out.schedCustom = c.schedCustom.filter(d => Number.isInteger(d) && d >= 0 && d <= 6);
  }
  return out;
}
function saveMuteCfg() {
  localStorage.setItem("sodium.mute", JSON.stringify(muteCfg));
  scheduleConfigSave();
}

function muteDayMatches(day) {
  if (muteCfg.schedDays === "everyday") return true;
  if (muteCfg.schedDays === "weekdays") return day >= 1 && day <= 5;
  if (muteCfg.schedDays === "weekend") return day === 0 || day === 6;
  return muteCfg.schedCustom.includes(day);
}
// The schedule window that STARTS on a given local date:
// end <= start means it runs past midnight into the next
// day; start == end is read as a full 24 hours.
function muteSchedWindowAt(now) {
  const [sh, sm] = muteCfg.schedStart.split(":").map(Number);
  const [eh, em] = muteCfg.schedEnd.split(":").map(Number);
  let durMin = ((eh * 60 + em) - (sh * 60 + sm)) % 1440;
  if (durMin <= 0) durMin += 1440;
  for (const back of [0, 1]) {
    const start = new Date(now.getFullYear(), now.getMonth(), now.getDate() - back, sh, sm, 0, 0);
    if (!muteDayMatches(start.getDay())) continue;
    const endAt = start.getTime() + durMin * 60000;
    if (now.getTime() >= start.getTime() && now.getTime() < endAt) return { active: true, endAt };
  }
  return { active: false, endAt: 0 };
}
function computeMute(now) {
  const manual = muteCfg.manualOn || muteCfg.manualUntil > now.getTime();
  const sched = muteCfg.schedOn ? muteSchedWindowAt(now) : { active: false, endAt: 0 };
  return {
    on: manual || sched.active,
    manual,
    manualEnd: muteCfg.manualOn ? 0 : muteCfg.manualUntil, // 0 = sampai dimatikan
    sched: sched.active,
    schedEndAt: sched.endAt,
  };
}
function muteOnNow() { return !!(muteEff && muteEff.on); }

function fmtClock(ms) {
  const d = new Date(ms);
  const sep = lang === "en" ? ":" : ".";
  return String(d.getHours()).padStart(2, "0") + sep + String(d.getMinutes()).padStart(2, "0");
}
function fmtSchedTime(hhmm) {
  return lang === "en" ? hhmm : hhmm.replace(":", ".");
}
function muteDaysLabel() {
  if (muteCfg.schedDays === "everyday") return tr("mute.daysEveryday");
  if (muteCfg.schedDays === "weekdays") return tr("mute.daysWeekdays");
  if (muteCfg.schedDays === "weekend") return tr("mute.daysWeekend");
  return tr("mute.daysCustomLabel");
}
function muteStatusText() {
  if (muteEff.manual) return muteEff.manualEnd ? tr("mute.statusUntil", { time: fmtClock(muteEff.manualEnd) }) : tr("mute.statusUntilOff");
  if (muteEff.sched) return tr("mute.statusSchedOn", { start: fmtSchedTime(muteCfg.schedStart), end: fmtSchedTime(muteCfg.schedEnd) });
  if (muteCfg.schedOn) return tr("mute.statusSchedIdle", { start: fmtSchedTime(muteCfg.schedStart), end: fmtSchedTime(muteCfg.schedEnd), days: muteDaysLabel() });
  return tr("mute.statusOff");
}

// Recompute the effective state, push the bool to Rust when
// it flips, and repaint the chrome that shows it (moon
// button, status line, badges). Called at startup (via
// resyncMute), on every settings change, and on the 30 s
// tick, so a schedule boundary or an expiring duration is
// picked up while the app runs.
function evaluateMute() {
  const was = muteEff ? muteEff.on : false;
  muteEff = computeMute(new Date());
  if (lockMuteHold) muteEff = { ...muteEff, on: true };
  if (mutePushed !== muteEff.on) {
    mutePushed = muteEff.on;
    invoke("set_global_mute", { muted: muteEff.on }).catch(() => {});
  }
  paintMuteChrome(muteEff.on !== was);
}
function paintMuteChrome(stateFlipped) {
  const btn = el("muteBtn");
  btn.classList.toggle("on", muteEff.on);
  btn.title = muteEff.on ? tr("topbar.muteActive", { status: muteStatusText() }) : tr("topbar.mute");
  el("muteStatus").textContent = muteStatusText();
  // S9 (v0.17.2): the pill gets its own active variant, so the
  // state is visible at a glance instead of only in the text.
  el("muteStatus").classList.toggle("on", muteEff.on);
  if (stateFlipped) {
    // Badges appear/disappear with the state: the inbox
    // badge repaints itself, the sidebar tiles need a render.
    renderInboxBadge(false);
    render();
  }
}
// After config.json or an import replaced the stored
// settings wholesale: reload the model and force a fresh
// push, exactly like the other Rust-side settings.
function resyncMute() {
  muteCfg = loadMuteCfg();
  mutePushed = null;
  evaluateMute();
  paintMuteSettings();
}

function muteNextMorning() {
  const n = new Date();
  const t = new Date(n.getFullYear(), n.getMonth(), n.getDate(), 7, 0, 0, 0);
  if (t.getTime() <= n.getTime()) t.setDate(t.getDate() + 1);
  return t.getTime();
}
// Start (or replace) the manual silence from a duration key:
// "30" | "60" | "120" | "morning" | "on".
function startManualMute(key) {
  if (key === "on") { muteCfg.manualOn = true; muteCfg.manualUntil = 0; }
  else if (key === "morning") { muteCfg.manualOn = false; muteCfg.manualUntil = muteNextMorning(); }
  else {
    const mins = parseInt(key, 10);
    if (!mins) return;
    muteCfg.manualOn = false;
    muteCfg.manualUntil = Date.now() + mins * 60000;
  }
  saveMuteCfg();
  evaluateMute();
  paintMuteSettings();
}
function endManualMute() {
  muteCfg.manualOn = false;
  muteCfg.manualUntil = 0;
  saveMuteCfg();
  evaluateMute();
  paintMuteSettings();
}

// Persistent, ordered list of group names (v0.8.8). Before this,
// a group existed only while a service used it: empty groups were
// invisible everywhere and vanished when their last service moved
// out. The list keeps empty groups alive so Kelola can show them
// (with a drop slot); the sidebar still derives its separators
// from the services themselves, so empty groups render nothing
// there. Names compare case-insensitively everywhere here: the
// list never holds two names that differ only by case.
let groups = [];
function sameGroupName(a, b) {
  return String(a || "").trim().toLowerCase() === String(b || "").trim().toLowerCase();
}
function canonicalGroup(name) {
  const hit = groups.find(g => sameGroupName(g, name));
  return hit || String(name || "").trim();
}
// Group names are always stored ALL CAPS (keputusan Agung,
// 6 Des 2026, dikoreksi 6 Des 14:17): whatever the user types,
// "muse" becomes "MUSE" and "kerja keras" becomes "KERJA KERAS".
// Koreksi atas Title Case 6 Des 08:45 (salah tafsir "kapital").
// One helper for every entry point, so no path can store a
// differently-cased name.
function normalizeGroupName(name) {
  return String(name || "").trim().replace(/\s+/g, " ").toUpperCase();
}
// Live uppercasing for a group-name input (v0.17.1): the letter
// becomes capital as it is typed, caret position preserved.
function upperGroupInput(input) {
  const start = input.selectionStart, end = input.selectionEnd;
  input.value = input.value.toUpperCase();
  input.setSelectionRange(start, end);
}
// The groups in display order: non-empty groups in
// first-appearance order in the services array (canonical
// spelling), then empty groups in `groups` order. Drives the
// move up/down menu states and the neighbours a move uses.
function orderedGroupNames() {
  const out = [];
  const push = (name) => { if (name && !out.some(x => sameGroupName(x, name))) out.push(canonicalGroup(name)); };
  for (const s of services) push(groupOf(s));
  for (const g of groups) if (groupIsEmpty(g)) push(g);
  return out;
}
function groupIsEmpty(name) {
  return !services.some(s => sameGroupName(groupOf(s), name));
}
function saveGroups() {
  storageSet("sodium.groups", JSON.stringify(groups));
  scheduleConfigSave();
}
function loadGroups() {
  let stored = [];
  try { stored = JSON.parse(localStorage.getItem("sodium.groups") || "[]"); } catch { stored = []; }
  if (!Array.isArray(stored)) stored = [];
  groups = [];
  for (const g of stored) {
    const name = normalizeGroupName(g);
    if (name && !groups.some(x => sameGroupName(x, name))) groups.push(name);
  }
  // Migration / union: every group a service uses joins the list,
  // in first-appearance order, so the list always covers the
  // derived groups too. Old lowercase names (stored before the
  // title-case rule) are normalised here and on the services
  // themselves, so a reload capitalises them everywhere.
  let changed = JSON.stringify(groups) !== JSON.stringify(stored);
  let servicesChanged = false;
  for (const s of services) {
    const g = groupOf(s);
    if (!g) continue;
    const norm = normalizeGroupName(g);
    if (norm !== g) { s.group = norm; servicesChanged = true; }
    if (!groups.some(x => sameGroupName(x, norm))) { groups.push(norm); changed = true; }
  }
  if (changed) saveGroups();
  if (servicesChanged) store.save(services);
}
loadGroups();

// ------------------------------------------------------------------
// Multi-pane Split View (2, 3, and 4 panes + external Windows app dock)
// Geometry constants mirror lib.rs (DIVIDER_W / MIN_PANE_W / MIN_PANE_W3 / MIN_PANE_H).
const SPLIT_DIVIDER_W = 6;
const SPLIT_MIN_PANE = 220;
const SPLIT_MIN_PANE3 = 180;
const SPLIT_MIN_PANE_H = 140;
const SPLIT_STRIP_H = 32;
const SPLIT_LAYOUTS = ["2-col", "3-col", "3-grid", "4-grid"];

let splitOn = false;
let splitGateOk = false;
let splitLayout = "2-col";
let splitRatio = 0.5;
let splitRatio2 = 0.5;
let splitVRatio = 0.5;
// Companion slots for panes 1, 2, 3 (array indices 0, 1, 2).
// Each slot is null | { kind: "service", id } | { kind: "external", hwnd, title, process }.
let splitSlots = [null, null, null];
let splitPicking = [false, false, false];
let splitPickerTabs = ["services", "services", "services"];
let extWindowsCache = [];
let extWindowsLoading = false;
let appElevated = false;
let focusedServiceId = null;
const splitSlotRenderKeys = [null, null, null];
const splitSlotEls = [];

function normalizeSplitLayout(v) {
  return SPLIT_LAYOUTS.includes(v) ? v : "2-col";
}
function splitPaneCount(layout) {
  if (layout === "3-col" || layout === "3-grid") return 3;
  if (layout === "4-grid") return 4;
  return 2;
}
function findServiceSlot(serviceId) {
  const count = splitPaneCount(splitLayout);
  for (let i = 0; i < count - 1; i++) {
    const sl = splitSlots[i];
    if (sl && sl.kind === "service" && sl.id === serviceId) return i + 1;
  }
  return 0;
}
function isServiceInAnyVisibleSlot(serviceId) {
  return findServiceSlot(serviceId) > 0;
}
function reloadSplitPrefs() {
  splitLayout = normalizeSplitLayout(localStorage.getItem("sodium.splitLayout") || "2-col");
  const r = parseFloat(localStorage.getItem("sodium.splitRatio") || "0.5");
  splitRatio = Number.isFinite(r) && r > 0.05 && r < 0.95 ? r : 0.5;
  const r2 = parseFloat(localStorage.getItem("sodium.splitRatio2") || "0.5");
  splitRatio2 = Number.isFinite(r2) && r2 > 0.05 && r2 < 0.95 ? r2 : 0.5;
  const rv = parseFloat(localStorage.getItem("sodium.splitVRatio") || "0.5");
  splitVRatio = Number.isFinite(rv) && rv > 0.05 && rv < 0.95 ? rv : 0.5;
  let loaded = [null, null, null];
  try {
    const arr = JSON.parse(localStorage.getItem("sodium.splitSlots") || "null");
    if (Array.isArray(arr)) {
      for (let i = 0; i < 3; i++) {
        if (typeof arr[i] === "string" && arr[i]) loaded[i] = { kind: "service", id: arr[i] };
      }
    } else {
      const legacy = localStorage.getItem("sodium.splitCompanion");
      if (legacy) loaded[0] = { kind: "service", id: legacy };
    }
  } catch {
    const legacy = localStorage.getItem("sodium.splitCompanion");
    if (legacy) loaded[0] = { kind: "service", id: legacy };
  }
  // Preserve live external window slots if they are currently active in memory.
  for (let i = 0; i < 3; i++) {
    if (splitSlots[i] && splitSlots[i].kind === "external") continue;
    splitSlots[i] = loaded[i];
  }
}
reloadSplitPrefs();

function saveSplitPrefs() {
  localStorage.setItem("sodium.splitLayout", splitLayout);
  localStorage.setItem("sodium.splitRatio", String(splitRatio));
  localStorage.setItem("sodium.splitRatio2", String(splitRatio2));
  localStorage.setItem("sodium.splitVRatio", String(splitVRatio));
  // Only persist service ids (external HWNDs are live OS handles for this session only).
  const persisted = splitSlots.map(sl => (sl && sl.kind === "service" ? sl.id : null));
  localStorage.setItem("sodium.splitSlots", JSON.stringify(persisted));
  if (persisted[0]) localStorage.setItem("sodium.splitCompanion", persisted[0]);
  else localStorage.removeItem("sodium.splitCompanion");
  localStorage.setItem("sodium.splitOn", splitOn ? "1" : "0");
  scheduleConfigSave();
}

function clampRatioW(ratio, cw) {
  const avail = Math.max(0, cw - SPLIT_DIVIDER_W);
  if (avail <= 0) return 0.5;
  const minMain = Math.min(SPLIT_MIN_PANE, avail / 2);
  return Math.min(Math.max(avail * ratio, minMain), avail - minMain) / avail;
}
function clampRatioH(vratio, ch) {
  const avail = Math.max(0, ch - SPLIT_DIVIDER_W);
  if (avail <= 0) return 0.5;
  const minH = Math.min(SPLIT_MIN_PANE_H, avail / 2);
  return Math.min(Math.max(avail * vratio, minH), avail - minH) / avail;
}

function computePaneRects() {
  const cx = 76, cy = 44;
  const cw = Math.max(0, window.innerWidth - 76);
  const ch = Math.max(0, window.innerHeight - 44);
  if (splitLayout === "3-col") {
    const avail = Math.max(0, cw - 2 * SPLIT_DIVIDER_W);
    const min3 = Math.min(SPLIT_MIN_PANE3, avail / 3);
    const w0 = Math.min(Math.max(avail * splitRatio, min3), Math.max(min3, avail - 2 * min3));
    const rem = Math.max(0, avail - w0);
    const min2 = Math.min(SPLIT_MIN_PANE3, rem / 2);
    const w1 = Math.min(Math.max(rem * splitRatio2, min2), Math.max(min2, rem - min2));
    const w2 = Math.max(0, rem - w1);
    return [
      { x: cx, y: cy, w: w0, h: ch },
      { x: cx + w0 + SPLIT_DIVIDER_W, y: cy, w: w1, h: ch },
      { x: cx + w0 + SPLIT_DIVIDER_W + w1 + SPLIT_DIVIDER_W, y: cy, w: w2, h: ch },
    ];
  }
  if (splitLayout === "3-grid") {
    const availW = Math.max(0, cw - SPLIT_DIVIDER_W);
    const w0 = availW * clampRatioW(splitRatio, cw);
    const wr = Math.max(0, availW - w0);
    const availH = Math.max(0, ch - SPLIT_DIVIDER_W);
    const ht = availH * clampRatioH(splitVRatio, ch);
    const hb = Math.max(0, availH - ht);
    return [
      { x: cx, y: cy, w: w0, h: ch },
      { x: cx + w0 + SPLIT_DIVIDER_W, y: cy, w: wr, h: ht },
      { x: cx + w0 + SPLIT_DIVIDER_W, y: cy + ht + SPLIT_DIVIDER_W, w: wr, h: hb },
    ];
  }
  if (splitLayout === "4-grid") {
    const availW = Math.max(0, cw - SPLIT_DIVIDER_W);
    const wl = availW * clampRatioW(splitRatio, cw);
    const wr = Math.max(0, availW - wl);
    const availH = Math.max(0, ch - SPLIT_DIVIDER_W);
    const ht = availH * clampRatioH(splitVRatio, ch);
    const hb = Math.max(0, availH - ht);
    return [
      { x: cx, y: cy, w: wl, h: ht },
      { x: cx + wl + SPLIT_DIVIDER_W, y: cy, w: wr, h: ht },
      { x: cx, y: cy + ht + SPLIT_DIVIDER_W, w: wl, h: hb },
      { x: cx + wl + SPLIT_DIVIDER_W, y: cy + ht + SPLIT_DIVIDER_W, w: wr, h: hb },
    ];
  }
  const availW = Math.max(0, cw - SPLIT_DIVIDER_W);
  const w0 = availW * clampRatioW(splitRatio, cw);
  const w1 = Math.max(0, availW - w0);
  return [
    { x: cx, y: cy, w: w0, h: ch },
    { x: cx + w0 + SPLIT_DIVIDER_W, y: cy, w: w1, h: ch },
  ];
}

function ensureSplitOverlayEls() {
  if (splitSlotEls.length === 3) return;
  const host = el("splitOverlay");
  if (!host) return;
  for (let i = 0; i < 3; i++) {
    const slotNum = i + 1;
    const bar = document.createElement("div");
    bar.className = "paneBar";
    bar.hidden = true;
    bar.addEventListener("pointerdown", (e) => {
      if (e.target.closest("button")) return;
      const sl = splitSlots[i];
      if (sl && sl.kind === "service") {
        focusedServiceId = sl.id;
        showZoom();
      }
    });
    const icon = document.createElement("span");
    icon.className = "paneIcon";
    const name = document.createElement("span");
    name.className = "paneName";
    const tag = document.createElement("span");
    tag.className = "paneTag";
    tag.hidden = true;
    const zWrap = document.createElement("div");
    zWrap.className = "paneZoom";
    zWrap.hidden = true;
    const zOut = document.createElement("button");
    zOut.type = "button";
    zOut.textContent = "−";
    zOut.addEventListener("click", () => {
      const sl = splitSlots[i];
      if (!sl || sl.kind !== "service") return;
      focusedServiceId = sl.id;
      const zi = zoomIdxFor(sl.id);
      if (zi > 0) setZoomIdx(zi - 1, sl.id);
      else showZoom();
    });
    const zLbl = document.createElement("button");
    zLbl.type = "button";
    zLbl.className = "paneZoomLbl";
    zLbl.textContent = "100%";
    zLbl.addEventListener("click", () => {
      const sl = splitSlots[i];
      if (!sl || sl.kind !== "service") return;
      focusedServiceId = sl.id;
      setZoomIdx(ZOOM_STEPS.indexOf(1.0), sl.id);
    });
    const zIn = document.createElement("button");
    zIn.type = "button";
    zIn.textContent = "+";
    zIn.addEventListener("click", () => {
      const sl = splitSlots[i];
      if (!sl || sl.kind !== "service") return;
      focusedServiceId = sl.id;
      const zi = zoomIdxFor(sl.id);
      if (zi < ZOOM_STEPS.length - 1) setZoomIdx(zi + 1, sl.id);
      else showZoom();
    });
    zWrap.append(zOut, zLbl, zIn);
    const btns = document.createElement("div");
    btns.className = "compBtns";
    const focusBtn = document.createElement("button");
    focusBtn.type = "button";
    focusBtn.className = "compBtn";
    focusBtn.hidden = true;
    focusBtn.addEventListener("click", () => focusSlotWindow(slotNum));
    const changeBtn = document.createElement("button");
    changeBtn.type = "button";
    changeBtn.className = "compBtn";
    changeBtn.addEventListener("click", () => startReplacePick(slotNum));
    const closeBtn = document.createElement("button");
    closeBtn.type = "button";
    closeBtn.className = "compBtn danger";
    closeBtn.addEventListener("click", () => {
      const sl = splitSlots[i];
      if (sl && sl.kind === "external") detachSlotWindow(slotNum);
      else clearSlot(slotNum);
    });
    btns.append(focusBtn, changeBtn, closeBtn);
    bar.append(icon, name, tag, zWrap, btns);

    const dockHost = document.createElement("div");
    dockHost.className = "paneDockHost";
    dockHost.hidden = true;
    const dockText = document.createElement("div");
    const dockBtns = document.createElement("div");
    dockBtns.className = "compBtns";
    const dockFocus = document.createElement("button");
    dockFocus.type = "button";
    dockFocus.className = "btnPrimary";
    dockFocus.addEventListener("click", () => focusSlotWindow(slotNum));
    const dockDetach = document.createElement("button");
    dockDetach.type = "button";
    dockDetach.className = "btnGhost";
    dockDetach.addEventListener("click", () => detachSlotWindow(slotNum));
    dockBtns.append(dockFocus, dockDetach);
    dockHost.append(dockText, dockBtns);

    const picker = document.createElement("div");
    picker.className = "panePicker";
    picker.hidden = true;
    const pHead = document.createElement("div");
    pHead.className = "panePickerHead";
    const pTitle = document.createElement("h3");
    const pExit = document.createElement("button");
    pExit.type = "button";
    pExit.className = "compBtn";
    pExit.addEventListener("click", () => exitSplit());
    pHead.append(pTitle, pExit);

    const tabs = document.createElement("div");
    tabs.className = "paneTabs";
    const tabSvc = document.createElement("button");
    tabSvc.type = "button";
    tabSvc.className = "paneTab on";
    tabSvc.addEventListener("click", () => {
      splitPickerTabs[i] = "services";
      renderSlotPicker(slotNum);
    });
    const tabApps = document.createElement("button");
    tabApps.type = "button";
    tabApps.className = "paneTab";
    tabApps.addEventListener("click", async () => {
      splitPickerTabs[i] = "apps";
      renderSlotPicker(slotNum);
      await refreshExtWindows();
      renderSlotPicker(slotNum);
    });
    tabs.append(tabSvc, tabApps);

    const pBody = document.createElement("div");
    pBody.className = "panePickerBody";
    const pFoot = document.createElement("div");
    pFoot.className = "panePickerFoot";
    pFoot.hidden = true;
    const pCancel = document.createElement("button");
    pCancel.type = "button";
    pCancel.className = "btnGhost";
    pCancel.addEventListener("click", () => cancelSplitPick(slotNum));
    pFoot.appendChild(pCancel);

    picker.append(pHead, tabs, pBody, pFoot);
    host.append(dockHost, bar, picker);
    splitSlotEls.push({
      bar, icon, name, tag, zWrap, zOut, zLbl, zIn, focusBtn, changeBtn, closeBtn,
      dockHost, dockText, dockFocus, dockDetach,
      picker, pTitle, pExit, tabSvc, tabApps, pBody, pFoot, pCancel,
    });
  }
}

function refreshSplitBtn() {
  const btn = el("splitBtn");
  const badge = el("splitCountBadge");
  btn.hidden = !splitGateOk;
  btn.classList.toggle("on", splitOn);
  const cnt = splitPaneCount(splitLayout);
  btn.title = splitOn ? tr("topbar.splitOff", { count: cnt }) : tr("topbar.splitOn");
  if (badge) {
    badge.hidden = !splitOn;
    badge.textContent = String(cnt);
  }
}

function paintSplitSlotBar(slotNum) {
  const idx = slotNum - 1;
  const ui = splitSlotEls[idx];
  const sl = splitSlots[idx];
  if (!ui || !sl) return;
  ui.icon.innerHTML = "";
  ui.icon.style.background = "";
  ui.icon.classList.toggle("ext", sl.kind === "external");
  ui.changeBtn.textContent = tr("split.change");
  ui.changeBtn.setAttribute("aria-label", tr("split.changeAria"));
  if (sl.kind === "external") {
    ui.icon.innerHTML = '<svg viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><rect x="3" y="4" width="18" height="16" rx="2"/><path d="M3 9h18"/></svg>';
    ui.name.textContent = sl.process ? sl.process + " — " + sl.title : sl.title;
    ui.name.title = sl.title;
    ui.tag.textContent = tr("split.extTag");
    ui.tag.hidden = false;
    ui.zWrap.hidden = true;
    ui.focusBtn.hidden = false;
    ui.focusBtn.textContent = tr("split.focusApp");
    ui.focusBtn.setAttribute("aria-label", tr("split.focusAppAria"));
    ui.closeBtn.textContent = tr("split.detachApp");
    ui.closeBtn.setAttribute("aria-label", tr("split.detachAppAria"));
    ui.dockText.textContent = tr("split.dockedHint", { name: sl.process || sl.title });
    ui.dockFocus.textContent = tr("split.focusApp");
    ui.dockDetach.textContent = tr("split.detachApp");
  } else {
    const s = services.find(x => x.id === sl.id);
    ui.name.textContent = s ? s.name : "";
    ui.name.title = s ? s.name : "";
    ui.tag.hidden = true;
    ui.zWrap.hidden = false;
    ui.zOut.title = tr("topbar.zoomOut");
    ui.zOut.setAttribute("aria-label", tr("topbar.zoomOutAria"));
    ui.zLbl.title = tr("topbar.zoomReset");
    ui.zLbl.setAttribute("aria-label", tr("topbar.zoomReset"));
    ui.zLbl.textContent = Math.round(zoomFor(sl.id) * 100) + "%";
    ui.zIn.title = tr("topbar.zoomIn");
    ui.zIn.setAttribute("aria-label", tr("topbar.zoomInAria"));
    ui.focusBtn.hidden = true;
    ui.closeBtn.textContent = tr("split.clearSlot");
    ui.closeBtn.setAttribute("aria-label", tr("split.closeAria"));
    if (s) {
      if (s.img) {
        const im = document.createElement("img");
        im.className = "svcImg"; im.src = s.img; im.alt = "";
        const f = imgFilter(s); if (f) im.style.filter = f;
        im.onerror = () => { im.replaceWith(iconVisual(s, 13)); if (s.color) ui.icon.style.background = s.color; };
        ui.icon.appendChild(im);
      } else {
        if (s.color) ui.icon.style.background = s.color;
        ui.icon.appendChild(iconVisual(s, 13));
      }
    }
  }
}

async function refreshExtWindows() {
  if (extWindowsLoading) return;
  extWindowsLoading = true;
  try {
    const [list, elev] = await Promise.all([
      invoke("list_external_windows"),
      invoke("is_app_elevated").catch(() => false),
    ]);
    extWindowsCache = Array.isArray(list) ? list : [];
    appElevated = !!elev;
  } catch {
    extWindowsCache = [];
  } finally {
    extWindowsLoading = false;
  }
}

async function relaunchAsAdmin() {
  try {
    await invoke("relaunch_as_admin");
  } catch (err) {
    showToast(String(err));
  }
}

function renderSlotPicker(slotNum) {
  ensureSplitOverlayEls();
  const idx = slotNum - 1;
  const ui = splitSlotEls[idx];
  if (!ui) return;
  const tab = splitPickerTabs[idx] || "services";
  ui.pTitle.textContent = tr("split.slotTitle", { num: slotNum + 1 });
  ui.pExit.textContent = tr("split.exitAll");
  ui.tabSvc.textContent = tr("split.tabServices");
  ui.tabApps.textContent = tr("split.tabApps");
  ui.tabSvc.classList.toggle("on", tab === "services");
  ui.tabApps.classList.toggle("on", tab === "apps");
  ui.pCancel.textContent = tr("common.cancel");
  ui.pFoot.hidden = !splitPicking[idx];
  ui.pBody.innerHTML = "";

  if (tab === "services") {
    const grid = document.createElement("div");
    grid.className = "pickerGrid";
    const curSlot = splitSlots[idx];
    const usedIds = new Set();
    if (activeId) usedIds.add(activeId);
    const cnt = splitPaneCount(splitLayout);
    for (let j = 0; j < cnt - 1; j++) {
      if (j !== idx && splitSlots[j] && splitSlots[j].kind === "service") usedIds.add(splitSlots[j].id);
    }
    for (const s of services) {
      if (usedIds.has(s.id) || disabled.has(s.id)) continue;
      const t = document.createElement("button");
      t.type = "button";
      t.className = "tile";
      t.title = tr("split.makeCompanion", { name: s.name });
      const ic = document.createElement("span");
      ic.className = "tileIcon";
      if (s.img) {
        const im = document.createElement("img");
        im.className = "svcImg"; im.src = s.img; im.alt = "";
        const f = imgFilter(s); if (f) im.style.filter = f;
        im.onerror = () => { im.replaceWith(iconVisual(s, 22)); if (s.color) ic.style.background = s.color; };
        ic.appendChild(im);
      } else {
        if (s.color) ic.style.background = s.color;
        ic.appendChild(iconVisual(s, 22));
      }
      const nm = document.createElement("span");
      nm.className = "tileName"; nm.textContent = s.name;
      t.append(ic, nm);
      t.addEventListener("click", () => {
        if (splitPicking[idx] && curSlot && curSlot.kind === "service" && curSlot.id === s.id) {
          cancelSplitPick(slotNum);
          return;
        }
        setSlotService(slotNum, s);
      });
      grid.appendChild(t);
    }
    if (!grid.children.length) {
      const d = document.createElement("div");
      d.className = "pickerEmpty";
      d.textContent = tr("split.empty");
      ui.pBody.appendChild(d);
    } else {
      ui.pBody.appendChild(grid);
    }
  } else {
    const bar = document.createElement("div");
    bar.className = "extToolbar";
    const hint = document.createElement("p");
    hint.className = "extNote";
    hint.textContent = tr("split.appsHint");
    const refBtn = document.createElement("button");
    refBtn.type = "button";
    refBtn.className = "btnGhost";
    refBtn.textContent = tr("split.refreshApps");
    refBtn.addEventListener("click", async () => {
      await refreshExtWindows();
      renderSlotPicker(slotNum);
    });
    bar.append(hint, refBtn);
    ui.pBody.appendChild(bar);

    const list = document.createElement("div");
    list.className = "extAppList";
    if (!extWindowsCache.length) {
      const d = document.createElement("div");
      d.className = "pickerEmpty";
      d.textContent = tr("split.appsEmpty");
      list.appendChild(d);
    } else {
      for (const w of extWindowsCache) {
        const row = document.createElement("button");
        row.type = "button";
        row.className = "extAppRow";
        const badge = document.createElement("span");
        badge.className = "extAppBadge";
        badge.textContent = (w.process || w.title || "?").slice(0, 2).toUpperCase();
        const info = document.createElement("span");
        info.className = "extAppInfo";
        const tt = document.createElement("div");
        tt.className = "extAppTitle";
        tt.textContent = w.title;
        const pr = document.createElement("div");
        pr.className = "extAppProc";
        const prText = document.createElement("span");
        prText.textContent = w.process || ("PID " + w.pid);
        pr.appendChild(prText);
        if (w.elevated && !appElevated) {
          const adm = document.createElement("span");
          adm.className = "extAdminTag";
          adm.textContent = tr("split.adminBadge");
          pr.appendChild(adm);
        }
        info.append(tt, pr);
        row.append(badge, info);
        row.addEventListener("click", () => dockWindowToSlot(slotNum, w));
        list.appendChild(row);
      }
    }
    ui.pBody.appendChild(list);
    const banner = document.createElement("div");
    banner.className = appElevated ? "extAdminBanner ok" : "extAdminBanner";
    const note = document.createElement("p");
    note.textContent = appElevated ? tr("split.runningAsAdmin") : tr("split.adminNeededNote");
    banner.appendChild(note);
    if (!appElevated) {
      const admBtn = document.createElement("button");
      admBtn.type = "button";
      admBtn.className = "btnPrimary";
      admBtn.textContent = tr("split.runAsAdmin");
      admBtn.addEventListener("click", () => relaunchAsAdmin());
      banner.appendChild(admBtn);
    }
    ui.pBody.appendChild(banner);
  }
}

function renderSplitPicker() {
  if (!splitOn) return;
  const cnt = splitPaneCount(splitLayout);
  for (let i = 0; i < cnt - 1; i++) {
    if (!splitSlots[i] || splitPicking[i]) renderSlotPicker(i + 1);
  }
}

function layoutSplitChrome() {
  ensureSplitOverlayEls();
  const divV1 = el("splitDivV1");
  const divV2 = el("splitDivV2");
  const divH = el("splitDivH");
  if (!splitOn) {
    if (divV1) divV1.hidden = true;
    if (divV2) divV2.hidden = true;
    if (divH) divH.hidden = true;
    for (const ui of splitSlotEls) {
      ui.bar.hidden = true;
      ui.dockHost.hidden = true;
      ui.picker.hidden = true;
    }
    return;
  }
  const rects = computePaneRects();
  const cnt = rects.length;
  const ch = Math.max(0, window.innerHeight - 44);
  const cw = Math.max(0, window.innerWidth - 76);

  // Position dividers matching layout geometry
  if (divV1) {
    divV1.hidden = false;
    divV1.style.left = (rects[0].x + rects[0].w) + "px";
    divV1.style.top = "44px";
    divV1.style.height = ch + "px";
    divV1.setAttribute("aria-valuenow", String(Math.round(splitRatio * 100)));
  }
  if (divV2) {
    if (splitLayout === "3-col") {
      divV2.hidden = false;
      divV2.style.left = (rects[1].x + rects[1].w) + "px";
      divV2.style.top = "44px";
      divV2.style.height = ch + "px";
      divV2.setAttribute("aria-valuenow", String(Math.round(splitRatio2 * 100)));
    } else {
      divV2.hidden = true;
    }
  }
  if (divH) {
    if (splitLayout === "3-grid") {
      divH.hidden = false;
      divH.style.left = rects[1].x + "px";
      divH.style.top = (rects[1].y + rects[1].h) + "px";
      divH.style.width = rects[1].w + "px";
      divH.setAttribute("aria-valuenow", String(Math.round(splitVRatio * 100)));
    } else if (splitLayout === "4-grid") {
      divH.hidden = false;
      divH.style.left = "76px";
      divH.style.top = (rects[0].y + rects[0].h) + "px";
      divH.style.width = cw + "px";
      divH.setAttribute("aria-valuenow", String(Math.round(splitVRatio * 100)));
    } else {
      divH.hidden = true;
    }
  }

  for (let i = 0; i < 3; i++) {
    const ui = splitSlotEls[i];
    const paneIdx = i + 1;
    if (paneIdx >= cnt) {
      ui.bar.hidden = true;
      ui.dockHost.hidden = true;
      ui.picker.hidden = true;
      continue;
    }
    const r = rects[paneIdx];
    const sl = splitSlots[i];
    if (sl && !splitPicking[i]) {
      ui.picker.hidden = true;
      ui.bar.hidden = false;
      ui.bar.style.left = r.x + "px";
      ui.bar.style.top = r.y + "px";
      ui.bar.style.width = r.w + "px";
      if (sl.kind === "external") {
        ui.dockHost.hidden = false;
        ui.dockHost.style.left = r.x + "px";
        ui.dockHost.style.top = (r.y + SPLIT_STRIP_H) + "px";
        ui.dockHost.style.width = r.w + "px";
        ui.dockHost.style.height = Math.max(80, r.h - SPLIT_STRIP_H) + "px";
      } else {
        ui.dockHost.hidden = true;
      }
      const s = sl.kind === "service" ? services.find(x => x.id === sl.id) : null;
      const key = sl.kind + "|" + (sl.kind === "service" ? (sl.id + "|" + (s ? s.name : "")) : (sl.hwnd + "|" + sl.title)) + "|" + lang;
      if (splitSlotRenderKeys[i] !== key) {
        splitSlotRenderKeys[i] = key;
        paintSplitSlotBar(paneIdx);
      }
    } else {
      ui.bar.hidden = true;
      ui.dockHost.hidden = true;
      ui.picker.hidden = false;
      ui.picker.style.left = r.x + "px";
      ui.picker.style.top = r.y + "px";
      ui.picker.style.width = r.w + "px";
      ui.picker.style.height = r.h + "px";
      const pKey = "picker|" + paneIdx + "|" + splitPicking[i] + "|" + splitPickerTabs[i] + "|" + lang + "|" + services.length;
      if (splitSlotRenderKeys[i] !== pKey) {
        splitSlotRenderKeys[i] = pKey;
        renderSlotPicker(paneIdx);
      }
    }
  }
  showZoom();
}

async function enterSplit(restoreSlots = true, layoutOpt) {
  if (!activeId || !splitGateOk) return;
  if (layoutOpt) splitLayout = normalizeSplitLayout(layoutOpt);
  if (splitLayout === "3-col" && Math.abs(splitRatio - 0.5) < 0.001 && !splitOn) {
    splitRatio = 1 / 3;
  }
  const alreadyOn = splitOn;
  splitOn = true;
  splitPicking = [false, false, false];
  saveSplitPrefs();
  refreshSplitBtn();
  try {
    if (alreadyOn) {
      await invoke("split_set_layout", { layout: splitLayout });
      await invoke("split_set_ratios", { ratio: splitRatio, ratio2: splitRatio2, vratio: splitVRatio });
    } else {
      await invoke("split_enter", { layout: splitLayout, ratio: splitRatio, ratio2: splitRatio2, vratio: splitVRatio });
    }
  } catch { /* gate rules in Rust */ }
  const cnt = splitPaneCount(splitLayout);
  if (restoreSlots) {
    const used = new Set([activeId]);
    for (let i = 0; i < cnt - 1; i++) {
      const sl = splitSlots[i];
      if (sl && sl.kind === "service") {
        const svc = services.find(s => s.id === sl.id);
        if (svc && !used.has(svc.id) && !disabled.has(svc.id)) {
          used.add(svc.id);
          await setSlotService(i + 1, svc);
        } else {
          splitSlots[i] = null;
          saveSplitPrefs();
        }
      }
    }
  }
  // Drop external slot refs outside new pane count (Rust already restored their rects).
  for (let i = cnt - 1; i < 3; i++) {
    if (splitSlots[i] && splitSlots[i].kind === "external") splitSlots[i] = null;
  }
  splitSlotRenderKeys.fill(null);
  layoutSplitChrome();
  renderSplitPicker();
}

async function setSplitLayout(layout) {
  if (layout === "off") { await exitSplit(); return; }
  if (!activeId) { showToast(tr("welcome.lastMissing")); return; }
  if (!splitGateOk) { showToast(tr("split.unavailable")); return; }
  const norm = normalizeSplitLayout(layout);
  if (norm === "3-col" && splitLayout !== "3-col") {
    splitRatio = 1 / 3;
    splitRatio2 = 0.5;
  } else if (norm !== "3-col" && splitLayout === "3-col") {
    splitRatio = 0.5;
  }
  await enterSplit(true, norm);
}

async function exitSplit() {
  if (!splitOn) return;
  splitOn = false;
  splitPicking = [false, false, false];
  focusedServiceId = activeId;
  for (let i = 0; i < 3; i++) {
    if (splitSlots[i] && splitSlots[i].kind === "external") splitSlots[i] = null;
  }
  saveSplitPrefs();
  refreshSplitBtn();
  layoutSplitChrome();
  showZoom();
  try { await invoke("split_exit"); } catch { /* nothing to undo */ }
}

async function setSlotService(slotNum, s) {
  const idx = slotNum - 1;
  splitPicking[idx] = false;
  // Remove if service was already in another companion slot
  for (let j = 0; j < 3; j++) {
    if (j !== idx && splitSlots[j] && splitSlots[j].kind === "service" && splitSlots[j].id === s.id) {
      splitSlots[j] = null;
      splitSlotRenderKeys[j] = null;
    }
  }
  splitSlots[idx] = { kind: "service", id: s.id };
  splitSlotRenderKeys[idx] = null;
  focusedServiceId = s.id;
  saveSplitPrefs();
  try {
    await invoke("set_service_zoom", { id: s.id, scale: zoomFor(s.id) });
    await invoke("split_set_slot_service", { slot: slotNum, id: s.id, url: s.url });
  } catch { /* pane stays empty; picker remains available */ }
  layoutSplitChrome();
  showZoom();
  if (!s.permAsked) openPermDialog(s);
}

async function dockWindowToSlot(slotNum, win) {
  const idx = slotNum - 1;
  try {
    await invoke("split_dock_window", {
      slot: slotNum,
      hwnd: win.hwnd,
      title: win.title,
      process: win.process || "",
    });
    for (let j = 0; j < 3; j++) {
      if (j !== idx && splitSlots[j] && splitSlots[j].kind === "external" && splitSlots[j].hwnd === win.hwnd) {
        splitSlots[j] = null;
        splitSlotRenderKeys[j] = null;
      }
    }
    splitPicking[idx] = false;
    splitSlots[idx] = { kind: "external", hwnd: win.hwnd, title: win.title, process: win.process || "" };
    splitSlotRenderKeys[idx] = null;
    layoutSplitChrome();
  } catch (err) {
    const raw = String(err || "");
    const isAccessDenied = raw.startsWith("ACCESS_DENIED|");
    const cleanMsg = isAccessDenied ? raw.slice("ACCESS_DENIED|".length) : raw;
    showToast(tr("split.dockFailed", { err: cleanMsg }));
    if (isAccessDenied) {
      await refreshExtWindows();
      renderSlotPicker(slotNum);
    }
  }
}

async function clearSlot(slotNum) {
  const idx = slotNum - 1;
  const prev = splitSlots[idx];
  splitPicking[idx] = false;
  splitSlots[idx] = null;
  splitSlotRenderKeys[idx] = null;
  if (prev && prev.kind === "service" && focusedServiceId === prev.id) focusedServiceId = activeId;
  saveSplitPrefs();
  try { await invoke("split_set_slot_service", { slot: slotNum, id: null, url: null }); } catch {}
  layoutSplitChrome();
  showZoom();
  if (splitOn) renderSlotPicker(slotNum);
}

async function detachSlotWindow(slotNum) {
  const idx = slotNum - 1;
  splitPicking[idx] = false;
  splitSlots[idx] = null;
  splitSlotRenderKeys[idx] = null;
  try { await invoke("split_detach_window", { slot: slotNum }); } catch {}
  layoutSplitChrome();
  if (splitOn) renderSlotPicker(slotNum);
}

function focusSlotWindow(slotNum) {
  invoke("split_focus_window", { slot: slotNum }).catch(() => {});
}

async function startReplacePick(slotNum) {
  const idx = slotNum - 1;
  if (!splitOn || !splitSlots[idx] || splitPicking[idx]) return;
  splitPicking[idx] = true;
  splitSlotRenderKeys[idx] = null;
  renderSlotPicker(slotNum);
  layoutSplitChrome();
  try { await invoke("split_set_picking", { slot: slotNum, picking: true }); } catch {}
  if (splitPickerTabs[idx] === "apps") {
    await refreshExtWindows();
    if (splitPicking[idx]) renderSlotPicker(slotNum);
  }
}

async function cancelSplitPick(slotNum) {
  if (slotNum !== undefined) {
    const idx = slotNum - 1;
    if (!splitPicking[idx]) return;
    splitPicking[idx] = false;
    splitSlotRenderKeys[idx] = null;
    layoutSplitChrome();
    try { await invoke("split_set_picking", { slot: slotNum, picking: false }); } catch {}
    return;
  }
  for (let i = 0; i < 3; i++) {
    if (splitPicking[i]) await cancelSplitPick(i + 1);
  }
}

async function openServiceInSplit(s) {
  if (!activeId) { switchTo(s); return; }
  if (!splitOn) await enterSplit(false, splitLayout);
  if (!splitOn) { showToast(tr("split.unavailable")); return; }
  if (isServiceInAnyVisibleSlot(s.id)) return;
  const cnt = splitPaneCount(splitLayout);
  let targetSlot = 1;
  for (let i = 0; i < cnt - 1; i++) {
    if (!splitSlots[i]) { targetSlot = i + 1; break; }
  }
  await setSlotService(targetSlot, s);
}

// Top-bar bell (v0.8.5): a second door to the same per-service
// notification setting as the edit dialog. The icon mirrors the
// ACTIVE service's effective mode — plain bell for "allow", a
// dimmed bell for "default", a slashed bell for "deny" — and the
// click opens the small anchored menu (notifMenu) with the three
// choices. refreshNotifBtn() runs at the end of every render(),
// which covers service switches, edit-dialog saves, deletion /
// disabling of the active service, config import and startup.
function bellSvg(mode) {
  const slash = mode === "deny" ? '<path d="M4.5 4.5l15 15"/>' : "";
  return '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M6 16v-5a6 6 0 1 1 12 0v5l1.5 3h-15L6 16z"/><path d="M10.3 21a1.9 1.9 0 0 0 3.4 0"/>' + slash + "</svg>";
}
function refreshNotifBtn() {
  const btn = el("notifBtn");
  const s = services.find(x => x.id === activeId);
  if (!s) { btn.hidden = true; return; }
  const mode = notifModeOf(s);
  btn.hidden = false;
  btn.innerHTML = bellSvg(mode);
  btn.classList.toggle("notifDim", mode === "default");
  btn.title = tr("topbar.notifTitle", { mode: notifLabel(mode) });
}

// One-time migrations for services stored by older versions: adopt
// the catalog colour when missing, adopt the real brand logo (or the
// catalog glyph) when the service's URL matches a catalog entry and
// the user has not customised the icon, and — since v0.8.0 dropped
// emoji icons — turn a stored emoji icon on a brand-less service
// into the name's initials (brand services render their logo anyway
// and are left untouched).
(function migrate() {
  let changed = false;
  for (const s of services) {
    const cat = CATALOG.find(c => hostOf(c.url) === hostOf(s.url));
    if (cat && !s.color) { s.color = cat.color; changed = true; }
    if (cat && cat.slug && !s.brand && !s.img && !s.glyph) { s.brand = cat.slug; changed = true; }
    if (cat && cat.glyph && !s.brand && !s.img && !s.glyph) { s.glyph = cat.glyph; changed = true; }
    if (!s.brand && s.icon && /[^\x00-\x7F]/.test(s.icon)) { s.icon = s.name.slice(0, 2); changed = true; }
  }
  if (changed) store.save(services);
})();

// Panels (service picker / right-click menu / icon changer)
//
// Service webviews are NATIVE controls layered on top of this UI webview,
// so any panel rendered here would sit *behind* e.g. the WhatsApp webview
// and look like the button does nothing. While a panel is open we ask Rust
// to hide the service webviews (hide, not destroy: sessions stay alive).
const pickerPanel = el("pickerPanel");
const ctxPanel = el("ctxPanel");
const editPanel = el("editPanel");
const confirmPanel = el("confirmPanel");
const settingsPanel = el("settingsPanel");
const dlPanel = el("dlPanel");
const inboxPanel = el("inboxPanel");
// The inbox drawer's ⋯ menu is NOT in allPanels on purpose:
// like the Kelola group menu, it opens over its (already open)
// parent panel and is shown / hidden by hand (hideInboxMenu),
// so the panel machinery never tears the drawer down under it.
const inboxMenu = el("inboxMenu");
// Same for the downloads drawer's ⋯ menu (v0.14.0).
const dlMenu = el("dlMenu");
const updatePanel = el("updatePanel");
const quickPanel = el("quickPanel");
const groupPanel = el("groupPanel");
const notifMenu = el("notifMenu");
const muteMenu = el("muteMenu");
const splitMenu = el("splitMenu");
const permPanel = el("permPanel");
const groupNamePanel = el("groupNamePanel");
// The Kelola group context menu is NOT in allPanels on purpose:
// it opens over the (already open) Kelola panel and is shown /
// hidden by hand (see openGroupMenu), so the panel machinery
// never tears Kelola down underneath it.
const groupMenu = el("groupMenu");
const allPanels = [pickerPanel, ctxPanel, editPanel, confirmPanel, settingsPanel, dlPanel, inboxPanel, updatePanel, quickPanel, groupPanel, notifMenu, muteMenu, splitMenu, permPanel, groupNamePanel];
let ctxService = null;

let lastFocus = null;
// Panels leave through a short exit beat (v0.8.6): closePanels()
// marks the open panel .closing for ~110ms before [hidden] lands,
// so exits are faster than entrances instead of an instant vanish.
// panelSeq invalidates a pending close whenever a newer open or
// close takes over mid-beat, so the timeout can never hide a panel
// that was just (re)opened.
let panelSeq = 0;
async function openPanel(panel) {
  // App lock (v0.15.0): while locked, NO panel may open — not
  // Settings, not the drawers, not the update prompt (it is
  // deferred until unlock). closePanels stays usable: locking
  // itself closes whatever is open.
  if (appLocked) return;
  // The first-open permission dialog saves on ANY way out
  // (v0.8.8): if another panel takes over while it is up, its
  // current choices land first. savePermChoices is defined with
  // the dialog further down; it no-ops when no dialog is pending.
  if (panel !== permPanel) savePermChoices();
  hideGroupMenu();
  hideInboxMenu();
  hideDlMenu();
  panelSeq++;
  lastFocus = document.activeElement;
  for (const p of allPanels) { p.hidden = true; p.classList.remove("closing"); }
  // R32: every panel just hid, so both top-bar menus are closed.
  el("muteBtn").setAttribute("aria-expanded", "false");
  el("notifBtn").setAttribute("aria-expanded", "false");
  el("splitBtn").setAttribute("aria-expanded", "false");
  // Only the modal popups (picker / Kelola / right-click menu,
  // class "picker") get the dimmed backdrop.
  el("scrim").hidden = !panel.classList.contains("picker");
  if (panel === inboxPanel || panel === dlPanel) {
    // A right-side drawer (v0.11.1 notifications; v0.14.0
    // downloads) does NOT hide the services: Rust shrinks
    // the active service by the drawer width (push), or
    // parks the split companion (overlay). One shared Rust
    // flag (set_drawer_open) serves both drawers — the
    // panel machinery never shows two at once.
    drawerOpen = true;
    await invoke("set_drawer_open", { open: true }).catch(() => {});
  } else {
    // Any other panel taking over ends the drawer's push:
    // restore the service rect first, so the Rust flag can
    // never outlive the drawer.
    if (drawerOpen) {
      drawerOpen = false;
      await invoke("set_drawer_open", { open: false }).catch(() => {});
    }
    await invoke("set_services_visible", { visible: false });
  }
  panel.hidden = false;
  const f = panel.querySelector("input:not([type='file']), button:not([disabled])");
  if (f) f.focus();
}

async function closePanels() {
  // Same save-on-any-exit rule as openPanel: Escape, outside
  // clicks and service switches all funnel through here.
  savePermChoices();
  hideGroupMenu();
  hideInboxMenu();
  hideDlMenu();
  // R32: the top-bar menus close through here too (Esc, outside
  // click, toggle-off).
  el("muteBtn").setAttribute("aria-expanded", "false");
  el("notifBtn").setAttribute("aria-expanded", "false");
  el("splitBtn").setAttribute("aria-expanded", "false");
  const open = allPanels.filter(p => !p.hidden);
  const seq = ++panelSeq;
  if (open.length) {
    for (const p of open) p.classList.add("closing");
    const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    await new Promise(r => setTimeout(r, reduced ? 0 : 115));
    if (seq !== panelSeq) return; // a newer open/close took over
    for (const p of open) { p.hidden = true; p.classList.remove("closing"); }
  }
  el("scrim").hidden = true;
  // Restore the service rect a drawer pushed (v0.11.1) —
  // after the exit beat, so the shrinking service cannot
  // cover the drawer while it slides out. When no drawer
  // was open this is skipped entirely.
  if (drawerOpen) {
    drawerOpen = false;
    await invoke("set_drawer_open", { open: false }).catch(() => {});
  }
  // While the app is locked (v0.15.0) the services stay hidden
  // no matter which close path ran — the lock screen owns the
  // window until unlockApp restores them.
  if (!appLocked) await invoke("set_services_visible", { visible: true });
  if (lastFocus && document.contains(lastFocus)) lastFocus.focus();
}

// Dismissing the quick switcher WITHOUT choosing (Escape /
// outside click) hands keyboard focus back to the active
// service webview (v0.16.7): while the palette is up, the UI
// webview holds the OS focus, and focus() inside this page
// cannot move it across native webview controls — Rust has
// to set_focus the service again, the mirror image of the
// global-shortcut handler focusing the UI on the way in.
// Choosing a row never lands here: activateQuick and the
// quick actions close the palette themselves, and the switch
// they run focuses the target service. If another panel took
// over during the exit beat, focus stays where it is.
async function dismissQuickSwitch() {
  await closePanels();
  if (allPanels.every(p => p.hidden)) {
    invoke("focus_active_service").catch(() => {});
  }
}

// Clicking outside an open panel (welcome area, top bar) closes it.
// Sidebar clicks are excluded: they run their own open/switch logic.
// Two implicit-dismiss guards: a dirty edit draft asks before it is
// thrown away, and clicking outside the discard confirmation itself
// counts as cancelling it (back to the edit dialog).
document.addEventListener("click", (e) => {
  // The Kelola group menu floats over the Kelola panel: a click
  // anywhere else closes the menu first, and a click that stays
  // inside Kelola goes no further.
  const path = e.composedPath ? e.composedPath() : [e.target];
  // The inbox ⋯ menu floats over the drawer: a click anywhere
  // outside the menu (and not on its own button, which toggles
  // it) dismisses the menu only — the drawer itself is judged
  // by the panel logic below.
  if (!inboxMenu.hidden && !path.includes(inboxMenu) && !path.includes(el("inboxMenuBtn"))) hideInboxMenu();
  // The downloads drawer's ⋯ menu gets the same treatment.
  if (!dlMenu.hidden && !path.includes(dlMenu) && !path.includes(el("dlMenuBtn"))) hideDlMenu();
  if (!groupMenu.hidden) {
    if (path.includes(groupMenu)) return;
    hideGroupMenu();
    if (path.includes(settingsPanel)) return;
  }
  // A Kelola drag in flight owns the pointer (captured by the
  // grip, inside the panel): no outside-click dismissal may
  // fire until the drop lands (review point, v0.12.0).
  if (mgDrag) return;
  const open = allPanels.find(p => !p.hidden);
  if (!open) return;
  // Use composedPath: a handler may detach e.target mid-click.
  if (path.includes(open)) return;
  if (path.some(n => n && n.id === "sidebar")) return;
  if (open === confirmPanel && confirmReturnTo) { cancelConfirm(); return; }
  if (open === editPanel && editIsDirty()) { confirmDiscardEdit(); return; }
  // R34: an outside click on a typed group name asks first.
  if (open === groupNamePanel && groupNameIsDirty()) { askDiscardGroupName(); return; }
  if (open === settingsPanel && settingsReturnEditId) { closeSettingsOrReturn(); return; }
  if (open === quickPanel) { dismissQuickSwitch(); return; }
  closePanels();
});

// Read a user-picked icon image (.jpg/.jpeg/.png/.ico) and return a data
// URL small enough to keep in localStorage. Raster images are downscaled
// to a 96x96 square (cover-crop) as PNG; .ico files are stored as-is
// (they are already tiny icon containers, and canvas cannot reliably
// decode them) with a size cap.
function processIconFile(file) {
  return new Promise((resolve, reject) => {
    const name = (file.name || "").toLowerCase();
    const isIco = name.endsWith(".ico") || file.type.includes("icon");
    const reader = new FileReader();
    reader.onload = () => {
      const dataUrl = reader.result;
      if (isIco) {
        if (dataUrl.length > 700 * 1024) return reject(new Error(tr("edit.icoTooLarge")));
        return resolve(dataUrl);
      }
      const img = new Image();
      img.onload = () => {
        const c = document.createElement("canvas");
        c.width = 96; c.height = 96;
        const ctx = c.getContext("2d");
        const side = Math.min(img.width, img.height);
        ctx.drawImage(img, (img.width - side) / 2, (img.height - side) / 2, side, side, 0, 0, 96, 96);
        resolve(c.toDataURL("image/png"));
      };
      img.onerror = () => reject(new Error(tr("edit.imgUnreadable")));
      img.src = dataUrl;
    };
    reader.onerror = () => reject(new Error(tr("edit.fileUnreadable")));
    reader.readAsDataURL(file);
  });
}

// Sidebar
// The visual for a service without an uploaded image. Precedence:
// an explicitly chosen glyph wins over the brand logo, which wins
// over the text icon (initials). Explicit choices in the edit dialog
// clear the fields they override, so this order can never resurrect
// a logo the user replaced (the pre-v0.8.0 bug: typed text never
// showed for brand services). Uploaded images always win: render()
// handles them before calling this.
function glyphSvg(key, px, col) {
  return '<svg viewBox="0 0 24 24" width="' + px + '" height="' + px + '" fill="none" stroke="' + col + '" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' + GLYPHS[key] + "</svg>";
}

// CSS filter for an uploaded icon image with a hue shift (0 = none).
function imgFilter(s) {
  return s && s.hue ? "hue-rotate(" + s.hue + "deg)" : "";
}

// A colour that is not a plain hex value must never reach an
// innerHTML string: iconVisual splices the colour into an SVG
// fill attribute, so a crafted value (e.g. from an imported
// config) could break out of the attribute and inject markup
// (review finding, v0.12.0). Anything else falls back.
function safeColor(c, fallback) {
  return /^#[0-9a-fA-F]{3,8}$/.test(c || "") ? c : fallback;
}

function iconVisual(s, px) {
  const col = safeColor(s.iconColor, "#ffffff");
  const sp = document.createElement("span");
  if (s.glyph && GLYPHS[s.glyph]) {
    sp.className = "svgIcon";
    sp.innerHTML = glyphSvg(s.glyph, px, col);
  } else if (s.brand && ICON_PATHS[s.brand]) {
    sp.className = "svgIcon";
    sp.innerHTML = '<svg viewBox="0 0 24 24" width="' + px + '" height="' + px + '" fill="' + col + '" aria-hidden="true"><path d="' + ICON_PATHS[s.brand] + '"/></svg>';
  } else {
    sp.className = "txtIcon";
    sp.style.color = col;
    sp.textContent = s.icon || s.name.slice(0, 2);
  }
  return sp;
}

// True for the YouTube service (and any custom service on a YouTube
// host): those get the extra "Adblock YouTube" menu item / dialog
// button, and their webviews get the adblock script injected.
function isYouTubeService(s) {
  const h = hostOf(s.url);
  return h === "youtube.com" || h.endsWith(".youtube.com");
}

// The right-click menu is a panel like the others: opening it
// hides the service webviews; it shows as a centred modal.
async function openCtx(s) {
  ctxService = s;
  el("ctxTitle").textContent = s.name;
  el("ctxPin").textContent = pinned.has(s.id) ? tr("ctx.unpin") : tr("ctx.pin");
  el("ctxDisable").textContent = disabled.has(s.id) ? tr("ctx.enable") : tr("ctx.disable");
  // "Buka di panel kanan" only makes sense for a service that
  // can actually open and is not already one of the two panes,
  // and only while the split gate passes (the button that
  // reveals the feature is hidden otherwise). With split
  // already on, choosing it for another service REPLACES the
  // current companion (v0.9.1) — the click handler below goes
  // through setCompanion, which swaps the right pane without
  // closing the old companion's webview.
  el("ctxSplit").hidden = !splitGateOk || disabled.has(s.id) || s.id === activeId || (splitOn && isServiceInAnyVisibleSlot(s.id));
  el("ctxAdblock").hidden = !isYouTubeService(s);
  await openPanel(ctxPanel);
  el("ctxPin").focus();
}

// Unread badge pop (v0.8.6): a CSS transition, not a keyframe, so
// a burst of count changes retargets mid-flight instead of
// restarting. The class is added, held briefly, then removed; a
// repeat pop restarts from the current scale via a forced reflow.
function popBadge(bd) {
  bd.classList.remove("pop");
  void bd.offsetWidth;
  bd.classList.add("pop");
  clearTimeout(bd._popTimer);
  bd._popTimer = setTimeout(() => bd.classList.remove("pop"), 180);
}

// Local badge update for one service tile (v0.8.6): an unread
// change touches only that tile's badge instead of re-rendering
// the whole sidebar. Falls back to a full render if the tile is
// not in the DOM (cannot happen in practice: counts only arrive
// for services, and every service renders a tile).
function updateBadge(id, popped) {
  const btn = nav.querySelector('.svc[data-svc="' + id + '"]');
  if (!btn) { render(); return; }
  let bd = btn.querySelector(".badge");
  // Mode Senyap (v0.13.0): hidden while silence is effective
  // (the count in the unread map is untouched).
  const n = muteOnNow() ? 0 : (unread.get(id) || 0);
  if (!n || disabled.has(id)) {
    if (bd) bd.remove();
    return;
  }
  if (!bd) {
    bd = document.createElement("span");
    bd.className = "badge";
    btn.appendChild(bd);
  }
  bd.textContent = n > 99 ? "99+" : String(n);
  if (popped) popBadge(bd);
  if (id === popId) popId = null;
}

function render() {
  document.body.classList.toggle("showNames", showNames);
  // Keep the rail's scroll position across the rebuild below:
  // innerHTML wipes the scroll offset, and without this a user
  // scrolled to the bottom is yanked back to the top on every
  // switch, rename or group move.
  const savedScrollTop = nav.scrollTop;
  nav.innerHTML = "";
  let prevGroup = null;
  for (const s of services) {
    // Group separator: a hairline between two neighbours whose
    // groups differ (when at least one of them is grouped). The
    // divider that introduces a named group carries the group:
    // right-clicking it offers "Mulai kelompok".
    const g = groupOf(s);
    if (prevGroup !== null && g !== prevGroup && (g || prevGroup)) {
      const sep = document.createElement("div");
      sep.className = "svcSep";
      if (g) {
        sep.dataset.group = g;
        sep.title = tr("svc.groupTitle", { name: g });
        sep.setAttribute("aria-label", sep.title);
        sep.addEventListener("contextmenu", (e) => {
          e.preventDefault();
          openGroupPanel(g);
        });
        // Keyboard alternative to the right-click above: the
        // separator is focusable and Enter/Space (or the context
        // menu keys) opens the same group panel.
        sep.tabIndex = 0;
        sep.setAttribute("role", "button");
        sep.addEventListener("keydown", (e) => {
          if (e.key === "Enter" || e.key === " " || e.key === "ContextMenu" || (e.shiftKey && e.key === "F10")) {
            e.preventDefault();
            openGroupPanel(g);
          }
        });
      }
      nav.appendChild(sep);
    }
    prevGroup = g;
    const b = document.createElement("button");
    b.className = "svc" + (s.id === activeId ? " active" : "") + (disabled.has(s.id) ? " disabled" : "");
    b.dataset.svc = s.id;
    b.title = s.name + (pinned.has(s.id) ? tr("svc.pinnedSuffix") : "") + (disabled.has(s.id) ? tr("svc.disabledSuffix") : "");
    b.setAttribute("aria-label", b.title);
    if (s.img) {
      const im = document.createElement("img");
      im.className = "svcImg"; im.src = s.img; im.alt = "";
      const f = imgFilter(s); if (f) im.style.filter = f;
      // A remote favicon URL can fail to load (offline, site gone):
      // fall back to the text/brand icon instead of a broken image.
      im.onerror = () => {
        im.replaceWith(iconVisual(s, svcGlyphPx()));
        if (s.color) b.style.background = s.color;
      };
      b.appendChild(im);
    } else {
      b.appendChild(iconVisual(s, svcGlyphPx()));
      if (s.color) b.style.background = s.color;
    }
    if (pinned.has(s.id)) {
      const p = document.createElement("span"); p.className = "pin"; b.appendChild(p);
    }
    if (showNames) {
      const nm = document.createElement("span");
      nm.className = "svcName";
      nm.textContent = s.name;
      nm.title = s.name;
      nm.dir = "auto";
      b.appendChild(nm);
    }
    const n = unread.get(s.id);
    if (n && !disabled.has(s.id) && !muteOnNow()) {
      const bd = document.createElement("span");
      bd.className = "badge";
      bd.textContent = n > 99 ? "99+" : String(n);
      b.appendChild(bd);
      if (s.id === popId) popBadge(bd);
    }
    b.addEventListener("click", async (e) => {
      if (disabled.has(s.id)) {
        // Disabled services cannot be opened; a click opens the menu
        // where "Aktifkan lagi" lives, so the way back is one click away.
        await openCtx(s);
        return;
      }
      switchTo(s);
    });
    b.addEventListener("contextmenu", async (e) => {
      e.preventDefault();
      await openCtx(s);
    });
    b.addEventListener("keydown", async (e) => {
      if (e.key === "ContextMenu" || (e.shiftKey && e.key === "F10")) {
        e.preventDefault();
        await openCtx(s);
      }
    });
    nav.appendChild(b);
  }
  popId = null;
  // Restore the scroll position saved above, before the pill
  // measures the active tile (its rect depends on the scroll).
  nav.scrollTop = savedScrollTop;
  positionPill(false);
  refreshNotifBtn();
  refreshSplitBtn();
  splitSlotRenderKeys.fill(null);
  layoutSplitChrome();
  updateSvcFades();
}

// Discord-style active indicator: a small accent pill at the left
// edge of the rail that slides to the active service icon.
const pillEl = el("activePill");
let pillShown = false;
function positionPill(instant) {
  const active = nav.querySelector(".svc.active");
  if (!active) { pillEl.hidden = true; pillShown = false; return; }
  const sb = el("sidebar").getBoundingClientRect();
  const r = active.getBoundingClientRect();
  const y = r.top - sb.top + (r.height - 24) / 2;
  pillEl.hidden = false;
  if (instant || !pillShown) {
    pillEl.style.transition = "none";
    pillEl.style.transform = "translateY(" + y + "px)";
    pillEl.getBoundingClientRect();
    pillEl.style.transition = "";
  } else {
    pillEl.style.transform = "translateY(" + y + "px)";
  }
  pillShown = true;
}
// Sidebar scroll cue (v0.17.3, Opsi B): a fade at the bottom of the
// rail while more services sit below the fold, and at the top once
// scrolled down. The fades are pointer-events:none, so tiles stay
// clickable through them. The 1px slack absorbs sub-pixel rounding.
function updateSvcFades() {
  const canScroll = nav.scrollHeight > nav.clientHeight + 1;
  svcFadeTop.hidden = !canScroll || nav.scrollTop <= 1;
  svcFadeBottom.hidden = !canScroll || nav.scrollTop + nav.clientHeight >= nav.scrollHeight - 1;
}
nav.addEventListener("scroll", () => { positionPill(true); updateSvcFades(); });
window.addEventListener("resize", () => { positionPill(true); updateSvcFades(); });

// Session usage order for the command palette's "Terakhir
// dipakai" (v0.16.0): service ids, most recent first, kept
// in memory only — the persisted sodium.lastActive written
// alongside every call below seeds it across restarts (the
// boot restore switches to that service first).
let recentUse = [];
function noteRecentUse(id) {
  recentUse = [id, ...recentUse.filter(x => x !== id)].slice(0, 12);
}

// Switch attempt counter: every switchTo call takes the next
// number, and a failed attempt only surfaces the welcome
// screen + error when its number is still the newest — a
// slow failure from an earlier tap must not cover the service
// the user has already moved on to (the visible half of the
// lifecycle race the Rust mutex now prevents at the source).
let switchSeq = 0;

// Keep the active tile visible in the rail (v0.17.3): switching
// from the keyboard, the palette or a group to a service below
// the fold scrolls the rail to it. Instant (behavior "auto"),
// so reduced-motion stays safe; "nearest" only scrolls when
// the tile is actually out of view.
function scrollActiveTileIntoView() {
  const active = nav.querySelector(".svc.active");
  if (active) active.scrollIntoView({ block: "nearest", behavior: "auto" });
}

async function switchTo(s) {
  const mySwitch = ++switchSeq;
  if (disabled.has(s.id)) return;
  if (linkPopupOpen) await closeLinkPopup();
  // Switching away would close the panels: a dirty edit draft
  // asks first instead of being discarded silently.
  if (editIsDirty()) { confirmDiscardEdit(() => switchTo(s)); return; }
  if (allPanels.some(p => !p.hidden)) await closePanels();
  // Split view: "switching" to the service that is currently
  // the companion swaps the two panes instead of switching —
  // the companion becomes the main service and the main becomes
  // the companion. Both webviews already exist, so this goes
  // through split_swap, never switch_service (which would park
  // the old main and collapse the pair onto one service).
  const swapSlot = splitOn && activeId && s.id !== activeId ? findServiceSlot(s.id) : 0;
  if (swapSlot > 0) {
    const prevMainId = activeId;
    try { await invoke("split_swap_slot", { slot: swapSlot }); } catch { return; }
    splitPicking[swapSlot - 1] = false;
    splitSlots[swapSlot - 1] = { kind: "service", id: prevMainId };
    splitSlotRenderKeys[swapSlot - 1] = null;
    saveSplitPrefs();
    activeId = s.id;
    focusedServiceId = s.id;
    localStorage.setItem("sodium.lastActive", s.id); scheduleConfigSave();
    noteRecentUse(s.id);
    el("activeName").textContent = s.name;
    render();
    scrollActiveTileIntoView(); positionPill(true);
    showZoom();
    return;
  }
  activeId = s.id; focusedServiceId = s.id; render();
  scrollActiveTileIntoView(); positionPill(true);
  localStorage.setItem("sodium.lastActive", s.id); scheduleConfigSave();
  noteRecentUse(s.id);
  el("activeName").textContent = s.name;
  el("welcome").style.display = "none";
  let openedOk = false;
  try {
    // Push this service's own zoom first: Rust stores it and applies it
    // when the webview is created (or right away if it already exists).
    await invoke("set_service_zoom", { id: s.id, scale: zoomFor(s.id) });
    await invoke("switch_service", { id: s.id, url: s.url });
    showZoom();
    const alive = await invoke("alive_services");
    el("ramNote").textContent = "";
    el("ramNote").classList.remove("error");
    console.log("Ludiem alive webviews:", alive);
    openedOk = true;
  } catch (err) {
    if (mySwitch === switchSeq) {
      el("welcome").style.display = "";
      el("ramNote").textContent = tr("welcome.openFail", { name: s.name, err });
      el("ramNote").classList.add("error");
    }
  }
  // First-open permission ask (v0.8.8): a service that has never
  // been asked gets the one-time dialog now that it is open. This
  // also covers every pre-v0.8.8 service on its first open after
  // the update — none of them carries permAsked yet.
  if (openedOk && !s.permAsked) openPermDialog(s);
}

// Service picker (first run + "+" button)
const grid = el("pickerGrid");
const searchInput = el("pickerSearch");

// How many instances of a catalog service already exist (the first
// add, plus numbered copies for other accounts).
function instanceCount(cat) {
  return services.filter(s =>
    (cat.slug && s.brand === cat.slug) || hostOf(s.url) === hostOf(cat.url)
  ).length;
}

// Add one instance of a catalog service. The first keeps the catalog
// id and name; further instances (another account) get the smallest
// free number in the NAME: "WhatsApp 2", "WhatsApp 3", ... The id of
// a further instance is minted random (v0.16.6): numbering it from
// the name let a renamed-away "WhatsApp 2" hand its id to the next
// add, producing a duplicate. Each instance is its own service with
// its own empty profile folder, so logins never mix.
function addCatalogService(cat) {
  let id = cat.id;
  let name = cat.name;
  if (instanceCount(cat) > 0) {
    let n = 2;
    while (services.some(s => s.name === cat.name + " " + n)) n++;
    id = mintServiceId(cat.id + "-", new Set(services.map(s => s.id)));
    name = cat.name + " " + n;
  }
  const svc = { id, name, url: cat.url, icon: cat.name.slice(0, 2), color: cat.color, iconColor: "#ffffff" };
  if (cat.slug) svc.brand = cat.slug;
  if (cat.glyph) svc.glyph = cat.glyph;
  services.push(svc);
  store.save(services);
  render();
  markOnboarded();
  return instanceCount(cat);
}

function catalogAddedName(catName, count) {
  return count > 1 ? catName + " " + count : catName;
}

function renderPicker() {
  const q = searchInput.value.trim().toLowerCase();
  grid.innerHTML = "";
  for (const cat of CATALOG) {
    if (q && !cat.name.toLowerCase().includes(q)) continue;
    const t = document.createElement("button");
    t.type = "button";
    t.className = "tile";
    t.title = tr("picker.clickToAdd", { name: cat.name });
    const ic = document.createElement("span");
    ic.className = "tileIcon"; ic.style.background = cat.color;
    ic.appendChild(iconVisual({ brand: cat.slug, glyph: cat.glyph, icon: cat.name.slice(0, 2), name: cat.name, iconColor: "#ffffff" }, 28));
    const nm = document.createElement("span");
    nm.className = "tileName"; nm.textContent = cat.name;
    t.append(ic, nm);
    const badge = document.createElement("span");
    badge.className = "tileBadge";
    const n0 = instanceCount(cat);
    badge.textContent = n0 ? "\u00d7" + n0 : "";
    badge.hidden = !n0;
    t.appendChild(badge);
    // Click = add right away; there is no select-then-confirm step.
    // Only this tile's badge is updated, the grid is not re-rendered,
    // so the panel stays open and the click target stays attached.
    t.addEventListener("click", () => {
      const n = addCatalogService(cat);
      badge.textContent = "\u00d7" + n;
      badge.hidden = false;
      // S16 (v0.17.2): say what was added — the panel stays
      // open for adding more, but the click is no longer silent.
      showToast(tr("picker.addedToast", { name: catalogAddedName(cat.name, n) }));
    });
    grid.appendChild(t);
  }
  if (!grid.children.length) {
    const d = document.createElement("div");
    d.className = "pickerEmpty";
    d.textContent = tr("picker.noMatch", { q: searchInput.value.trim() });
    grid.appendChild(d);
  }
}

function markOnboarded() { localStorage.setItem("sodium.onboarded", "1"); scheduleConfigSave(); }

async function openPicker() {
  searchInput.value = "";
  el("pickerSkip").textContent = localStorage.getItem("sodium.onboarded") ? tr("picker.close") : tr("picker.skip");
  renderPicker();
  await openPanel(pickerPanel);
  searchInput.focus();
}

// Right-click menu actions: pin, disable, and the door to the
// Kelola panel.
el("ctxPin").addEventListener("click", async () => {
  if (!ctxService) return;
  togglePin(ctxService);
  await closePanels();
});
el("ctxSplit").addEventListener("click", async () => {
  if (!ctxService) return;
  const s = ctxService;
  await closePanels();
  await openServiceInSplit(s);
});
el("ctxDisable").addEventListener("click", async () => {
  if (!ctxService) return;
  await setServiceDisabled(ctxService, !disabled.has(ctxService.id));
  await closePanels();
});
el("ctxManage").addEventListener("click", async () => {
  await openManage();
});
el("ctxAdblock").addEventListener("click", async () => {
  await openSettings("adblock");
});

el("addBtn").addEventListener("click", openPicker);
searchInput.addEventListener("input", renderPicker);
el("pickerSkip").addEventListener("click", async () => { markOnboarded(); await closePanels(); });

// Custom-service icon choice: a glyph from the generic set, or an
// uploaded image; with neither, the service starts with its name's
// initials and (as before) a best-effort favicon fetch after adding.
let customImg = null;
let customGlyph = null;
function clearCustomImg() {
  customImg = null;
  el("cIconPreview").hidden = true;
  el("cIconPreview").removeAttribute("src");
}
function paintCustomGlyphs() {
  const box = el("customGlyphs");
  box.innerHTML = "";
  for (const key of Object.keys(GLYPHS)) {
    const b = document.createElement("button");
    b.type = "button";
    b.className = "glyphBtn" + (key === customGlyph ? " sel" : "");
    b.title = glyphLabel(key);
    b.setAttribute("aria-label", b.title);
    b.innerHTML = glyphSvg(key, 20, "currentColor");
    b.addEventListener("click", () => {
      customGlyph = customGlyph === key ? null : key;
      if (customGlyph) clearCustomImg();
      paintCustomGlyphs();
    });
    box.appendChild(b);
  }
}
paintCustomGlyphs();
el("cUploadBtn").addEventListener("click", () => el("cIconFile").click());
el("cIconPreview").addEventListener("click", clearCustomImg);
// The preview image is a click target (click = discard the image),
// so it needs a keyboard path too: it carries tabindex/role in the
// markup, and Enter/Space do what a click does.
el("cIconPreview").addEventListener("keydown", (e) => {
  if (e.key === "Enter" || e.key === " ") {
    e.preventDefault();
    clearCustomImg();
  }
});
el("cIconFile").addEventListener("change", async (e) => {
  const f = e.target.files[0];
  e.target.value = "";
  if (!f) return;
  try {
    customImg = await processIconFile(f);
    customGlyph = null;
    paintCustomGlyphs();
    el("cIconPreview").src = customImg;
    el("cIconPreview").hidden = false;
  } catch { /* unreadable file: keep the glyph / initials icon */ }
});
el("cName").addEventListener("input", () => { el("customErr").hidden = true; });
el("cUrl").addEventListener("input", () => { el("customErr").hidden = true; });
el("customAdd").addEventListener("click", async () => {
  const name = el("cName").value.trim();
  const rawUrl = el("cUrl").value.trim();
  // Empty name/URL used to stop silently; say what is missing,
  // inline, and focus the first invalid field.
  const cerr = el("customErr");
  if (!name) { cerr.textContent = tr("valid.nameRequired"); cerr.hidden = false; el("cName").focus(); return; }
  if (!rawUrl) { cerr.textContent = tr("valid.urlRequired"); cerr.hidden = false; el("cUrl").focus(); return; }
  const checked = validateServiceUrl(rawUrl);
  if (!checked.ok) { cerr.textContent = checked.error; cerr.hidden = false; el("cUrl").focus(); return; }
  cerr.hidden = true;
  const url = checked.url;
  const dup = serviceUrlInUse(checked.key, null);
  if (dup) {
    // Same URL, new service: usually a second account (fine),
    // sometimes a typo (not fine) — ask once, then proceed.
    openConfirm({
      title: tr("dupUrl.title"),
      body: tr("dupUrl.addBody", { name: dup.name }),
      okLabel: tr("dupUrl.addOk"),
      returnTo: pickerPanel,
      onOk: async () => { await addCustomService(name, url); },
    });
    return;
  }
  await addCustomService(name, url);
});
async function addCustomService(name, url) {
  const id = mintServiceId(slugPrefix(name) + "-", new Set(services.map(s => s.id)));
  const svc = { id, name, url, icon: name.slice(0, 2) };
  if (customGlyph) svc.glyph = customGlyph;
  if (customImg) svc.img = customImg;
  services.push(svc);
  if (!customImg) fetchFaviconFor(svc);
  store.save(services); render();
  el("cName").value = ""; el("cUrl").value = "";
  customGlyph = null;
  paintCustomGlyphs();
  clearCustomImg();
  markOnboarded();
  await closePanels();
}

// Favicons for custom services, best effort in order: Google,
// DuckDuckGo, the site's own /favicon.ico. CORS-readable results
// are stored as data URLs (work offline); runs once, kept in svc.img.
function faviconSources(host) {
  return [
    "https://www.google.com/s2/favicons?domain=" + host + "&sz=128",
    "https://icons.duckduckgo.com/ip3/" + host + ".ico",
    "https://" + host + "/favicon.ico",
  ];
}
function faviconAsDataUrl(url) {
  return new Promise((resolve) => {
    const img = new Image();
    img.crossOrigin = "anonymous";
    const to = setTimeout(() => resolve(null), 6000);
    img.onload = () => {
      clearTimeout(to);
      try {
        const w = Math.min(64, img.naturalWidth || 64);
        const h = Math.min(64, img.naturalHeight || 64);
        const c = document.createElement("canvas");
        c.width = w; c.height = h;
        c.getContext("2d").drawImage(img, 0, 0, w, h);
        resolve(c.toDataURL("image/png"));
      } catch { resolve(null); }
    };
    img.onerror = () => { clearTimeout(to); resolve(null); };
    img.src = url;
  });
}
async function fetchFaviconFor(s) {
  if (s.img || s.brand) return;
  const host = hostOf(s.url);
  if (!host) return;
  for (const u of faviconSources(host)) {
    const d = await faviconAsDataUrl(u);
    if (d) { s.img = d; s.favicon = true; store.save(services); render(); return; }
  }
  s.img = faviconSources(host)[0];
  s.favicon = true;
  store.save(services); render();
}

// Service actions, shared by the right-click menu (quick actions) and
// the Kelola layanan panel (full management, v0.4.0).
function togglePin(s) {
  const nowPinned = !pinned.has(s.id);
  if (nowPinned) pinned.add(s.id); else pinned.delete(s.id);
  store.savePinned(pinned);
  invoke("set_pinned", { id: s.id, pinned: nowPinned });
  render();
}

// Disable = destroy the webview completely (RAM freed, nothing runs),
// but keep the profile folder: cookies/session survive on disk, so
// re-enabling never asks for a new login. That is why this uses
// close_webview, NOT close_service — close_service deletes the profile
// folder (the v0.8.7 bug: disabling WhatsApp wiped its login, so it
// asked for a QR scan again on re-enable).
async function setServiceDisabled(s, off) {
  const id = s.id;
  if (!off) {
    disabled.delete(id);
  } else {
    // Split view edge cases (v0.9.0): disabling the companion
    // empties its slot (the picker returns if split is still
    // on); disabling the main service collapses split entirely
    // (the companion is parked by split_exit, never closed).
    const disSlot = splitOn ? findServiceSlot(id) : 0;
    if (disSlot > 0) await clearSlot(disSlot);
    else if (splitOn && activeId === id) await exitSplit();
    disabled.add(id);
    await invoke("close_webview", { id });
    if (activeId === id) {
      activeId = null;
      if (localStorage.getItem("sodium.lastActive") === id) localStorage.removeItem("sodium.lastActive"); scheduleConfigSave();
      el("activeName").textContent = "Ludiem";
      el("welcome").style.display = "";
      showZoom();
    }
  }
  store.saveDisabled(disabled);
  render();
}

// Duplicate with a fresh, empty profile: same URL, icon and colours,
// next free number in the name ("WhatsApp 2", "WhatsApp 3", ...). No
// session or cookie is copied, so the copy is a clean sign-in for a
// different account. Pin and disabled state are per-service and are
// not inherited: the new id is in neither set. The copy is inserted
// right under the source, so its group stays one block.
function duplicateService(srcSvc) {
  const base = srcSvc.name.replace(/\s+\d+$/, "");
  let n = 2;
  while (services.some(s => s.name === base + " " + n)) n++;
  const copy = { ...srcSvc, id: mintServiceId(srcSvc.id.slice(0, 55) + "-d", new Set(services.map(s => s.id))), name: base + " " + n };
  // The copy is a fresh service: it has not been asked about
  // permissions yet, so the first-open dialog appears for it too
  // (its inherited notif/media values become the dialog's initial
  // choices).
  delete copy.permAsked;
  // The copy goes right under the source, so the group stays one
  // block (v0.17.1: push to the end used to split the group in two).
  const idx = services.indexOf(srcSvc);
  services.splice(idx === -1 ? services.length : idx + 1, 0, copy);
  store.save(services);
  pushNotifPolicy(copy);
  pushMediaPolicy(copy);
  render();
  return copy;
}

// Delete removes the service from the list; its profile folder stays
// on disk either way, so re-adding it later restores the login.
// (close_webview, not close_service: the latter deletes the profile —
// see the v0.8.7 note in setServiceDisabled.)
async function deleteService(id) {
  // Same split edge cases as disabling: a deleted companion
  // empties the slot; a deleted main service collapses split.
  const delSlot = splitOn ? findServiceSlot(id) : 0;
  if (delSlot > 0) await clearSlot(delSlot);
  else if (splitOn && activeId === id) await exitSplit();
  services = services.filter(x => x.id !== id);
  store.save(services);
  if (pinned.has(id)) { pinned.delete(id); store.savePinned(pinned); invoke("set_pinned", { id, pinned: false }); }
  if (disabled.has(id)) { disabled.delete(id); store.saveDisabled(disabled); }
  if (activeId === id) {
    activeId = null;
    el("activeName").textContent = "Ludiem";
    el("welcome").style.display = "";
  }
  if (localStorage.getItem("sodium.lastActive") === id) localStorage.removeItem("sodium.lastActive"); scheduleConfigSave();
  await invoke("close_webview", { id });
  render();
}

// ------------------------------------------------------------------
// Edit dialog (v0.8.0): one centred dialog per service, in the spirit
// of Firefox/Zen container settings — name, URL, group, the icon
// editor, tile/logo colours, pin & disable switches, duplicate.
// The old standalone icon panel is gone: icon editing lives here.
//
// The icon editor works on a draft (mode + glyph + text + image +
// hue + colours) with a live preview; nothing lands until Simpan.
// Modes: "brand" (catalog logo), "glyph" (generic SVG), "text"
// (1-2 initials), "image" (uploaded image / favicon, with a hue
// slider). Saving a non-brand mode clears the fields it overrides,
// so an explicit user choice always wins over the brand logo.
const COLOR_SWATCHES = ["#ffffff", "#e8eaf0", "#9aa3b5", "#14161a", "#f5c518", "#1faa55", "#229ed9", "#1877f2", "#5865f2", "#c13584", "#e60023", "#ee4d2d", "#ff4500", "#42b549", "#611f69", "#b20710"];
let editId = null;
let editDraft = null;
// Snapshot of the whole edit form (fields + icon draft) taken
// when the dialog opens. Implicit dismissals — outside click,
// Escape, switching service — compare against it and ask before
// discarding unsaved changes; the explicit Batal button and a
// successful Simpan never ask.
let editSnapshot = null;
function editFormState() {
  if (!editDraft) return "";
  return JSON.stringify({
    name: el("editName").value,
    url: el("editUrl").value,
    group: el("editGroup").value,
    pin: el("editPin").checked,
    disabled: el("editDisabled").checked,
    notif: el("editNotif").value,
    media: el("editMedia").value,
    draft: editDraft,
  });
}
function editIsDirty() {
  return !!(editId && editDraft && editSnapshot !== null && editFormState() !== editSnapshot);
}

function catalogFor(s) {
  return CATALOG.find(c => hostOf(c.url) === hostOf(s.url)) || null;
}

function refreshGroupDatalist() {
  const dl = el("groupNames");
  dl.innerHTML = "";
  // The persistent group list (which already unions in every
  // service-derived group) plus any straggler, sorted.
  const all = [...groups];
  for (const s of services) {
    const g = groupOf(s);
    if (g && !all.some(x => sameGroupName(x, g))) all.push(g);
  }
  for (const g of all.sort()) {
    const o = document.createElement("option");
    o.value = g;
    dl.appendChild(o);
  }
}

async function openEditDialog(s, opts) {
  // keepDraft (T4): returning from Settings via the Adblock
  // door reopens the dialog with the unsaved draft intact —
  // the form fields still hold the user's edits (the panel was
  // only hidden, never rebuilt) and editDraft/editSnapshot are
  // untouched. Rebuilding here would silently throw the draft
  // away; retaking the snapshot would mark the dirty draft
  // clean, so both are skipped in this mode.
  const keep = !!(opts && opts.keepDraft && editId === s.id && editDraft && editSnapshot !== null);
  if (!keep) {
    editId = s.id;
    editDraft = {
      mode: s.img ? "image" : (s.glyph ? "glyph" : (s.brand ? "brand" : "text")),
      glyph: s.glyph || "bag",
      text: (s.icon && !/[^\x00-\x7F]/.test(s.icon)) ? s.icon : s.name.slice(0, 2),
      img: s.img || null,
      favicon: !!s.favicon,
      hue: s.hue || 0,
      color: s.color || "#262a33",
      iconColor: s.iconColor || "#ffffff",
    };
    el("editName").value = s.name;
    el("editUrl").value = s.url;
    el("editGroup").value = s.group || "";
    el("editPin").checked = pinned.has(s.id);
    el("editDisabled").checked = disabled.has(s.id);
    el("editNotif").value = notifModeOf(s);
    el("editMedia").value = mediaModeOf(s);
    el("editIconMsg").textContent = "";
    el("editErr").hidden = true;
  }
  el("editAdblockBtn").hidden = !isYouTubeService(s);
  refreshGroupDatalist();
  paintEditWarn();
  paintEditIcon();
  await openPanel(editPanel);
  if (!keep) editSnapshot = editFormState();
}

function paintEditWarn() {
  const s = services.find(x => x.id === editId);
  const warn = el("editWarn");
  if (!s) { warn.hidden = true; return; }
  const oldHost = hostOf(s.url);
  const nh = hostOf(el("editUrl").value.trim());
  warn.hidden = !(nh && oldHost && nh !== oldHost);
  if (!warn.hidden) {
    warn.textContent = tr("edit.hostChanged", { oldHost, newHost: nh });
  }
}
el("editUrl").addEventListener("input", paintEditWarn);
el("editName").addEventListener("input", paintEditIcon);
el("editGroup").addEventListener("input", () => upperGroupInput(el("editGroup")));
el("editIconText").addEventListener("input", () => {
  if (!editDraft) return;
  editDraft.text = el("editIconText").value;
  paintEditPreview();
});

function paintSwatches(container, key) {
  container.innerHTML = "";
  for (const c of COLOR_SWATCHES) {
    const b = document.createElement("button");
    b.type = "button";
    b.className = "swatch" + (editDraft[key].toLowerCase() === c ? " sel" : "");
    // R30: the selected swatch must be announced, not just tinted.
    b.setAttribute("aria-pressed", editDraft[key].toLowerCase() === c ? "true" : "false");
    b.style.background = c;
    b.title = c;
    b.setAttribute("aria-label", tr("edit.colorAria", { color: c }));
    b.addEventListener("click", () => { editDraft[key] = c; paintEditIcon(); });
    container.appendChild(b);
  }
}

function paintGlyphGrid(container, selected, onPick) {
  container.innerHTML = "";
  for (const key of Object.keys(GLYPHS)) {
    const b = document.createElement("button");
    b.type = "button";
    b.className = "glyphBtn" + (key === selected ? " sel" : "");
    // R30: the selected glyph must be announced, not just tinted.
    b.setAttribute("aria-pressed", key === selected ? "true" : "false");
    b.title = glyphLabel(key);
    b.setAttribute("aria-label", b.title);
    b.innerHTML = glyphSvg(key, 20, "currentColor");
    b.addEventListener("click", () => onPick(key));
    container.appendChild(b);
  }
}

// The service object the draft would produce, for the live preview.
function draftVisual() {
  const s = services.find(x => x.id === editId);
  const cat = s ? catalogFor(s) : null;
  return {
    brand: editDraft.mode === "brand" ? ((s && s.brand) || (cat && cat.slug) || null) : null,
    glyph: editDraft.mode === "glyph" ? editDraft.glyph : null,
    icon: editDraft.text || ((s && s.name) || "?").slice(0, 2),
    name: (s && s.name) || "",
    iconColor: editDraft.iconColor,
  };
}

function paintEditPreview() {
  if (!editDraft) return;
  const pv = el("editPreview");
  pv.innerHTML = "";
  pv.style.background = editDraft.color;
  if (editDraft.mode === "image" && editDraft.img) {
    const im = document.createElement("img");
    im.className = "svcImg"; im.src = editDraft.img; im.alt = "";
    const f = imgFilter(editDraft); if (f) im.style.filter = f;
    pv.appendChild(im);
  } else {
    pv.appendChild(iconVisual(draftVisual(), 28));
  }
}

function paintEditIcon() {
  const s = services.find(x => x.id === editId);
  if (!s || !editDraft) return;
  const cat = catalogFor(s);
  el("modeBrand").hidden = !(s.brand || (cat && cat.slug));
  el("modeImage").hidden = !editDraft.img;
  for (const b of el("editModes").querySelectorAll("button")) {
    b.classList.toggle("sel", b.dataset.mode === editDraft.mode);
    // R30: the active icon mode must be announced, not just tinted.
    b.setAttribute("aria-pressed", b.dataset.mode === editDraft.mode ? "true" : "false");
  }
  el("glyphGrid").hidden = editDraft.mode !== "glyph";
  if (editDraft.mode === "glyph") {
    paintGlyphGrid(el("glyphGrid"), editDraft.glyph, (k) => { editDraft.glyph = k; paintEditIcon(); });
  }
  el("editIconText").hidden = editDraft.mode !== "text";
  if (document.activeElement !== el("editIconText")) el("editIconText").value = editDraft.text;
  const hasImg = !!editDraft.img;
  const imgActive = hasImg && editDraft.mode === "image";
  el("editImgPreview").hidden = !hasImg;
  if (hasImg) {
    el("editImgPreview").src = editDraft.img;
    el("editImgPreview").style.filter = imgActive ? imgFilter(editDraft) : "";
  }
  el("editRemoveImg").hidden = !hasImg;
  el("hueRow").hidden = !imgActive;
  if (imgActive) {
    el("hueRange").value = String(editDraft.hue);
    el("hueVal").textContent = String(editDraft.hue);
  }
  // An uploaded image covers the whole tile, so a logo colour
  // cannot apply to it: that row is hidden while an image is used.
  el("editLogoColorRow").hidden = imgActive;
  paintSwatches(el("editTilePalette"), "color");
  paintSwatches(el("editLogoPalette"), "iconColor");
  paintEditPreview();
}

for (const b of el("editModes").querySelectorAll("button")) {
  b.addEventListener("click", () => {
    if (!editDraft) return;
    editDraft.mode = b.dataset.mode;
    paintEditIcon();
  });
}
el("editUploadBtn").addEventListener("click", () => el("editIconFile").click());
el("editIconFile").addEventListener("change", async (e) => {
  const f = e.target.files[0];
  e.target.value = "";
  if (!f || !editDraft) return;
  try {
    // Draft only: the image lands when Simpan is clicked.
    editDraft.img = await processIconFile(f);
    editDraft.favicon = false;
    editDraft.mode = "image";
    el("editIconMsg").textContent = "";
    paintEditIcon();
  } catch (err) {
    el("editIconMsg").textContent = String(err && err.message || err);
  }
});
el("editRemoveImg").addEventListener("click", () => {
  if (!editDraft) return;
  editDraft.img = null;
  editDraft.favicon = false;
  editDraft.hue = 0;
  if (editDraft.mode === "image") {
    const s = services.find(x => x.id === editId);
    const cat = s ? catalogFor(s) : null;
    editDraft.mode = (s && s.brand) || (cat && cat.slug) ? "brand" : "glyph";
  }
  paintEditIcon();
});
el("hueRange").addEventListener("input", () => {
  if (!editDraft) return;
  editDraft.hue = Number(el("hueRange").value) || 0;
  el("hueVal").textContent = String(editDraft.hue);
  paintEditPreview();
  if (editDraft.img) el("editImgPreview").style.filter = imgFilter(editDraft);
});
el("hueReset").addEventListener("click", () => {
  if (!editDraft) return;
  editDraft.hue = 0;
  paintEditIcon();
});
el("editAdblockBtn").addEventListener("click", async () => {
  if (editId) await openSettings("adblock", { returnEditId: editId });
});
el("editDuplicate").addEventListener("click", async () => {
  const s = services.find(x => x.id === editId);
  if (!s) return;
  // S24: duplicating throws the draft away, like Batal — ask
  // first when there is one (confirmDiscardEdit names the
  // service, as it does for Batal).
  if (editIsDirty()) {
    confirmDiscardEdit(async () => { duplicateService(s); await openManage(); });
    return;
  }
  editId = null; editDraft = null; editSnapshot = null;
  duplicateService(s);
  await openManage();
});
el("editCancel").addEventListener("click", async () => {
  // The explicit Batal button used to throw the draft away
  // without asking, while the implicit ways out (Esc, outside
  // click, switching service) all ask first (T3). Ask here too.
  if (editIsDirty()) { confirmDiscardEdit(() => openManage()); return; }
  editId = null; editDraft = null; editSnapshot = null;
  await openManage();
});
el("editName").addEventListener("input", () => { el("editErr").hidden = true; });
el("editUrl").addEventListener("input", () => { el("editErr").hidden = true; });
el("editSave").addEventListener("click", async () => {
  const s = services.find(x => x.id === editId);
  if (!s || !editDraft) return;
  const name = el("editName").value.trim();
  const rawUrl = el("editUrl").value.trim();
  // Empty name/URL used to stop silently; say what is missing,
  // inline, and focus the first invalid field.
  const eerr = el("editErr");
  if (!name) { eerr.textContent = tr("valid.nameRequired"); eerr.hidden = false; el("editName").focus(); return; }
  if (!rawUrl) { eerr.textContent = tr("valid.urlRequired"); eerr.hidden = false; el("editUrl").focus(); return; }
  const checked = validateServiceUrl(rawUrl);
  if (!checked.ok) { eerr.textContent = checked.error; eerr.hidden = false; el("editUrl").focus(); return; }
  eerr.hidden = true;
  const url = checked.url;
  const dup = serviceUrlInUse(checked.key, s.id);
  if (dup) {
    openConfirm({
      title: tr("dupUrl.title"),
      body: tr("dupUrl.saveBody", { existing: dup.name, name }),
      okLabel: tr("dupUrl.saveOk"),
      returnTo: editPanel,
      onOk: async () => { await saveEditService(s, name, url); },
    });
    return;
  }
  await saveEditService(s, name, url);
});
async function saveEditService(s, name, url) {
  const urlChanged = url !== s.url;
  const wasDisabled = disabled.has(s.id);
  const wantDisabled = el("editDisabled").checked;
  const wantPin = el("editPin").checked;

  s.name = name;
  const grp = normalizeGroupName(el("editGroup").value);
  if (grp) s.group = grp; else delete s.group;
  // A group name typed here joins the persistent group list
  // (v0.8.8), so the group survives even its last service leaving.
  if (grp && !groups.some(g => sameGroupName(g, grp))) {
    groups.push(grp);
    saveGroups();
  }
  // Notification mode: only non-default values are stored, like
  // the group above; "allow" is the absence of the field.
  const wantNotif = el("editNotif").value;
  if (wantNotif === "default" || wantNotif === "deny") s.notif = wantNotif; else delete s.notif;
  // Microphone/camera mode: same storage semantics as notif.
  const wantMedia = el("editMedia").value;
  if (wantMedia === "default" || wantMedia === "deny") s.media = wantMedia; else delete s.media;

  // Icon draft: the chosen mode clears whatever it overrides, so
  // the explicit choice always wins over the brand logo.
  const cat = catalogFor(s);
  if (editDraft.mode === "image" && editDraft.img) {
    s.img = editDraft.img;
    if (editDraft.favicon) s.favicon = true; else delete s.favicon;
    delete s.glyph;
    if (editDraft.hue) s.hue = editDraft.hue; else delete s.hue;
  } else if (editDraft.mode === "glyph") {
    s.glyph = editDraft.glyph;
    delete s.img; delete s.favicon; delete s.brand; delete s.hue;
  } else if (editDraft.mode === "text") {
    s.icon = editDraft.text.trim() || name.slice(0, 2);
    delete s.glyph; delete s.img; delete s.favicon; delete s.brand; delete s.hue;
  } else {
    const slug = s.brand || (cat && cat.slug);
    if (slug) s.brand = slug;
    delete s.glyph; delete s.img; delete s.favicon; delete s.hue;
  }
  s.color = editDraft.color;
  s.iconColor = editDraft.iconColor;
  if (activeId === s.id) el("activeName").textContent = name;
  editId = null; editDraft = null; editSnapshot = null;
  store.save(services);
  if (wantPin !== pinned.has(s.id)) togglePin(s);
  pushNotifPolicy(s);
  pushMediaPolicy(s);
  render();

  if (urlChanged) {
    s.url = url;
    store.save(services);
    // close_webview, not close_service: a URL edit must not throw away
    // the saved login (close_service deletes the profile folder).
    await invoke("close_webview", { id: s.id });
    if (!s.brand && s.favicon) {
      delete s.img;
      delete s.favicon;
      store.save(services);
      fetchFaviconFor(s);
    }
    render();
    if (activeId === s.id && !wantDisabled) await switchTo(s);
    // A companion whose URL changed had its webview closed
    // above (and Rust cleared its companion slot): re-create it
    // at the new URL so the right pane does not stay empty.
    const editSlot = splitOn ? findServiceSlot(s.id) : 0;
    if (editSlot > 0 && !wantDisabled) await setSlotService(editSlot, s);
  }
  if (wantDisabled !== wasDisabled) await setServiceDisabled(s, wantDisabled);
  render();
  await openManage();
}

// ------------------------------------------------------------------
// Small confirm dialog (used for service deletion from the Kelola
// list): a real modal, not a two-click arm. `returnTo` names a
// panel that cancelling reopens instead of closing everything —
// the discard-changes confirmation uses it to hand the user back
// to the edit dialog with the draft untouched.
let confirmAction = null;
let confirmFromManage = false;
let confirmReturnTo = null;
function openConfirm({ title, body, okLabel, onOk, fromManage, returnTo }) {
  el("confirmTitle").textContent = title;
  el("confirmBody").textContent = body;
  el("confirmOk").textContent = okLabel || tr("common.delete");
  confirmAction = onOk || null;
  confirmFromManage = !!fromManage;
  confirmReturnTo = returnTo || null;
  openPanel(confirmPanel);
}
async function cancelConfirm() {
  confirmAction = null;
  if (confirmReturnTo) {
    const p = confirmReturnTo;
    confirmReturnTo = null;
    confirmFromManage = false;
    await openPanel(p);
    return;
  }
  if (confirmFromManage) { confirmFromManage = false; await openManage(); }
  else await closePanels();
}
el("confirmCancel").addEventListener("click", cancelConfirm);
el("confirmOk").addEventListener("click", async () => {
  const f = confirmAction;
  const back = confirmFromManage;
  confirmAction = null; confirmFromManage = false; confirmReturnTo = null;
  await closePanels();
  // A throwing action used to skip the return trip below (T5):
  // guard it so the user always lands back where the dialog
  // promised, and say what failed instead of vanishing.
  if (f) {
    try { await f(); }
    catch (err) { showToast(tr("common.actionFailed", { err: err && err.message ? err.message : String(err || tr("common.failed")) })); }
  }
  if (back) await openManage();
});

// Ask before an implicit dismissal throws away a dirty edit
// draft. Confirming clears the draft, closes the panels, then
// runs whatever the dismissal was heading to (if anything).
function confirmDiscardEdit(after) {
  openConfirm({
    title: tr("edit.discardTitle"),
    body: tr("edit.discardBody"),
    okLabel: tr("edit.discardOk"),
    returnTo: editPanel,
    onOk: async () => {
      editId = null; editDraft = null; editSnapshot = null;
      await closePanels();
      if (after) after();
    },
  });
}

// Kelola layanan panel (v0.8.0, Container-style like Firefox/Zen):
// a plain list — drag grip, icon, name, status pills, edit (pencil)
// and delete (trash, behind a confirm dialog) — plus the global
// sidebar settings. All per-service editing happens in the edit
// dialog (see openEditDialog above).
const manageList = el("manageList");

// ------------------------------------------------------------------
// Settings panel (v0.12.0): one two-column panel that absorbed
// the standalone Kelola panel, the YouTube adblock panel, the
// top-bar "Hidup bareng" picker and Kelola's header/footer
// settings, per the unified-settings plan (research 28–29 Nov).
// Sections: Layanan (the old Kelola list, moved whole — the
// drag logic below is untouched), Umum, Tampilan, Adblock,
// Data & Tentang. Everything still saves instantly through
// the same stores/commands as before; only the homes moved.
//
// Doors: the sidebar gear (this section's last-used section),
// the sidebar Kelola button (straight to Layanan — managing
// services is the frequent task, so it stays one click), the
// YouTube adblock doors in the context menu / edit dialog
// (straight to Adblock), Ctrl+, and a Quick Switcher action
// row. The panel is a normal member of allPanels, so the
// shared machinery gives it the scrim, the exit beat, focus
// restore, and the rule that every service-switch path closes
// it before switching (switchTo closes all panels first).
let settingsSectionName = "umum";
// Set when the panel was opened from the edit dialog's
// adblock door: the X button then hands the user back to that
// dialog, mirroring the old adblock panel's Tutup button. Any
// other way out (Esc, outside click, another door) just
// closes, as the old panel did.
let settingsReturnEditId = null;

async function openSettings(section, opts) {
  if (section) settingsSectionName = section;
  settingsReturnEditId = (opts && opts.returnEditId) || null;
  paintSettings();
  await openPanel(settingsPanel);
  const tab = settingsPanel.querySelector('.setNavItem[data-section="' + settingsSectionName + '"]');
  if (tab) tab.focus();
}

// Kelola's many return paths (edit dialog Batal/Simpan,
// confirm dialogs, the group prompt) all land here: the
// settings panel at the Layanan section.
async function openManage() {
  await openSettings("layanan");
}

function paintSettings() {
  renderManage();
  paintAdblockPanel();
  paintMuteSettings();
  paintLockSettings();
  // Default zoom: snap the stored value to the nearest step
  // so the select always shows a real choice.
  let dz = getDefaultZoom();
  if (!ZOOM_STEPS.includes(dz)) {
    dz = ZOOM_STEPS.reduce((a, b) => Math.abs(b - dz) < Math.abs(a - dz) ? b : a, 1);
  }
  el("defaultZoomSel").value = String(dz);
  el("settingsVersion").textContent = appVer ? "Ludiem v" + appVer : "Ludiem";
  paintSettingsSection();
  paintSetGroups();
  paintRestoreBackupBtn();
}

function paintSettingsSection() {
  for (const b of settingsPanel.querySelectorAll(".setNavItem")) {
    const on = b.dataset.section === settingsSectionName;
    b.classList.toggle("sel", on);
    b.setAttribute("aria-selected", on ? "true" : "false");
    b.tabIndex = on ? 0 : -1;
  }
  for (const sec of settingsPanel.querySelectorAll(".setSection")) {
    sec.hidden = sec.dataset.section !== settingsSectionName;
  }
}

for (const b of settingsPanel.querySelectorAll(".setNavItem")) {
  b.addEventListener("click", () => {
    settingsSectionName = b.dataset.section;
    paintSettingsSection();
  });
}
// Collapsible settings groups (v0.16.11; accordion v0.16.12):
// folded state per group, kept in its own localStorage key — NOT
// a CFG_KEYS entry, because UI presentation state must never ride
// config import/export. Default (v0.16.12): every group closed;
// only a stored `false` entry means open. Accordion per section:
// opening one group closes the others in the same section.
const SET_COLLAPSED_KEY = "sodium.setCollapsed";
function readSetCollapsed() {
  try {
    const v = JSON.parse(localStorage.getItem(SET_COLLAPSED_KEY) || "{}");
    return v && typeof v === "object" && !Array.isArray(v) ? v : {};
  } catch { return {}; }
}
function paintSetGroups() {
  const collapsed = readSetCollapsed();
  for (const g of settingsPanel.querySelectorAll(".setGroup[data-group]")) {
    const open = collapsed[g.dataset.group] === false;
    g.dataset.open = open ? "true" : "false";
    const head = g.querySelector(".setGroupHead");
    if (head) head.setAttribute("aria-expanded", open ? "true" : "false");
  }
}
// Open one settings group (and close its siblings in the same
// section, like a head click does), persisting the state. Used
// when code opens a form that lives inside a group — the form
// must be visible, not hidden inside a folded group (T2).
function openSetGroup(name) {
  const g = settingsPanel.querySelector('.setGroup[data-group="' + name + '"]');
  if (!g) return;
  const collapsed = readSetCollapsed();
  const section = g.closest(".setSection");
  const siblings = section ? section.querySelectorAll(".setGroup[data-group]") : [];
  for (const other of siblings) {
    if (other === g) continue;
    other.dataset.open = "false";
    const otherHead = other.querySelector(".setGroupHead");
    if (otherHead) otherHead.setAttribute("aria-expanded", "false");
    collapsed[other.dataset.group] = true;
  }
  g.dataset.open = "true";
  const head = g.querySelector(".setGroupHead");
  if (head) head.setAttribute("aria-expanded", "true");
  collapsed[name] = false;
  try { localStorage.setItem(SET_COLLAPSED_KEY, JSON.stringify(collapsed)); } catch {}
}
for (const head of settingsPanel.querySelectorAll(".setGroupHead")) {
  head.addEventListener("click", () => {
    const g = head.closest(".setGroup");
    if (!g || !g.dataset.group) return;
    const collapsed = readSetCollapsed();
    const nowOpen = g.dataset.open !== "true";
    if (nowOpen) {
      const section = g.closest(".setSection");
      const siblings = section ? section.querySelectorAll(".setGroup[data-group]") : [];
      for (const other of siblings) {
        if (other === g) continue;
        other.dataset.open = "false";
        const otherHead = other.querySelector(".setGroupHead");
        if (otherHead) otherHead.setAttribute("aria-expanded", "false");
        collapsed[other.dataset.group] = true;
      }
    }
    g.dataset.open = nowOpen ? "true" : "false";
    head.setAttribute("aria-expanded", nowOpen ? "true" : "false");
    collapsed[g.dataset.group] = !nowOpen;
    try { localStorage.setItem(SET_COLLAPSED_KEY, JSON.stringify(collapsed)); } catch {}
  });
}
// Tablist keyboard support: arrows move between sections and
// activate them (automatic activation), Home/End jump.
settingsPanel.querySelector(".settingsNav").addEventListener("keydown", (e) => {
  const tabs = [...settingsPanel.querySelectorAll(".setNavItem")];
  const i = tabs.indexOf(document.activeElement);
  if (i < 0) return;
  let j = null;
  if (e.key === "ArrowDown" || e.key === "ArrowRight") j = (i + 1) % tabs.length;
  else if (e.key === "ArrowUp" || e.key === "ArrowLeft") j = (i - 1 + tabs.length) % tabs.length;
  else if (e.key === "Home") j = 0;
  else if (e.key === "End") j = tabs.length - 1;
  if (j === null) return;
  e.preventDefault();
  settingsSectionName = tabs[j].dataset.section;
  paintSettingsSection();
  tabs[j].focus();
});
// Focus trap (T1): while a modal panel (class "picker") is the
// top layer, Tab cycles inside it. The old trap lived here and
// only checked the settings panel, so Tab escaped every other
// dialog (edit, confirm, group prompt, ...) to the sidebar and
// topbar behind the scrim — the scrim starts at left:76px,
// top:44px, so those controls sit outside it and stay
// reachable. Drawers (inbox/dl, class "drawer") are not modal —
// the services stay visible beside them — so they are exempt.
// The focus trap (v0.12.1, T1): Tab inside an open panel must
// cycle within it.
// S19 (v0.17.2): a candidate counts only if it is truly
// visible — a collapsed Settings group keeps its controls
// focusable in the layout tree (visibility:hidden still has an
// offsetParent), so check the computed visibility too.
// S21 (v0.17.2): the floating menus (group menu, download and
// inbox dropdowns, notifications, silent mode) are not panels,
// but a Tab keypress while one is open must stay inside it or
// close it — never escape to the app behind.
function trapCandidates(root) {
  return [...root.querySelectorAll("button, input, select, [href], [tabindex]")]
    .filter(n => {
      if (n.disabled || n.tabIndex < 0 || n.offsetParent === null) return false;
      const style = getComputedStyle(n);
      return style.visibility !== "hidden" && style.display !== "none";
    });
}
document.addEventListener("keydown", (e) => {
  if (e.key !== "Tab") return;
  // S21: a floating menu open means the tab cycle belongs to it.
  const menu = [groupMenu, inboxMenu, dlMenu, notifMenu, muteMenu].find(m => !m.hidden);
  if (menu) {
    const items = trapCandidates(menu);
    if (!items.length) return;
    if (menu.contains(document.activeElement)) {
      const first = items[0], last = items[items.length - 1];
      if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
      else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
    } else {
      // Focus never entered the menu: Tab moves on and the
      // menu closes, like an outside click.
      closePanels();
    }
    return;
  }
  const open = allPanels.find(p => !p.hidden);
  if (!open || !open.classList.contains("picker")) return;
  const f = trapCandidates(open);
  if (!f.length) return;
  const first = f[0], last = f[f.length - 1];
  if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
  else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
});

el("settingsBtn").addEventListener("click", () => openSettings());
// Sidebar lock button (v0.16.12): always visible. With a PIN
// configured it locks at once; without one it opens Settings at
// Keamanan and opens the PIN setup form.
el("lockBtn").addEventListener("click", async () => {
  if (lockConfigured) { lockApp(); return; }
  await openSettings("keamanan");
  openLockForm("setup");
});
// Leaving Settings back to the edit dialog it came from (the
// Adblock door, T4): reopen the dialog with the unsaved draft
// intact (keepDraft) instead of rebuilding it from the saved
// service. The X button, Esc, and outside click all use this
// same path, so no way out of Settings can silently drop the
// draft. If the service was deleted while Settings was open,
// the stashed draft belongs to nothing and is dropped.
async function closeSettingsOrReturn() {
  const back = settingsReturnEditId;
  settingsReturnEditId = null;
  if (back) {
    const s = services.find(x => x.id === back);
    if (s) { await openEditDialog(s, { keepDraft: true }); return; }
    editId = null; editDraft = null; editSnapshot = null;
  }
  await closePanels();
}
el("settingsClose").addEventListener("click", async () => { await closeSettingsOrReturn(); });
el("settingsUpdateBtn").addEventListener("click", () => {
  if (pendingLatest) { openPanel(updatePanel); return; }
  checkUpdate(true);
});
el("defaultZoomSel").addEventListener("change", () => {
  const v = parseFloat(el("defaultZoomSel").value);
  if (!ZOOM_STEPS.includes(v)) return;
  localStorage.setItem("sodium.zoom", String(v)); scheduleConfigSave();
  showZoom();
});

el("manageAdd").addEventListener("click", openPicker);
el("showNamesToggle").addEventListener("change", () => {
  showNames = el("showNamesToggle").checked;
  localStorage.setItem("sodium.showNames", showNames ? "1" : "0"); scheduleConfigSave();
  render();
});
el("iconSizeSel").addEventListener("change", () => {
  iconSize = Number(el("iconSizeSel").value) || 48;
  localStorage.setItem("sodium.iconSize", String(iconSize)); scheduleConfigSave();
  applyIconSize();
  render();
});
el("themeSel").addEventListener("change", () => {
  theme = el("themeSel").value === "glass" ? "glass" : "obsidian";
  localStorage.setItem("sodium.theme", theme); scheduleConfigSave();
  applyTheme();
});
function applyLang(pushToRust) {
  applyI18nDom();
  const sel = el("langSel");
  if (sel) sel.value = lang;
  render();
  paintMuteChrome(false);
  paintMuteSettings();
  refreshNotifBtn();
  refreshSplitBtn();
  layoutSplitChrome();
  renderSplitPicker();
  paintLockSettings();
  paintAdblockPanel();
  paintRestoreBackupBtn();
  paintCustomGlyphs();
  renderManage();
  renderDownloads();
  renderInbox();
  renderDlPill();
  if (pushToRust !== false) {
    invoke("set_lang", { lang }).catch(() => {});
  }
}
el("langSel").addEventListener("change", () => {
  lang = normalizeLang(el("langSel").value);
  localStorage.setItem("sodium.lang", lang); scheduleConfigSave();
  applyLang(true);
});

const MG_ICONS = {
  edit: '<path d="M17 3a2.8 2.8 0 1 1 4 4L7.5 20.5 2 22l1.5-5.5Z"/>',
  trash: '<path d="M3 6h18"/><path d="M8 6V4a1 1 0 0 1 1-1h6a1 1 0 0 1 1 1v2"/><path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6"/><path d="M10 11v6"/><path d="M14 11v6"/>',
  chevUp: '<polyline points="18 15 12 9 6 15"/>',
  chevDown: '<polyline points="6 9 12 15 18 9"/>',
};
function mgIconButton(icon, cls, title, onClick) {
  const b = document.createElement("button");
  b.type = "button";
  b.className = "mgAct " + cls;
  b.title = title;
  b.setAttribute("aria-label", title);
  b.innerHTML = '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' + MG_ICONS[icon] + "</svg>";
  b.addEventListener("click", onClick);
  return b;
}

// Pointer-based drag reorder for the Kelola list. HTML5 drag &
// drop never actually starts inside Sodium's WebView2 windows, so
// the grip tracks pointer events directly instead: the dragged
// row follows the cursor via a transform while the other rows
// stay put in the layout.
let mgDrag = null; // { from, startY, startScroll, insertBefore, groupDrop, row, geo }

function clearDragMarks() {
  for (const r of manageList.querySelectorAll(".mgRow")) r.classList.remove("dropAbove", "dropBelow");
  for (const sl of manageList.querySelectorAll(".mgDropSlot")) sl.classList.remove("dropTarget");
}

// Where would the dragged row land if dropped at this pointer Y?
// Returns the original services index to insert before
// (services.length = past the end) and the row to mark.
// During a drag the geometry cached at dragstart is used, so a
// pointermove never measures layout: cached row centres live in
// content coordinates (invariant under scrolling), and the
// pointer's content position is derived from the cached list top
// plus the current scroll offset.
function mgInsertPoint(clientY) {
  if (mgDrag && mgDrag.geo) {
    const contentY = (clientY - mgDrag.geo.listTop) + manageList.scrollTop;
    // An empty group's drop slot wins inside its own span: the
    // drop there assigns the group instead of reordering.
    for (const sl of mgDrag.geo.slots || []) {
      if (contentY >= sl.top && contentY <= sl.bottom) {
        return { groupDrop: sl.group, mark: sl.el };
      }
    }
    let lastOther = null;
    for (const it of mgDrag.geo.items) {
      lastOther = it.row;
      if (contentY < it.mid) {
        return { before: it.idx, mark: it.row, below: false };
      }
    }
    return { before: services.length, mark: lastOther, below: true };
  }
  let lastOther = null;
  for (const r of manageList.querySelectorAll(".mgRow")) {
    if (mgDrag && r === mgDrag.row) continue;
    lastOther = r;
    const rect = r.getBoundingClientRect();
    if (clientY < rect.top + rect.height / 2) {
      return { before: Number(r.dataset.idx), mark: r, below: false };
    }
  }
  return { before: services.length, mark: lastOther, below: true };
}

// One group header row inside the Kelola list. Non-empty groups
// get one where their first row appears (mirroring the sidebar's
// separators); empty groups get a dimmed one above their drop
// slot. The header carries three visible icon buttons — rename,
// move up, move down (v0.17.0 follow-up: the actions used to live
// only in the right-click menu, which nothing hinted at). Delete
// stays in the menu: it is rare and destructive, so one step
// deeper is right for it. The menu keeps all four items as a
// second path; the header itself is a plain container, not a
// focusable button — the buttons are the tab stops.
function mgGroupHeader(name, empty) {
  const h = document.createElement("div");
  h.className = "mgGroupHead" + (empty ? " empty" : "");
  h.dataset.group = name;
  h.setAttribute("role", "group");
  h.setAttribute("aria-label", tr("svc.groupTitle", { name }));
  const nm = document.createElement("span");
  nm.className = "mgGroupName";
  nm.textContent = name;
  h.appendChild(nm);
  if (empty) {
    const tag = document.createElement("span");
    tag.className = "mgGroupTag";
    tag.textContent = tr("manage.empty");
    h.appendChild(tag);
  }
  const acts = document.createElement("span");
  acts.className = "mgGroupActs";
  const { canUp, canDown } = groupMoveState(name);
  const ren = mgIconButton("edit", "", tr("manage.renameGroup", { name }), async () => { await openGroupNamePrompt(name); });
  ren.classList.add("mgGroupRename");
  const up = mgIconButton("chevUp", "", tr("manage.moveGroupUp", { name }), () => { moveGroup(name, -1); if (!focusGroupHeadButton(name, "mgGroupUp")) focusGroupHeadButton(name, "mgGroupRename"); });
  up.classList.add("mgGroupUp");
  up.disabled = !canUp;
  if (!canUp) up.title = tr("manage.alreadyTop");
  const down = mgIconButton("chevDown", "", tr("manage.moveGroupDown", { name }), () => { moveGroup(name, 1); if (!focusGroupHeadButton(name, "mgGroupDown")) focusGroupHeadButton(name, "mgGroupRename"); });
  down.classList.add("mgGroupDown");
  down.disabled = !canDown;
  if (!canDown) down.title = tr("manage.alreadyBottom");
  acts.append(ren, up, down);
  h.appendChild(acts);
  h.title = tr("svc.groupTitle", { name });
  h.addEventListener("contextmenu", (e) => {
    e.preventDefault();
    openGroupMenu(name, h);
  });
  h.addEventListener("keydown", (e) => {
    if (e.key === "ContextMenu" || (e.shiftKey && e.key === "F10")) {
      e.preventDefault();
      openGroupMenu(name, h);
    }
  });
  return h;
}

// After a group moves, the list re-renders and the header is a
// new element: move focus to the same button on the new header
// (same pattern as the row grip's keyboard reorder), so repeated
// moves from the keyboard keep working without re-tabbing.
function focusGroupHeadButton(name, cls) {
  for (const hd of manageList.querySelectorAll(".mgGroupHead")) {
    if (sameGroupName(hd.dataset.group, name)) {
      const b = hd.querySelector("." + cls);
      // S23: a button disabled by the move can never hold
      // focus — report it so the caller can fall back to Rename.
      if (b && !b.disabled) { b.focus(); return true; }
      return false;
    }
  }
  return false;
}

function renderManage() {
  hideGroupMenu();
  el("showNamesToggle").checked = showNames;
  el("iconSizeSel").value = String(iconSize);
  el("themeSel").value = theme;
  el("langSel").value = lang;
  refreshGroupDatalist();
  manageList.innerHTML = "";
  let prevGroup = null;
  services.forEach((s, idx) => {
    // Group header: the first row of a named group is preceded
    // by its header, like the sidebar's separators. Empty groups
    // render after the rows (below).
    const g = groupOf(s);
    if (g && g !== prevGroup) {
      manageList.appendChild(mgGroupHeader(canonicalGroup(g), false));
    }
    prevGroup = g;
    const row = document.createElement("div");
    row.className = "mgRow" + (disabled.has(s.id) ? " off" : "");
    row.dataset.idx = String(idx);
    // Pointer drag reorder: only the grip starts a drag, so text
    // selection and button clicks elsewhere on the row stay normal.
    // The grip is also the keyboard path: focusable, and ArrowUp /
    // ArrowDown swap the service with its neighbour (focus follows
    // the row to its new position).
    const grip = document.createElement("span");
    grip.className = "mgGrip";
    grip.title = tr("manage.dragReorder");
    grip.setAttribute("aria-label", tr("manage.reorderAria", { name: s.name }));
    grip.tabIndex = 0;
    grip.setAttribute("role", "button");
    grip.innerHTML = '<svg viewBox="0 0 24 24" width="16" height="16" fill="currentColor" aria-hidden="true"><circle cx="9" cy="6" r="1.7"/><circle cx="15" cy="6" r="1.7"/><circle cx="9" cy="12" r="1.7"/><circle cx="15" cy="12" r="1.7"/><circle cx="9" cy="18" r="1.7"/><circle cx="15" cy="18" r="1.7"/></svg>';
    grip.addEventListener("keydown", (e) => {
      if (e.key !== "ArrowUp" && e.key !== "ArrowDown") return;
      e.preventDefault();
      const j = idx + (e.key === "ArrowUp" ? -1 : 1);
      if (j < 0 || j >= services.length) return;
      const [it] = services.splice(idx, 1);
      services.splice(j, 0, it);
      store.save(services);
      render();
      renderManage();
      const g2 = manageList.querySelector('.mgRow[data-idx="' + j + '"] .mgGrip');
      if (g2) g2.focus();
    });
    grip.addEventListener("pointerdown", (e) => {
      if (e.button !== 0 || mgDrag) return;
      e.preventDefault();
      mgDrag = {
        from: idx,
        startY: e.clientY,
        startScroll: manageList.scrollTop,
        insertBefore: idx,
        row,
      };
      // Measure every row ONCE, here at dragstart: centres in
      // content coordinates plus the list's own edges. The move
      // handler below then only writes (scroll, transform, mark
      // classes) and reads scrollTop — no layout reads interleaved
      // with style writes, so no layout thrash on long lists.
      {
        const listRect = manageList.getBoundingClientRect();
        const items = [];
        for (const r of manageList.querySelectorAll(".mgRow")) {
          if (r === row) continue;
          const rect = r.getBoundingClientRect();
          items.push({
            idx: Number(r.dataset.idx),
            mid: (rect.top - listRect.top) + mgDrag.startScroll + rect.height / 2,
            row: r,
          });
        }
        // Empty-group drop slots are measured in the same pass,
        // in the same content coordinates, so the move handler
        // treats them exactly like row targets (no extra reads).
        const slots = [];
        for (const sl of manageList.querySelectorAll(".mgDropSlot")) {
          const rect = sl.getBoundingClientRect();
          slots.push({
            group: sl.dataset.group,
            top: (rect.top - listRect.top) + mgDrag.startScroll,
            bottom: (rect.bottom - listRect.top) + mgDrag.startScroll,
            el: sl,
          });
        }
        mgDrag.geo = { listTop: listRect.top, listBottom: listRect.bottom, items, slots };
      }
      row.classList.add("dragging");
      manageList.classList.add("dragging");
      try { grip.setPointerCapture(e.pointerId); } catch { /* older WebView2 */ }
      const onMove = (ev) => {
        if (!mgDrag) return;
        // Auto-scroll when the pointer nears the list's edges,
        // then follow the pointer (the scroll delta is part of the
        // offset so the row stays glued to the cursor).
        if (ev.clientY < mgDrag.geo.listTop + 40) manageList.scrollTop -= 10;
        else if (ev.clientY > mgDrag.geo.listBottom - 40) manageList.scrollTop += 10;
        const dy = (ev.clientY - mgDrag.startY) + (manageList.scrollTop - mgDrag.startScroll);
        row.style.transform = "translateY(" + dy + "px)";
        const p = mgInsertPoint(ev.clientY);
        mgDrag.insertBefore = p.before;
        mgDrag.groupDrop = p.groupDrop || null;
        clearDragMarks();
        if (p.groupDrop) p.mark.classList.add("dropTarget");
        else if (p.mark) p.mark.classList.add(p.below ? "dropBelow" : "dropAbove");
      };
      const onUp = () => {
        grip.removeEventListener("pointermove", onMove);
        grip.removeEventListener("pointerup", onUp);
        grip.removeEventListener("pointercancel", onUp);
        if (!mgDrag) return;
        const from = mgDrag.from;
        const groupDrop = mgDrag.groupDrop || null;
        let to = mgDrag.insertBefore;
        mgDrag = null;
        if (groupDrop) {
          // Dropped on an empty group's slot: assign the group,
          // keep the row's position in the list.
          const svc = services[from];
          if (svc && !sameGroupName(groupOf(svc), groupDrop)) {
            svc.group = groupDrop;
            store.save(services);
            render();
          }
          renderManage();
          return;
        }
        if (to > from) to -= 1;
        if (to !== from && to >= 0 && to < services.length) {
          const [it] = services.splice(from, 1);
          services.splice(to, 0, it);
          store.save(services);
          render();
        }
        renderManage();
      };
      grip.addEventListener("pointermove", onMove);
      grip.addEventListener("pointerup", onUp);
      grip.addEventListener("pointercancel", onUp);
    });
    const ic = document.createElement("span");
    ic.className = "tileIcon mgIcon";
    if (s.img) {
      const im = document.createElement("img");
      im.className = "svcImg"; im.src = s.img; im.alt = "";
      const f = imgFilter(s); if (f) im.style.filter = f;
      im.onerror = () => { im.replaceWith(iconVisual(s, 24)); if (s.color) ic.style.background = s.color; };
      ic.appendChild(im);
    } else {
      if (s.color) ic.style.background = s.color;
      ic.appendChild(iconVisual(s, 24));
    }
    const info = document.createElement("div");
    info.className = "mgInfo";
    const nm = document.createElement("div");
    nm.className = "mgName"; nm.textContent = s.name;
    const sub = document.createElement("div");
    sub.className = "mgSub"; sub.textContent = s.url; sub.title = s.url;
    info.append(nm, sub);
    const slot = document.createElement("div");
    slot.className = "mgStatusSlot";
    if (pinned.has(s.id)) {
      const p = document.createElement("span");
      p.className = "mgPill pin"; p.textContent = tr("manage.pillPinned");
      slot.appendChild(p);
    }
    if (disabled.has(s.id)) {
      const p = document.createElement("span");
      p.className = "mgPill"; p.textContent = tr("manage.pillDisabled");
      slot.appendChild(p);
    }
    const acts = document.createElement("div");
    acts.className = "mgActs";
    acts.append(
      mgIconButton("edit", "", tr("manage.editService"), () => openEditDialog(s)),
      mgIconButton("trash", "danger", tr("manage.deleteService"), () => askDeleteService(s)),
    );
    row.append(grip, ic, info, slot, acts);
    manageList.appendChild(row);
  });
  // Empty groups (v0.8.8): dimmed header + dashed drop slot, in
  // the persistent list's order. Dropping a service row on a slot
  // assigns it to that group (see the drag handlers above).
  for (const name of groups) {
    if (!groupIsEmpty(name)) continue;
    manageList.appendChild(mgGroupHeader(name, true));
    const slotEl = document.createElement("div");
    slotEl.className = "mgDropSlot";
    slotEl.dataset.group = name;
    slotEl.textContent = tr("manage.dropHere");
    manageList.appendChild(slotEl);
  }
  const addGroup = document.createElement("button");
  addGroup.type = "button";
  addGroup.className = "mgAddGroup";
  addGroup.textContent = tr("manage.newGroupBtn");
  addGroup.addEventListener("click", openGroupNamePrompt);
  manageList.appendChild(addGroup);
}

function askDeleteService(s) {
  openConfirm({
    title: tr("manage.deleteService"),
    body: tr("manage.deleteServiceBody", { name: s.name }),
    okLabel: tr("common.delete"),
    fromManage: true,
    onOk: async () => { await deleteService(s.id); renderManage(); },
  });
}

// ------------------------------------------------------------------
// Group menu + new-group prompt (v0.8.8). The menu is an anchored
// popover in the notification menu's style (clamped to the window,
// growing from its invocation point), but it is shown and hidden
// by hand — not through openPanel — because it floats over the
// Kelola panel, which must stay open underneath. Dismissal paths:
// outside click and Escape are intercepted in their global
// handlers; openPanel / closePanels / renderManage also hide it.
let groupMenuCtx = null; // { name, anchor }
// Move availability (v0.17.0): shared by the group menu and the
// header buttons — one computation, two surfaces. A non-empty
// group moves among the non-empty groups (empty ones are skipped
// — they always render after the rows); an empty group moves
// among the empty groups in the `groups` order.
function groupMoveState(name) {
  if (groupIsEmpty(name)) {
    const empties = groups.filter(g => groupIsEmpty(g));
    const i = empties.findIndex(g => sameGroupName(g, name));
    return { canUp: i > 0, canDown: i >= 0 && i < empties.length - 1 };
  }
  const filled = orderedGroupNames().filter(g => !groupIsEmpty(g));
  const i = filled.findIndex(g => sameGroupName(g, name));
  return { canUp: i > 0, canDown: i >= 0 && i < filled.length - 1 };
}
// Pure state for the group menu (S14, v0.17.2): which actions
// are available for this group. openGroupMenu paints from it.
function groupMenuStates(name) {
  const { canUp, canDown } = groupMoveState(name);
  return { canDelete: groupIsEmpty(name), canUp, canDown };
}

function openGroupMenu(name, anchor) {
  hideGroupMenu();
  const states = groupMenuStates(name);
  groupMenuCtx = { name, anchor };
  el("groupMenuTitle").textContent = tr("svc.groupTitle", { name });
  const del = el("groupMenuDelete");
  // S14: real `disabled`, like the header buttons — a
  // keyboard user can no longer focus and press an item
  // that does nothing.
  del.disabled = !states.canDelete;
  del.title = states.canDelete ? "" : tr("manage.onlyEmptyDeletable");
  const up = el("groupMenuMoveUp");
  const down = el("groupMenuMoveDown");
  up.disabled = !states.canUp;
  up.title = states.canUp ? "" : tr("manage.alreadyTop");
  down.disabled = !states.canDown;
  down.title = states.canDown ? "" : tr("manage.alreadyBottom");
  groupMenu.hidden = false;
  // Anchor under the header row, clamped inside the window; open
  // upward when the space below is not enough.
  const r = anchor.getBoundingClientRect();
  const left = Math.max(8, Math.min(r.left, window.innerWidth - 224));
  groupMenu.style.left = left + "px";
  const menuH = groupMenu.offsetHeight;
  const upward = r.bottom + 6 + menuH > window.innerHeight && r.top - 6 - menuH >= 8;
  groupMenu.style.top = (upward ? r.top - 6 - menuH : r.bottom + 6) + "px";
  // The popover grows from the header (same rule as the bell menu).
  const originX = Math.max(0, Math.min(r.left + r.width / 2 - left, 208));
  groupMenu.style.transformOrigin = originX + "px " + (upward ? "100%" : "0px");
  // R33: Rename is always the first action, in a full group
  // and in an empty one alike — focus it unconditionally.
  el("groupMenuRename").focus();
}
function hideGroupMenu() {
  if (groupMenu.hidden) { groupMenuCtx = null; return; }
  groupMenu.hidden = true;
  const anchor = groupMenuCtx && groupMenuCtx.anchor;
  groupMenuCtx = null;
  if (anchor && document.contains(anchor)) anchor.focus();
}
el("groupMenuDelete").addEventListener("click", () => {
  if (!groupMenuCtx) return;
  if (el("groupMenuDelete").disabled) return;
  const name = groupMenuCtx.name;
  hideGroupMenu();
  // S15 (v0.17.2): deleting a group asks first, like deleting
  // a service — even an empty group, because the action cannot
  // be undone and used to happen without a trace.
  openConfirm({
    title: tr("manage.deleteGroupTitle"),
    body: tr("manage.deleteGroupBody", { name }),
    okLabel: tr("common.delete"),
    fromManage: true,
    onOk: async () => {
      // Deleting an empty group only drops its name from the list —
      // no service references it, so nothing else changes.
      groups = groups.filter(g => !sameGroupName(g, name));
      saveGroups();
      renderManage();
      showToast(tr("manage.groupDeleted", { name }));
    },
  });
});

// Move a whole group (v0.17.0): a non-empty group moves as one
// contiguous block of services, past the nearest non-empty
// group; an empty group swaps its place with the nearest empty
// neighbour in the `groups` order. Services that were split
// into two blocks gather into one block at the destination.
// A live service's webview is not moved — only its order
// changes, like dragging a single service today.
function moveGroup(name, dir) {
  if (groupIsEmpty(name)) {
    const idx = groups.findIndex(g => sameGroupName(g, name));
    if (idx < 0) return;
    // Nearest EMPTY neighbour in the list order — a non-empty
    // neighbour does not count, empty groups always render
    // after the rows.
    let k = idx + dir;
    while (k >= 0 && k < groups.length && !groupIsEmpty(groups[k])) k += dir;
    if (k < 0 || k >= groups.length) return;
    const [it] = groups.splice(idx, 1);
    groups.splice(k, 0, it);
    saveGroups();
  } else {
    const filled = orderedGroupNames().filter(g => !groupIsEmpty(g));
    const i = filled.findIndex(g => sameGroupName(g, name));
    const ni = i + dir;
    if (i < 0 || ni < 0 || ni >= filled.length) return;
    const neighbour = filled[ni];
    const block = services.filter(s => sameGroupName(groupOf(s), name));
    services = services.filter(s => !sameGroupName(groupOf(s), name));
    if (dir < 0) {
      // Insert before the neighbour's first service.
      const at = services.findIndex(s => sameGroupName(groupOf(s), neighbour));
      services.splice(at < 0 ? 0 : at, 0, ...block);
    } else {
      // Insert after the neighbour's last service.
      let at = -1;
      services.forEach((s, idx) => { if (sameGroupName(groupOf(s), neighbour)) at = idx; });
      services.splice(at + 1, 0, ...block);
    }
    store.save(services);
    // S3 (v0.17.2): the move above reorders services, but the
    // `groups` list kept the old position — the group fell back
    // to it the moment it became empty. Sync the list to the
    // new order (empty groups keep their relative order, since
    // orderedGroupNames appends them in `groups` order).
    groups = orderedGroupNames();
    saveGroups();
  }
  render();
  renderManage();
  showToast(tr("manage.groupMoved", { name }));
}
el("groupMenuMoveUp").addEventListener("click", () => {
  if (!groupMenuCtx) return;
  if (el("groupMenuMoveUp").disabled) return;
  const name = groupMenuCtx.name;
  hideGroupMenu();
  moveGroup(name, -1);
});
el("groupMenuMoveDown").addEventListener("click", () => {
  if (!groupMenuCtx) return;
  if (el("groupMenuMoveDown").disabled) return;
  const name = groupMenuCtx.name;
  hideGroupMenu();
  moveGroup(name, 1);
});
el("groupMenuRename").addEventListener("click", async () => {
  if (!groupMenuCtx) return;
  const name = groupMenuCtx.name;
  hideGroupMenu();
  await openGroupNamePrompt(name);
});

// New-group prompt: a small centred modal in the panel system.
// Saving returns to Kelola, where the group appears at once as a
// dimmed header + drop slot; cancelling returns there too.
// Rename mode (v0.17.0): the input is prefilled with the old
// name (text selected, so typing replaces it at once) and the
// panel title changes; saving renames in place instead.
let groupNameMode = null; // { rename: string } | null
async function openGroupNamePrompt(renameOf) {
  groupNameMode = renameOf ? { rename: renameOf } : null;
  el("groupNameInput").value = renameOf ? canonicalGroup(renameOf) : "";
  el("groupNameErr").hidden = true;
  const title = groupNamePanel.querySelector("h2");
  if (title) title.textContent = renameOf ? tr("manage.groupRenameTitle") : tr("manage.groupNewTitle");
  await openPanel(groupNamePanel);
  el("groupNameInput").focus();
  if (renameOf) el("groupNameInput").select();
}
// R34: the group-name prompt is a draft like the edit panel —
// a name already typed is not thrown away silently.
function groupNameIsDirty() {
  const value = el("groupNameInput").value.trim();
  if (groupNameMode && groupNameMode.rename) {
    return value !== "" && normalizeGroupName(value) !== canonicalGroup(groupNameMode.rename);
  }
  return value !== "";
}
function askDiscardGroupName() {
  openConfirm({
    title: tr("manage.groupDiscardTitle"),
    body: tr("manage.groupDiscardBody"),
    okLabel: tr("edit.discardOk"),
    onOk: async () => { groupNameMode = null; closePanels(); await openManage(); },
    returnTo: groupNamePanel,
  });
}
function saveGroupName() {
  const name = normalizeGroupName(el("groupNameInput").value);
  const err = el("groupNameErr");
  if (!name) {
    err.textContent = tr("manage.groupNameRequired");
    err.hidden = false;
    el("groupNameInput").focus();
    return;
  }
  if (groupNameMode) {
    // Rename: the old name itself is not a duplicate; any other
    // group with this name is. A case-only change ("kerja" typed
    // as "KERJA") normalises to the same name and saves cleanly.
    const old = groupNameMode.rename;
    if (groups.some(g => !sameGroupName(g, old) && sameGroupName(g, name))) {
      err.textContent = tr("manage.groupExists", { name });
      err.hidden = false;
      el("groupNameInput").focus();
      return;
    }
    // Rename in place: the group's position in the list does
    // not change, and every service using the old name follows.
    const i = groups.findIndex(g => sameGroupName(g, old));
    if (i >= 0) groups[i] = name; else groups.push(name);
    let servicesChanged = false;
    for (const s of services) {
      if (sameGroupName(groupOf(s), old)) { s.group = name; servicesChanged = true; }
    }
    groupNameMode = null;
    saveGroups();
    if (servicesChanged) store.save(services);
    // S15 (v0.17.2): group actions say what happened.
    showToast(tr("manage.groupRenamed", { name }));
    openManage();
    return;
  }
  if (groups.some(g => sameGroupName(g, name))) {
    err.textContent = tr("manage.groupExists", { name });
    err.hidden = false;
    el("groupNameInput").focus();
    return;
  }
  groups.push(name);
  saveGroups();
  showToast(tr("manage.groupCreated", { name }));
  openManage();
}
el("groupNameSave").addEventListener("click", saveGroupName);
el("groupNameCancel").addEventListener("click", async () => {
  // R34: Batal with a typed name asks first, like the edit panel.
  if (groupNameIsDirty()) { askDiscardGroupName(); return; }
  groupNameMode = null;
  await openManage();
});
el("groupNameInput").addEventListener("input", () => { upperGroupInput(el("groupNameInput")); el("groupNameErr").hidden = true; });
el("groupNameInput").addEventListener("keydown", (e) => {
  if (e.key === "Enter") { e.preventDefault(); saveGroupName(); }
});

// Link popup
//
// Links inside a service that ask for a new window (target=_blank,
// window.open) are denied by Rust and reported here as a "link-clicked"
// event instead. The UI shows the link bar and asks Rust to open the
// popup webview floating over the active service.
const linkBar = el("linkBar");
let linkPopupOpen = false;
let currentLink = "";
window.__TAURI__.event.listen("link-clicked", async (e) => {
  const url = String(e.payload || "");
  if (!url) return;
  currentLink = url;
  el("linkUrlText").textContent = url;
  el("linkUrlText").title = url;
  el("linkCopy").textContent = tr("link.copy");
  linkBar.hidden = false;
  linkPopupOpen = true;
  try { await invoke("open_link_popup", { url }); }
  catch { /* popup failed to open; the bar still offers copy / external */ }
});
async function closeLinkPopup() {
  if (!linkPopupOpen) return;
  linkPopupOpen = false;
  linkBar.hidden = true;
  await invoke("close_link_popup");
}
el("linkClose").addEventListener("click", closeLinkPopup);
el("linkExternal").addEventListener("click", async () => {
  if (currentLink) { try { await invoke("open_external", { url: currentLink }); } catch { /* ignore */ } }
  closeLinkPopup();
});
el("linkCopy").addEventListener("click", async () => {
  if (!currentLink) return;
  try { await navigator.clipboard.writeText(currentLink); }
  catch {
    const ta = document.createElement("textarea");
    ta.value = currentLink;
    document.body.appendChild(ta);
    ta.select();
    document.execCommand("copy");
    ta.remove();
  }
  el("linkCopy").textContent = tr("link.copied");
  setTimeout(() => { el("linkCopy").textContent = tr("link.copy"); }, 1500);
});

// Downloads: Rust reports starts and finishes. Starts drive the
// top-bar pill; finishes feed the toast and the history panel
// (kept in localStorage, newest first, capped at 50).
let toastTimer = null;
function showToast(text, title) {
  const toast = el("toast");
  toast.textContent = text;
  toast.title = title || text;
  toast.classList.remove("closing");
  toast.hidden = false;
  clearTimeout(toastTimer);
  // Dismissal mirrors the entrance (v0.8.6): a short exit beat
  // through .closing before [hidden] lands.
  toastTimer = setTimeout(() => {
    toast.classList.add("closing");
    toastTimer = setTimeout(() => {
      toast.hidden = true;
      toast.classList.remove("closing");
    }, 100);
  }, 4500);
}

// Downloads drawer (v0.14.0): the old centred .picker
// history panel became a right-side .drawer on the
// notification drawer's machinery (push in single mode,
// overlay in split, outside clicks close it the same way),
// and the rows are live now. Rust's download observer
// (attach_download_observer) subscribes to each WebView2
// DownloadOperation and streams "download-progress" —
// the Tauri handler underneath still owns the Save As
// dialog and the final path, and its download-finished
// event still writes the completed history entries (and
// drives the update-installer flow). The observer owns
// everything else: running rows, pause / resume / cancel,
// and the failed / cancelled history entries.
//
// History stays where it always was — localStorage
// ["sodium.downloads"], newest first, capped at 50 — with
// the entry shape extended by status / size / reason.
// Entries written before v0.14.0 have no status and read
// as "completed". Update-installer downloads (source
// "sodium-update") never enter this drawer: they keep
// their own updater flow, exactly as before.
let downloads = [];
try { downloads = JSON.parse(localStorage.getItem("sodium.downloads") || "[]"); } catch { downloads = []; }
let activeDownloads = 0;
let installerPath = ""; // set when an update installer finishes downloading
// Paths downloaded in THIS session only (T8): the history
// drawer also shows entries from previous sessions and from
// imports, but only a path the app itself saved in this run
// may be opened or installed from here — an imported entry
// can otherwise point at any local file. Populated by the
// download-finished / download-progress handlers below.
// (Deliberately in-memory: it must not survive a restart,
// or an imported fake would survive with it.)
const sessionDownloadPaths = new Set();

// Live downloads by observer id, newest last. A row lives
// here while it can still change: downloading, paused, or
// interrupted-but-resumable. Terminal states move the row
// to history (completed via download-finished, failed /
// cancelled via the observer) or drop it (a download the
// user backed out of at the Save As dialog never had a row
// and leaves no trace — the pre-v0.14.0 behaviour).
const runningDownloads = new Map();
// Final byte counts by path, so the completed history
// entry can carry a size whichever of the two finish
// signals (observer / Tauri) lands second.
const dlFinalSize = new Map();
// path -> bool, refreshed lazily when the drawer renders:
// the stale-row check ("Berkas tidak ditemukan").
const dlExist = new Map();
// Unseen-completed watermark (v0.15.1), the downloads twin
// of the inbox's sodium.notifSeenAt: history entries with
// status "completed" whose time is after dlSeenAt count as
// unread on the #dlBtn badge; opening the drawer moves the
// watermark to now and the count clears. The first run of
// this version seeds the watermark to now, so the existing
// history does not flood the badge.
let dlSeenAt = parseInt(localStorage.getItem("sodium.dlSeenAt") || "", 10);
if (!Number.isFinite(dlSeenAt)) {
  dlSeenAt = Date.now();
  localStorage.setItem("sodium.dlSeenAt", String(dlSeenAt));
}
function dlUnseenCount() {
  return downloads.reduce((n, d) => n + ((d.status || "completed") === "completed" && d.time > dlSeenAt ? 1 : 0), 0);
}
function markDlSeen() {
  dlSeenAt = Date.now();
  localStorage.setItem("sodium.dlSeenAt", String(dlSeenAt));
  scheduleConfigSave();
}

function saveDownloads() {
  storageSet("sodium.downloads", JSON.stringify(downloads.slice(0, 50)));
  scheduleConfigSave();
}

function sourceName(sourceId) {
  if (sourceId === "link-popup") return tr("dl.sourcePopup");
  if (sourceId === "sodium-update") return tr("dl.sourceUpdate");
  const s = services.find(x => x.id === sourceId);
  return s ? s.name : sourceId;
}

function fmtBytes(n) {
  if (typeof n !== "number" || n < 0) return "";
  const loc = currentLocale();
  if (n < 1024) return n + " B";
  if (n < 1024 * 1024) return (n / 1024).toLocaleString(loc, { maximumFractionDigits: 1 }) + " KB";
  if (n < 1024 * 1024 * 1024) return (n / (1024 * 1024)).toLocaleString(loc, { maximumFractionDigits: 1 }) + " MB";
  return (n / (1024 * 1024 * 1024)).toLocaleString(loc, { maximumFractionDigits: 2 }) + " GB";
}

function hideDlMenu() {
  dlMenu.hidden = true;
  el("dlMenuBtn").setAttribute("aria-expanded", "false");
}

// The #dlBtn dressing: aggregate ring while anything runs
// (sum of bytes over the downloads whose total is known),
// a count badge for the running set when bytes cannot be
// aggregated, and — when nothing runs — the same badge
// showing how many completed downloads are still unseen
// (v0.15.1, replacing the old "just finished" dot). Called
// on every progress event.
function renderDlBtn() {
  let run = 0, got = 0, tot = 0;
  for (const r of runningDownloads.values()) {
    if (r.status === "downloading") run++;
    if (r.total > 0) { got += r.received; tot += r.total; }
  }
  const ring = el("dlRing");
  const count = el("dlCount");
  if (tot > 0) {
    ring.hidden = false;
    count.hidden = true;
    const pct = Math.max(0, Math.min(1, got / tot));
    el("dlRingFill").style.strokeDashoffset = String(100.53 * (1 - pct));
  } else if (run > 0) {
    ring.hidden = true;
    count.hidden = false;
    count.textContent = String(run);
  } else {
    ring.hidden = true;
    const unseen = dlUnseenCount();
    if (unseen > 0) {
      count.hidden = false;
      count.textContent = unseen > 99 ? "99+" : String(unseen);
    } else count.hidden = true;
  }
}

// The top-bar pill follows the running set: one download
// shows its name and percent, several collapse to a count
// with the aggregate percent. (The pill's show/hide still
// rides the Tauri start/finish counter below.)
function renderDlPill() {
  if (activeDownloads === 0) return;
  const pill = el("dlPill");
  const rows = [...runningDownloads.values()].filter(r => r.status === "downloading");
  let got = 0, tot = 0;
  for (const r of rows) if (r.total > 0) { got += r.received; tot += r.total; }
  const pct = tot > 0 ? " — " + Math.floor((got / tot) * 100) + "%" : "";
  if (rows.length === 1) pill.textContent = tr("dl.pillOne", { name: rows[0].name || "file", pct });
  else if (rows.length > 1) pill.textContent = tr("dl.pillMany", { count: rows.length, pct });
  pill.hidden = false;
}

window.__TAURI__.event.listen("download-started", (e) => {
  activeDownloads += 1;
  const pill = el("dlPill");
  pill.textContent = tr("dl.pillStarting", { name: String(e.payload || "file") });
  pill.hidden = false;
});

// A service evicted while it was the active service (or the
// split companion) leaves a blank pane unless the UI clears
// its own pointers too (T7): Rust cleared its slots and says
// so here. Mirrors the active-clearing in setServiceDisabled.
window.__TAURI__.event.listen("service-evicted", async (e) => {
  const id = String(e.payload || "");
  if (!id) return;
  const evSlot = findServiceSlot(id);
  if (evSlot > 0) await clearSlot(evSlot);
  if (activeId === id) {
    if (splitOn) await exitSplit();
    activeId = null;
    if (localStorage.getItem("sodium.lastActive") === id) localStorage.removeItem("sodium.lastActive");
    scheduleConfigSave();
    el("activeName").textContent = "Ludiem";
    el("welcome").style.display = "";
    showZoom();
  }
  render();
});

window.__TAURI__.event.listen("download-finished", (e) => {
  const [path, sourceId, success] = e.payload || [];
  activeDownloads = Math.max(0, activeDownloads - 1);
  if (activeDownloads === 0) el("dlPill").hidden = true;
  if (success && path) {
    const name = String(path).split(/[\\/]/).pop();
    downloads.unshift({
      name, path: String(path), source: sourceId || "", time: Date.now(),
      status: "completed", size: dlFinalSize.get(String(path)) ?? null,
    });
    saveDownloads();
    // This path really came from the app's own download flow
    // in this session (T8): it may be opened or installed
    // from the history drawer. Imported or older entries are
    // never added here.
    sessionDownloadPaths.add(String(path));
    if (sourceId === "sodium-update") { installerPath = String(path); refreshUpdateButtons(); verifyInstaller(); }
    showToast(tr("dl.savedToast", { path }), path);
    // A running row for this path is done either way; the
    // observer's own "completed" may land a beat later and
    // finds nothing to do.
    for (const [id, r] of runningDownloads) {
      if (r.path === String(path)) runningDownloads.delete(id);
    }
    renderDlBtn();
    if (!dlPanel.hidden) renderDownloads();
  } else if (!success) {
    showToast(tr("dl.failedToast"));
  }
});

// Progress stream from Rust's observer. Terminal states:
// completed just retires the running row (history belongs
// to download-finished above); cancelled / interrupted
// write their history row here — but only for a download
// that actually had a row, so backing out of the Save As
// dialog leaves no trace.
window.__TAURI__.event.listen("download-progress", (e) => {
  const p = e.payload || {};
  if (!p.id || p.source === "sodium-update") return;
  const prev = runningDownloads.get(p.id);
  const now = Date.now();
  const speed = prev && now > prev.at && p.received >= prev.received
    ? (p.received - prev.received) / ((now - prev.at) / 1000)
    : (prev ? prev.speed : 0);
  if (p.status === "completed") {
    if (p.path) {
      dlFinalSize.set(String(p.path), p.received);
      // If download-finished already wrote the history
      // entry (it carries no size of its own), patch it in.
      const entry = downloads.find(d => d.path === String(p.path) && (d.status || "completed") === "completed" && !d.size);
      if (entry) { entry.size = p.received; saveDownloads(); }
    }
    runningDownloads.delete(p.id);
  } else if (p.status === "cancelled" || (p.status === "interrupted" && !p.can_resume)) {
    runningDownloads.delete(p.id);
    if (prev) {
      downloads.unshift({
        name: p.name || prev.name || "file", path: p.path || prev.path || "",
        source: p.source || "", time: now,
        status: p.status === "cancelled" ? "cancelled" : "failed",
        size: null, reason: p.reason || "",
      });
      saveDownloads();
      // A real download attempt in this session, even though
      // it ended early: its (partial) file may still be
      // opened from the row, like before (T8).
      if (p.path || prev.path) sessionDownloadPaths.add(String(p.path || prev.path));
    }
  } else {
    runningDownloads.set(p.id, {
      id: p.id, source: p.source || "", name: p.name || (prev && prev.name) || "file",
      path: p.path || (prev && prev.path) || "", received: p.received || 0,
      total: typeof p.total === "number" ? p.total : -1,
      status: p.status, canResume: !!p.can_resume, reason: p.reason || "",
      speed, at: now,
    });
  }
  renderDlBtn();
  renderDlPill();
  if (!dlPanel.hidden) renderDownloads();
});

// Retire a running row whose Rust-side operation is gone
// for good (v0.16.1). Two roads lead here: Rust emits
// "download-orphaned" when it drops a tracked download
// because its source webview was destroyed, and the
// drawer-open reconciliation below reaches the same
// conclusion from download_live_ids. Either way the row
// moves to history as failed — never a zombie sitting in
// "Sedang berjalan" with buttons aimed at nothing (the
// frozen popup download: before this fix, closing the
// link popup dropped the operation silently and Jeda /
// Batal became clicks that did nothing, forever).
function retireOrphanedDownload(id, status, reason) {
  const prev = runningDownloads.get(id);
  if (!prev) return;
  runningDownloads.delete(id);
  // download-finished will never arrive for this one, so
  // settle the pill counter here like it does there.
  activeDownloads = Math.max(0, activeDownloads - 1);
  if (activeDownloads === 0) el("dlPill").hidden = true;
  downloads.unshift({
    name: prev.name || "file", path: prev.path || "",
    source: prev.source || "", time: Date.now(),
    status, size: null, reason: reason || "",
  });
  saveDownloads();
  renderDlBtn();
  renderDlPill();
  if (!dlPanel.hidden) renderDownloads();
}
window.__TAURI__.event.listen("download-orphaned", (e) => {
  retireOrphanedDownload(String(e.payload || ""), "failed", "Sumber unduhan ditutup");
});

// Reconciliation when the drawer opens (v0.16.1): ask
// Rust which downloads it still holds a live operation
// for and retire every running row that is not among
// them. Belt-and-braces next to the orphaned event — a
// row whose operation vanished through any path is
// caught here at the latest when the user looks.
async function reconcileRunningDownloads() {
  const live = await invoke("download_live_ids").catch(() => null);
  if (!Array.isArray(live)) return;
  const liveSet = new Set(live.map(String));
  for (const id of [...runningDownloads.keys()]) {
    if (!liveSet.has(id)) retireOrphanedDownload(id, "failed", "Sumber unduhan ditutup");
  }
}

async function refreshDlExistence() {
  const paths = [...new Set(downloads.map(d => d.path).filter(Boolean))];
  if (!paths.length) return;
  const res = await invoke("files_exist", { paths }).catch(() => null);
  if (!Array.isArray(res)) return;
  let changed = false;
  paths.forEach((p, i) => {
    if (dlExist.get(p) !== res[i]) { dlExist.set(p, res[i]); changed = true; }
  });
  if (changed && !dlPanel.hidden) renderDownloads();
}

function dlActBtn(label, fn) {
  const b = document.createElement("button");
  b.className = "dlActBtn";
  b.textContent = label;
  b.addEventListener("click", fn);
  return b;
}

// Icon-only actions for history rows (folder / trash),
// Feather paths drawn the same way as MG_ICONS/QUICK_ICONS.
const DL_ICONS = {
  folder: '<path d="M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z"/>',
  trash: '<path d="M3 6h18"/><path d="M8 6V4a1 1 0 0 1 1-1h6a1 1 0 0 1 1 1v2"/><path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6"/><path d="M10 11v6"/><path d="M14 11v6"/>',
};
function dlIconBtn(icon, cls, label, fn) {
  const b = document.createElement("button");
  b.type = "button";
  b.className = "dlIconBtn" + (cls ? " " + cls : "");
  b.title = label;
  b.setAttribute("aria-label", label);
  b.innerHTML = '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' + DL_ICONS[icon] + "</svg>";
  b.addEventListener("click", fn);
  return b;
}

function renderDownloads() {
  const list = el("dlList");
  list.innerHTML = "";
  const running = [...runningDownloads.values()].reverse();
  if (!running.length && !downloads.length) {
    const d = document.createElement("div");
    d.className = "dlEmpty";
    d.textContent = tr("dl.empty");
    list.appendChild(d);
    return;
  }
  if (running.length) {
    const h = document.createElement("div");
    h.className = "inboxGroupHead";
    h.textContent = tr("dl.inProgress");
    list.appendChild(h);
    for (const r of running) {
      const row = document.createElement("div");
      row.className = "dlRow dlRowCol";
      const info = document.createElement("div");
      info.className = "dlInfo";
      const name = document.createElement("div");
      name.className = "dlName";
      name.textContent = r.name;
      if (r.path) name.title = r.path;
      const meta = document.createElement("div");
      meta.className = "dlMeta";
      const src = sourceName(r.source);
      if (r.status === "paused") meta.textContent = tr("dl.metaPaused", { src, got: fmtBytes(r.received) });
      else if (r.status === "interrupted") meta.textContent = tr("dl.metaInterrupted", { src, reason: r.reason ? " — " + r.reason : "", got: fmtBytes(r.received) });
      else if (r.total > 0) {
        meta.textContent = tr("dl.metaProgress", {
          src,
          got: fmtBytes(r.received),
          total: fmtBytes(r.total),
          speed: r.speed > 0 ? tr("dl.metaSpeed", { speed: fmtBytes(Math.round(r.speed)) }) : "",
        });
      } else {
        meta.textContent = tr("dl.metaDownloaded", { src, got: fmtBytes(r.received) });
      }
      info.append(name, meta);
      const bar = document.createElement("div");
      bar.className = "dlBar";
      const fill = document.createElement("div");
      fill.className = "dlBarFill";
      if (r.status === "downloading" && r.total > 0) {
        fill.style.transform = "scaleX(" + Math.max(0, Math.min(100, (r.received / r.total) * 100)) / 100 + ")";
      } else if (r.status === "downloading") {
        fill.classList.add("indet");
      } else {
        // Paused / interrupted: the bar freezes where it was.
        fill.style.transform = "scaleX(" + (r.total > 0 ? Math.max(0, Math.min(100, (r.received / r.total) * 100)) / 100 : 0) + ")";
      }
      bar.appendChild(fill);
      const acts = document.createElement("div");
      acts.className = "dlActs";
      if (r.status === "downloading") {
        acts.appendChild(dlActBtn(tr("dl.pause"), () => invoke("download_pause", { id: r.id })
          .catch(() => showToast(tr("dl.pauseFail")))));
      }
      if ((r.status === "paused" || r.status === "interrupted") && r.canResume) {
        acts.appendChild(dlActBtn(tr("dl.resume"), () => invoke("download_resume", { id: r.id })
          .catch(() => showToast(tr("dl.resumeFail")))));
      }
      // Batal always retires the row (v0.16.1): when Rust
      // reports the operation is already gone, the row is
      // retired locally as cancelled instead of the click
      // landing nowhere.
      acts.appendChild(dlActBtn(tr("common.cancel"), () => invoke("download_cancel", { id: r.id })
        .catch(() => retireOrphanedDownload(r.id, "cancelled", ""))));
      row.append(info, bar, acts);
      list.appendChild(row);
    }
  }
  // History under day heads, reusing the notification
  // drawer's grouping helpers (v0.11.1).
  let lastDay = null;
  for (const d of downloads) {
    const key = inboxDayKey(d.time);
    if (key !== lastDay) {
      lastDay = key;
      const h = document.createElement("div");
      h.className = "inboxGroupHead";
      h.textContent = inboxDayLabel(d.time);
      list.appendChild(h);
    }
    const status = d.status || "completed";
    const missing = d.path ? dlExist.get(d.path) === false : false;
    // History rows share the running rows' stacked shape:
    // the name gets the full row width instead of being
    // squeezed by three text buttons. There is no "Buka
    // file" button anymore — clicking the name opens the
    // file — and folder / delete are icon-only buttons on
    // the actions row, where Jeda/Batal sit on running rows.
    const row = document.createElement("div");
    row.className = "dlRow dlRowCol" + (missing ? " stale" : "");
    const info = document.createElement("div");
    info.className = "dlInfo";
    const name = document.createElement("div");
    name.className = "dlName";
    name.textContent = d.name;
    // The name opens the file whenever the file is actually
    // there — any status (a failed row's partial file counts);
    // a missing file's name stays plain text.
    const canOpen = !!d.path && !missing;
    if (canOpen) {
      name.classList.add("dlNameLink");
      name.title = tr("dl.openFile");
      name.setAttribute("role", "button");
      name.tabIndex = 0;
      const openIt = () => {
        // T8: only a file this session actually downloaded may
        // be opened from here. Older or imported history rows
        // can point anywhere on disk; open those from Explorer.
        if (!sessionDownloadPaths.has(d.path)) { showToast(tr("dl.sessionOnly")); return; }
        invoke("open_file", { path: d.path }).catch(() => {});
      };
      name.addEventListener("click", openIt);
      name.addEventListener("keydown", (e) => {
        if (e.key === "Enter" || e.key === " ") { e.preventDefault(); openIt(); }
      });
    } else if (d.path) {
      name.title = d.path;
    }
    const meta = document.createElement("div");
    meta.className = "dlMeta";
    let metaText = sourceName(d.source)
      + (d.size ? " · " + fmtBytes(d.size) : "")
      + " · " + new Date(d.time).toLocaleString(currentLocale());
    if (status === "failed") metaText += tr("dl.statusFailed", { reason: d.reason ? " — " + d.reason : "" });
    if (status === "cancelled") metaText += tr("dl.statusCancelled");
    if (missing) metaText += tr("dl.statusMissing");
    meta.textContent = metaText;
    if (status === "failed") meta.classList.add("dlStatusFail");
    info.append(name, meta);
    const acts = document.createElement("div");
    acts.className = "dlActs";
    if ((status === "completed" && !missing) || (status === "failed" && d.path && !missing)) {
      acts.appendChild(dlIconBtn("folder", "", tr("dl.openFolder"), () => {
        // S31: same session gate as open_file — only a file this
        // session actually downloaded may have its folder revealed.
        if (!sessionDownloadPaths.has(d.path)) { showToast(tr("dl.sessionOnly")); return; }
        invoke("reveal_file", { path: d.path }).catch(() => {});
      }));
    }
    acts.appendChild(dlIconBtn("trash", "danger", tr("common.delete"), () => {
      downloads = downloads.filter(x => x !== d);
      saveDownloads();
      renderDownloads();
    }));
    row.append(info, acts);
    list.appendChild(row);
  }
}

// Opening the downloads drawer, shared by the top-bar
// button and the command palette (v0.16.0). Opening marks
// every completed download as seen (v0.15.1): the badge
// count clears.
function openDownloads() {
  markDlSeen();
  renderDlBtn();
  renderDownloads();
  refreshDlExistence();
  reconcileRunningDownloads();
  openPanel(dlPanel);
}
el("dlBtn").addEventListener("click", () => {
  if (!dlPanel.hidden) { closePanels(); return; }
  openDownloads();
});
el("dlClose").addEventListener("click", closePanels);
el("dlMenuBtn").addEventListener("click", () => {
  const show = dlMenu.hidden;
  if (show) {
    dlMenu.hidden = false;
    el("dlMenuBtn").setAttribute("aria-expanded", "true");
    // S20: the arrow-key handler only works on a focused menu —
    // put focus on its first item when it opens.
    const first = dlMenu.querySelector(".popItem:not([disabled])");
    if (first) first.focus();
  } else {
    hideDlMenu();
  }
});
// "Bersihkan yang selesai": only the completed entries go,
// as the label promises — failed and cancelled rows stay,
// they are the ones a user may still want to inspect.
// Entries without a status read as "completed" everywhere
// else in this drawer, so they go too. Running downloads
// are not history and stay untouched.
el("dlClearDone").addEventListener("click", () => {
  hideDlMenu();
  if (!downloads.length) return;
  downloads = downloads.filter(d => (d.status || "completed") !== "completed");
  saveDownloads();
  renderDownloads();
});

// Notification drawer (v0.11.0, Jalur B tahap 2; drawer
// redesign v0.11.1 after the UI research of 28 Nov): every
// page notification the bridge script records, across all
// services, in one right-side drawer. Rust persists the
// store (notifications.json); this side mirrors it for
// rendering. "Unread" = entries that arrived since the
// drawer was last opened; the watermark lives in
// localStorage and rides the config mirror like every other
// durable setting. The drawer only ever shows what the
// page-side hooks caught — a notification born purely
// inside a service worker can slip past it (the Windows
// toasts are unaffected either way).
//
// v0.11.1 shape (the approved research package): the drawer
// PUSHES the active service in single mode and overlays the
// right pane in split mode — Rust owns that geometry through
// Rust owns that geometry through set_drawer_open, driven from the shared panel machinery
// (openPanel / closePanels) so every open/close path restores
// the service rect. Unread entries keep a per-item dot for
// the whole open session: the set is snapshotted BEFORE the
// watermark moves (inboxUnreadSnapshot), so the badge can
// clear immediately while the dots stay until the next open.
let inboxItems = [];
let inboxSeenAt = parseInt(localStorage.getItem("sodium.notifSeenAt") || "0", 10) || 0;
let drawerOpen = false;
let inboxUnreadSnapshot = new Set();

function hideInboxMenu() {
  inboxMenu.hidden = true;
  el("inboxMenuBtn").setAttribute("aria-expanded", "false");
}

function inboxUnreadCount() {
  return inboxItems.reduce((n, x) => n + (x.at_ms > inboxSeenAt ? 1 : 0), 0);
}
function renderInboxBadge(popped) {
  const bd = el("inboxBadge");
  // Mode Senyap (v0.13.0): the badge is not drawn while
  // silence is effective; the count and the watermark keep
  // running underneath and it reappears as it was.
  if (muteOnNow()) { bd.hidden = true; return; }
  const n = inboxUnreadCount();
  if (!n) { bd.hidden = true; return; }
  bd.hidden = false;
  bd.textContent = n > 99 ? "99+" : String(n);
  if (popped) popBadge(bd);
}
function saveInboxSeenAt() {
  localStorage.setItem("sodium.notifSeenAt", String(inboxSeenAt));
  scheduleConfigSave();
}

// "5 mnt lalu" while it is fresh; a plain date + time once it
// is a day old, when a relative label stops meaning anything.
function relTimeNotif(ms) {
  const diff = Date.now() - ms;
  if (diff < 60 * 1000) return tr("inbox.justNow");
  if (diff < 60 * 60 * 1000) return tr("inbox.minAgo", { n: Math.floor(diff / 60000) });
  if (diff < 24 * 60 * 60 * 1000) return tr("inbox.hourAgo", { n: Math.floor(diff / 3600000) });
  return new Date(ms).toLocaleString(currentLocale(), { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
}

// Day grouping for the drawer list (v0.11.1): "Hari ini" and
// "Kemarin" by local calendar day, a full id-ID date after
// that. Entries arrive newest-first, so equal keys are always
// adjacent and a header goes in whenever the key changes.
function inboxDayKey(ms) {
  const d = new Date(ms);
  return d.getFullYear() + "-" + d.getMonth() + "-" + d.getDate();
}
function inboxDayLabel(ms) {
  const startOf = (x) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime();
  const days = Math.round((startOf(new Date()) - startOf(new Date(ms))) / 86400000);
  if (days <= 0) return tr("inbox.today");
  if (days === 1) return tr("inbox.yesterday");
  return new Date(ms).toLocaleDateString(currentLocale(), { day: "numeric", month: "long", year: "numeric" });
}

function renderInbox() {
  const list = el("inboxList");
  list.innerHTML = "";
  if (!inboxItems.length) {
    const wrap = document.createElement("div");
    wrap.className = "inboxEmpty";
    const ic = document.createElement("span");
    ic.className = "inboxEmptyIcon";
    ic.innerHTML = '<svg viewBox="0 0 24 24" width="40" height="40" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M22 12h-6l-2 3h-4l-2-3H2"/><path d="M5.45 5.11 2 12v6a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2v-6l-3.45-6.89A2 2 0 0 0 16.76 4H7.24a2 2 0 0 0-1.79 1.11z"/></svg>';
    const t = document.createElement("div");
    t.className = "inboxEmptyTitle";
    t.textContent = tr("inbox.emptyTitle");
    const sub = document.createElement("div");
    sub.className = "inboxEmptySub";
    sub.textContent = tr("inbox.emptySub");
    wrap.append(ic, t, sub);
    list.appendChild(wrap);
    return;
  }
  let lastDay = null;
  for (const n of inboxItems) {
    const key = inboxDayKey(n.at_ms);
    if (key !== lastDay) {
      lastDay = key;
      const h = document.createElement("div");
      h.className = "inboxGroupHead";
      h.textContent = inboxDayLabel(n.at_ms);
      list.appendChild(h);
    }
    const s = services.find(x => x.id === n.service_id);
    const unread = inboxUnreadSnapshot.has(n);
    const row = document.createElement("div");
    row.className = "inboxRow" + (unread ? " unread" : "");
    const ic = document.createElement("span");
    ic.className = "inboxIcon";
    if (s && s.img) {
      const im = document.createElement("img");
      im.src = s.img; im.alt = "";
      const f = imgFilter(s); if (f) im.style.filter = f;
      im.onerror = () => { im.replaceWith(iconVisual(s, 16)); if (s.color) ic.style.background = s.color; };
      ic.appendChild(im);
    } else if (s) {
      ic.appendChild(iconVisual(s, 16));
      if (s.color) ic.style.background = s.color;
    } else {
      // The owning service was deleted after the notification
      // arrived: the entry stays readable, just without a
      // live icon or a click target.
      const t = document.createElement("span");
      t.className = "txtIcon";
      t.textContent = n.service_id.slice(0, 2);
      ic.appendChild(t);
    }
    const main = document.createElement("div");
    main.className = "inboxMain";
    const head = document.createElement("div");
    head.className = "inboxHead";
    const svc = document.createElement("span");
    svc.className = "inboxSvc";
    svc.textContent = s ? s.name : n.service_id;
    const time = document.createElement("span");
    time.className = "inboxTime";
    time.textContent = relTimeNotif(n.at_ms);
    head.append(svc, time);
    if (unread) {
      const dot = document.createElement("span");
      dot.className = "inboxDot";
      dot.title = tr("inbox.unread");
      head.appendChild(dot);
    }
    const title = document.createElement("div");
    title.className = "inboxTitle";
    title.textContent = n.title || tr("inbox.noTitle");
    main.append(head, title);
    if (n.body) {
      const body = document.createElement("div");
      body.className = "inboxBody";
      body.textContent = n.body;
      main.appendChild(body);
    }
    row.append(ic, main);
    if (s && !disabled.has(s.id)) {
      row.classList.add("clickable");
      row.title = tr("inbox.openSvc", { name: s.name });
      // The same path as a sidebar click: switchTo carries
      // the split-swap semantics and closes the panels (which
      // restores the service rect the drawer pushed).
      row.addEventListener("click", () => switchTo(s));
    }
    list.appendChild(row);
  }
}

async function openInbox() {
  // Snapshot the unread set BEFORE the watermark moves: the
  // badge clears as soon as the drawer opens (as before), but
  // these entries keep their dot + tint for the whole open
  // session and only lose them on the NEXT open (v0.11.1,
  // research decision D3). Entries arriving while the drawer
  // is open are never in the snapshot, so they get no dot.
  inboxUnreadSnapshot = new Set(inboxItems.filter(x => x.at_ms > inboxSeenAt));
  renderInbox();
  await openPanel(inboxPanel);
  // Opening the drawer reads everything in it: the watermark
  // moves to the newest entry and the badge clears.
  if (inboxItems.length) inboxSeenAt = Math.max(inboxSeenAt, inboxItems[0].at_ms);
  saveInboxSeenAt();
  renderInboxBadge(false);
}

el("inboxBtn").addEventListener("click", () => {
  if (!inboxPanel.hidden) { closePanels(); return; }
  openInbox();
});
el("inboxClose").addEventListener("click", closePanels);
el("inboxMenuBtn").addEventListener("click", () => {
  const show = inboxMenu.hidden;
  if (show) {
    inboxMenu.hidden = false;
    el("inboxMenuBtn").setAttribute("aria-expanded", "true");
    // S20: the arrow-key handler only works on a focused menu —
    // put focus on its first item when it opens.
    const first = inboxMenu.querySelector(".popItem:not([disabled])");
    if (first) first.focus();
  } else {
    hideInboxMenu();
  }
});
// "Tandai semua dibaca": moves the watermark and drops the
// dots in the open drawer — the entries themselves stay.
el("inboxMarkRead").addEventListener("click", () => {
  hideInboxMenu();
  if (inboxItems.length) inboxSeenAt = Math.max(inboxSeenAt, inboxItems[0].at_ms);
  inboxUnreadSnapshot = new Set();
  saveInboxSeenAt();
  renderInboxBadge(false);
  renderInbox();
});
el("inboxClear").addEventListener("click", () => {
  hideInboxMenu();
  if (!inboxItems.length) return;
  openConfirm({
    title: tr("inbox.clearConfirmTitle"),
    body: tr("inbox.clearConfirmBody"),
    okLabel: tr("inbox.clear"),
    returnTo: inboxPanel,
    onOk: async () => {
      await invoke("notifications_clear").catch(() => {});
      inboxItems = [];
      renderInboxBadge(false);
      await openInbox();
    },
  });
});

// New entries arrive live from Rust: the badge ticks up, and
// an open drawer re-renders (its entries are read by
// definition, so the watermark follows along; the new entry
// is not in the unread snapshot, so it gets no dot).
window.__TAURI__.event.listen("notif-added", (e) => {
  const n = e.payload;
  if (!n || typeof n.at_ms !== "number") return;
  inboxItems.unshift(n);
  if (inboxItems.length > 200) inboxItems.length = 200;
  if (!inboxPanel.hidden) {
    inboxSeenAt = Math.max(inboxSeenAt, n.at_ms);
    saveInboxSeenAt();
    renderInbox();
  }
  renderInboxBadge(true);
});

// A pointerdown on a service page while a drawer is open
// (v0.12.2; any drawer since v0.14.0): the bridge reports
// the press, Rust gates it on the drawer flag (the page
// itself never learns the drawer state) and forwards it
// here. Closing goes through closePanels — the same path
// as the drawer's X button and Escape — so the service
// rect the drawer pushed is restored by
// set_drawer_open(false) exactly as usual.
window.__TAURI__.event.listen("page-pointer", () => {
  if (drawerOpen) closePanels();
});

invoke("notifications_list").then((list) => {
  inboxItems = Array.isArray(list) ? list : [];
  renderInboxBadge(false);
}).catch(() => {});
// A fresh UI always starts with the drawers closed: reset
// the Rust flag so a UI reload mid-drawer cannot strand the
// active service in its shrunken rect (v0.11.1).
invoke("set_drawer_open", { open: false }).catch(() => {});
el("reloadBtn").addEventListener("click", () => { invoke("reload_service").catch(() => {}); });

// Bell button (v0.8.5): toggles the notification menu for the
// active service. The menu is a panel like the others — opening
// it hides the service webviews — but anchored under the button
// and clamped to the viewport; outside clicks, Escape and
// service switches close it via the shared panel machinery.
el("notifBtn").addEventListener("click", async () => {
  if (!notifMenu.hidden) { await closePanels(); return; }
  const s = services.find(x => x.id === activeId);
  if (!s) return;
  const mode = notifModeOf(s);
  for (const b of notifMenu.querySelectorAll(".popItem")) {
    const on = b.dataset.notifMode === mode;
    b.classList.toggle("on", on);
    b.setAttribute("aria-checked", on ? "true" : "false");
  }
  const r = el("notifBtn").getBoundingClientRect();
  const menuLeft = Math.max(8, Math.min(r.left, window.innerWidth - 224));
  notifMenu.style.left = menuLeft + "px";
  notifMenu.style.top = (r.bottom + 6) + "px";
  // The popover grows from the bell (v0.8.6): origin on the menu's
  // top edge, horizontally at the button's centre (the menu is
  // 208px wide; its left was clamped above, so recompute against
  // the final position).
  const originX = Math.max(0, Math.min(r.left + r.width / 2 - menuLeft, 208));
  notifMenu.style.transformOrigin = originX + "px 0px";
  await openPanel(notifMenu);
  // R32: openPanel resets aria-expanded for every panel change,
  // so set it after the open lands.
  el("notifBtn").setAttribute("aria-expanded", "true");
});
for (const b of notifMenu.querySelectorAll(".popItem")) {
  b.addEventListener("click", async () => {
    const s = services.find(x => x.id === activeId);
    if (s) {
      // Same storage semantics as the edit dialog: "allow" is
      // the absence of the field.
      if (b.dataset.notifMode === "default" || b.dataset.notifMode === "deny") s.notif = b.dataset.notifMode;
      else delete s.notif;
      store.save(services);
      pushNotifPolicy(s);
      refreshNotifBtn();
    }
    await closePanels();
  });
}

// ------------------------------------------------------------------
// Mode Senyap controls (v0.13.0): the moon button in the top
// bar opens the duration menu (the same popMenu pattern as
// the bell); the tray item arrives as a "mute-toggle" event
// and flips the manual silence as an until-off toggle; the
// full controls live in Pengaturan → Umum. A 30 s tick
// re-evaluates the effective state so schedule boundaries
// and expiring durations land on time.
el("muteBtn").addEventListener("click", async () => {
  if (!muteMenu.hidden) { await closePanels(); return; }
  el("muteMenuTitle").textContent = muteEff.on ? tr("topbar.muteActive", { status: muteStatusText() }) : tr("mute.title");
  const endItem = el("muteEndItem");
  endItem.hidden = !muteEff.manual;
  endItem.textContent = muteEff.manual && muteEff.sched ? tr("mute.endManual") : tr("mute.endNow");
  const r = el("muteBtn").getBoundingClientRect();
  const menuLeft = Math.max(8, Math.min(r.left, window.innerWidth - 224));
  muteMenu.style.left = menuLeft + "px";
  muteMenu.style.top = (r.bottom + 6) + "px";
  const originX = Math.max(0, Math.min(r.left + r.width / 2 - menuLeft, 208));
  muteMenu.style.transformOrigin = originX + "px 0px";
  await openPanel(muteMenu);
  // R32: openPanel resets aria-expanded for every panel change,
  // so set it after the open lands.
  el("muteBtn").setAttribute("aria-expanded", "true");
});
for (const b of muteMenu.querySelectorAll("[data-mute-dur]")) {
  b.addEventListener("click", async () => {
    startManualMute(b.dataset.muteDur);
    await closePanels();
  });
}
el("muteEndItem").addEventListener("click", async () => {
  endManualMute();
  await closePanels();
});
window.__TAURI__.event.listen("mute-toggle", () => {
  if (muteEff.manual) endManualMute();
  else startManualMute("on");
});
setInterval(evaluateMute, 30000);

// "Bebaskan RAM" (v0.18.0): one tap closes every alive service
// except the active one, pinned ones, the split companion, and
// services with a download in flight — Rust reuses the eviction
// exemptions (free_ram), so the two paths cannot drift apart.
// Sessions survive in the profile folders, so a closed service
// re-opens in 1-3 s when picked again. The toast says the
// honest count, or that nothing was alive to close.
async function freeRam() {
  if (appLocked) return;
  try {
    const n = await invoke("free_ram");
    showToast(n > 0
      ? tr("settings.general.freeRamClosed", { count: n })
      : tr("settings.general.freeRamNone"));
  } catch { showToast(tr("settings.general.freeRamFail")); }
}
el("freeRamBtn").addEventListener("click", () => { freeRam(); });
// The tray menu's "Bebaskan RAM" arrives as a "free-ram" event
// (Rust forwards it, like tray-mute); same path as the button.
window.__TAURI__.event.listen("free-ram", () => { freeRam(); });

// Pengaturan → Umum: sync every Mode Senyap control from the
// stored model (called on panel paint, on resync, and after
// each change below, so the panel never shows a stale state).
function paintMuteSettings() {
  el("muteStatus").textContent = muteStatusText();
  el("muteStatus").classList.toggle("on", muteEff.on);
  el("muteStopBtn").hidden = !muteEff.manual;
  el("muteSchedOn").checked = muteCfg.schedOn;
  el("muteSchedStart").value = muteCfg.schedStart;
  el("muteSchedEnd").value = muteCfg.schedEnd;
  el("muteSchedDays").value = muteCfg.schedDays;
  el("muteSchedCustom").hidden = muteCfg.schedDays !== "custom";
  for (const c of el("muteSchedCustom").querySelectorAll("input[data-mute-day]")) {
    c.checked = muteCfg.schedCustom.includes(Number(c.dataset.muteDay));
  }
}
el("muteStartBtn").addEventListener("click", () => startManualMute(el("muteDurSel").value));
el("muteStopBtn").addEventListener("click", () => endManualMute());
el("muteSchedOn").addEventListener("change", () => {
  muteCfg.schedOn = el("muteSchedOn").checked;
  saveMuteCfg(); evaluateMute(); paintMuteSettings();
});
el("muteSchedStart").addEventListener("change", () => {
  if (/^\d{2}:\d{2}$/.test(el("muteSchedStart").value)) muteCfg.schedStart = el("muteSchedStart").value;
  saveMuteCfg(); evaluateMute(); paintMuteSettings();
});
el("muteSchedEnd").addEventListener("change", () => {
  if (/^\d{2}:\d{2}$/.test(el("muteSchedEnd").value)) muteCfg.schedEnd = el("muteSchedEnd").value;
  saveMuteCfg(); evaluateMute(); paintMuteSettings();
});
el("muteSchedDays").addEventListener("change", () => {
  muteCfg.schedDays = el("muteSchedDays").value;
  saveMuteCfg(); evaluateMute(); paintMuteSettings();
});
for (const c of el("muteSchedCustom").querySelectorAll("input[data-mute-day]")) {
  c.addEventListener("change", () => {
    muteCfg.schedCustom = [...el("muteSchedCustom").querySelectorAll("input[data-mute-day]")]
      .filter(x => x.checked).map(x => Number(x.dataset.muteDay));
    saveMuteCfg(); evaluateMute(); paintMuteSettings();
  });
}

// ------------------------------------------------------------------
// App lock (v0.15.0) — Kunci Aplikasi PIN, Opsi B. The UI owns
// the lock SCREEN and the triggers; the credential itself
// lives entirely in Rust (DPAPI blobs in config.json under
// "sodium.lock" — the PIN only ever crosses as a command
// argument and is never stored here). Triggers: the boot gate
// (initLockGate, called from init before any restore), the
// tray item / Alt+Shift+L / idle watcher (all arrive as the
// Rust "lock-app" event), and "Kunci sekarang" in Settings.
// While locked: services are hidden from Rust, Mode Senyap is
// forced on (lockMuteHold — the mute model itself is left
// untouched and restored on unlock), every panel open is
// refused (see openPanel), and the global-shortcut events are
// ignored below. Closing the window to the tray stays allowed;
// reopening it lands on this same screen.
let appLocked = false;
let lockConfigured = false;
let lockHelloOn = false;
let lockFails = 0;
let lockWaitUntil = 0;
let lockWaitTimer = null;
let deferredRestore = null; // boot restore, run on first unlock
let lockFormMode = null; // "setup" | "change" | "disable" | "hello"

function lockAutoMinutes() {
  const v = parseInt(localStorage.getItem("sodium.lockAuto") || "15", 10);
  return [0, 1, 5, 15, 30, 60].includes(v) ? v : 15;
}
// Lock trigger (v0.16.12): when the PIN lock activates —
// "startup" locks on every app open (the behaviour since
// v0.15.0), "idle" locks only after the idle delay. Default
// "startup" so existing PIN users see no silent change.
function lockTriggerMode() {
  const v = localStorage.getItem("sodium.lockTrigger") || "startup";
  return v === "idle" ? "idle" : "startup";
}
function pushLockIdle() {
  // The idle watcher only runs in "idle" mode; in "startup"
  // mode push 0 (off) so a watcher armed earlier stops firing.
  invoke("set_lock_idle", { minutes: lockTriggerMode() === "idle" ? lockAutoMinutes() : 0 }).catch(() => {});
}
// Lock note (S12, v0.17.2): the trigger and the duration look
// independent but can cancel each other out. Pure, so the
// logic test can cover it.
function lockNoteText(trigger, minutes) {
  if (trigger === "idle" && minutes === 0) return tr("settings.security.triggerWarnNever");
  if (trigger === "startup") return tr("settings.security.triggerNoteStartup");
  return "";
}
function paintLockNote() {
  const n = el("lockTriggerNote");
  if (!n) return;
  const text = lockNoteText(lockTriggerMode(), lockAutoMinutes());
  n.textContent = text;
  n.hidden = !text;
}

async function lockApp() {
  if (!lockConfigured || appLocked) return;
  appLocked = true;
  invoke("set_app_locked", { locked: true }).catch(() => {});
  // A leftover wrong-PIN pause from a previous lock cycle
  // must not greet the new one.
  if (lockWaitTimer) { clearInterval(lockWaitTimer); lockWaitTimer = null; }
  lockWaitUntil = 0;
  lockFails = 0;
  el("lockPin").disabled = false;
  el("lockUnlockBtn").disabled = false;
  await closePanels().catch(() => {});
  lockMuteHold = true;
  evaluateMute();
  el("lockPin").value = "";
  el("lockMsg").hidden = true;
  el("lockForgotText").hidden = true;
  el("lockHelloBtn").hidden = !lockHelloOn;
  el("lockScreen").hidden = false;
  await invoke("set_services_visible", { visible: false }).catch(() => {});
  el("lockPin").focus();
}

async function unlockApp() {
  if (!appLocked) return;
  appLocked = false;
  invoke("set_app_locked", { locked: false }).catch(() => {});
  lockFails = 0;
  lockMuteHold = false;
  evaluateMute();
  el("lockScreen").hidden = true;
  el("lockPin").value = "";
  await invoke("set_services_visible", { visible: true }).catch(() => {});
  if (deferredRestore) {
    const f = deferredRestore;
    deferredRestore = null;
    await f();
  }
}

// The boot gate: asked BEFORE the pinned services start and
// before the session restore, so a locked startup never shows
// a frame of chat content — the restore is deferred whole and
// runs on the first unlock instead.
async function initLockGate() {
  pushLockIdle();
  let st = null;
  try { st = await invoke("lock_status"); } catch { st = null; }
  lockConfigured = !!(st && st.configured);
  lockHelloOn = !!(st && st.hello_on);
  const lockBtn = el("lockBtn");
  if (lockBtn) {
    const label = lockConfigured ? tr("sidebar.lock") : tr("sidebar.lockSetup");
    lockBtn.title = label;
    lockBtn.setAttribute("aria-label", label);
  }
  if (!lockConfigured) return;
  // Lock trigger (v0.16.12): in "idle" mode the app opens
  // unlocked and only the idle watcher locks it later.
  if (lockTriggerMode() !== "startup") return;
  appLocked = true;
  invoke("set_app_locked", { locked: true }).catch(() => {});
  lockMuteHold = true;
  evaluateMute();
  el("lockHelloBtn").hidden = !lockHelloOn;
  el("lockScreen").hidden = false;
  await invoke("set_services_visible", { visible: false }).catch(() => {});
  el("lockPin").focus();
}

function lockMsg(text) {
  const m = el("lockMsg");
  m.textContent = text;
  m.hidden = false;
}
function shakePin() {
  const p = el("lockPin");
  p.classList.remove("shake");
  void p.offsetWidth;
  p.classList.add("shake");
  p.focus();
}
function paintLockWait() {
  const left = Math.ceil((lockWaitUntil - Date.now()) / 1000);
  if (left <= 0) {
    if (lockWaitTimer) { clearInterval(lockWaitTimer); lockWaitTimer = null; }
    el("lockMsg").hidden = true;
    el("lockPin").disabled = false;
    el("lockUnlockBtn").disabled = false;
    el("lockPin").focus();
    return;
  }
  el("lockPin").disabled = true;
  el("lockUnlockBtn").disabled = true;
  lockMsg(tr("lock.tooManyTries", { sec: left }));
}

async function tryUnlock() {
  if (!appLocked || Date.now() < lockWaitUntil) return;
  const pin = el("lockPin").value.trim();
  if (!/^\d{4,6}$/.test(pin)) { lockMsg(tr("lock.errPinWrongShort")); shakePin(); return; }
  let ok = false;
  try { ok = await invoke("lock_verify", { pin }); } catch { ok = false; }
  if (ok) { await unlockApp(); return; }
  lockFails += 1;
  el("lockPin").value = "";
  if (lockFails >= 5) {
    // Five wrong PINs: a flat 30 s pause (UI timer), the
    // package's only brute-force brake on the live screen —
    // the credential itself has no offline-fast hash to
    // attack (see the Rust lock block).
    lockFails = 0;
    lockWaitUntil = Date.now() + 30000;
    paintLockWait();
    lockWaitTimer = setInterval(paintLockWait, 500);
  } else {
    lockMsg(tr("lock.errPinWrongShort"));
    shakePin();
  }
}

async function tryHelloUnlock() {
  if (!appLocked) return;
  let ok = false;
  try { ok = await invoke("lock_hello_verify"); } catch { ok = false; }
  if (ok) { await unlockApp(); return; }
  lockMsg(tr("lock.helloFailed"));
}

el("lockUnlockBtn").addEventListener("click", tryUnlock);
el("lockHelloBtn").addEventListener("click", tryHelloUnlock);
el("lockPin").addEventListener("keydown", (e) => {
  if (e.key === "Enter") tryUnlock();
});
el("lockPin").addEventListener("input", () => {
  const p = el("lockPin");
  p.value = p.value.replace(/\D/g, "").slice(0, 6);
  // A 6-digit PIN submits itself on the last digit; shorter
  // PINs use Enter / the Buka button.
  if (p.value.length === 6) tryUnlock();
});
el("lockForgot").addEventListener("click", () => {
  el("lockForgotText").hidden = !el("lockForgotText").hidden;
});
// Tray "Kunci Sodium", Alt+Shift+L and the Rust idle watcher
// all arrive as this one event; lockApp no-ops when no PIN is
// configured or the app is already locked.
window.__TAURI__.event.listen("lock-app", () => { lockApp(); });

// Pengaturan → Keamanan: the lock controls (moved out of
// Umum in v0.15.1). Painted from the Rust
// credential state on every Settings paint; the PIN form is
// one inline form reused by setup / change / disable / hello
// (each mode shows only the fields it needs).
async function paintLockSettings() {
  let st = null;
  try { st = await invoke("lock_status"); } catch { st = null; }
  lockConfigured = !!(st && st.configured);
  lockHelloOn = !!(st && st.hello_on);
  el("lockOnToggle").checked = lockConfigured;
  el("lockControls").hidden = !lockConfigured;
  el("lockAutoSel").value = String(lockAutoMinutes());
  el("lockTriggerSel").value = lockTriggerMode();
  paintLockNote();
  // Sidebar lock button title follows the PIN state (v0.16.12):
  // "Kunci aplikasi" locks at once, "Atur kunci aplikasi" opens
  // the PIN setup. Placed before the early return below so it
  // updates even when no PIN is configured yet.
  const lockBtn = el("lockBtn");
  if (lockBtn) {
    const label = lockConfigured ? tr("sidebar.lock") : tr("sidebar.lockSetup");
    lockBtn.title = label;
    lockBtn.setAttribute("aria-label", label);
  }
  const helloToggle = el("lockHelloToggle");
  helloToggle.checked = lockHelloOn;
  const note = el("lockHelloNote");
  if (!lockConfigured) {
    // S22: the reason the toggle is dead must be visible —
    // "set a PIN first" is the actionable next step, and the
    // disabled switch itself gets a dimmed look (style.css).
    helloToggle.disabled = true;
    note.hidden = false;
    note.textContent = tr("settings.security.helloNeedPin");
    return;
  }
  let avail = false;
  try { avail = await invoke("lock_hello_available"); } catch { avail = false; }
  helloToggle.disabled = !avail && !lockHelloOn;
  if (!avail) {
    note.hidden = false;
    note.textContent = tr("settings.security.helloUnavailable");
  } else if (lockHelloOn) {
    note.hidden = true;
  } else {
    note.hidden = false;
    note.textContent = tr("settings.security.helloHint");
  }
}

function openLockForm(mode) {
  lockFormMode = mode;
  // The PIN form lives inside the "kunci" group, which starts
  // folded (T2): open the group first, or the form unhides
  // into a hidden container and focus lands on an invisible
  // input.
  openSetGroup("kunci");
  el("lockPinForm").hidden = false;
  el("lockFormErr").hidden = true;
  const old = el("lockOldPin"), nw = el("lockNewPin"), nw2 = el("lockNewPin2");
  old.value = ""; nw.value = ""; nw2.value = "";
  old.hidden = mode === "setup";
  nw.hidden = nw2.hidden = mode === "disable" || mode === "hello";
  (mode === "setup" ? nw : old).focus();
}
function closeLockForm() {
  lockFormMode = null;
  el("lockPinForm").hidden = true;
  paintLockSettings();
}
function lockFormError(text) {
  const e = el("lockFormErr");
  e.textContent = text;
  e.hidden = false;
}

async function saveLockForm() {
  const old = el("lockOldPin").value.trim();
  const nw = el("lockNewPin").value.trim();
  const nw2 = el("lockNewPin2").value.trim();
  const pinRe = /^\d{4,6}$/;
  try {
    if (lockFormMode === "setup") {
      if (!pinRe.test(nw)) return lockFormError(tr("lock.errPinFormat"));
      if (nw !== nw2) return lockFormError(tr("lock.errPinMismatch"));
      await invoke("lock_setup", { pin: nw });
      lockConfigured = true;
      showToast(tr("lock.toastEnabled"));
    } else if (lockFormMode === "change") {
      if (!pinRe.test(nw)) return lockFormError(tr("lock.errNewPinFormat"));
      if (nw !== nw2) return lockFormError(tr("lock.errPinMismatch"));
      const ok = await invoke("lock_change", { oldPin: old, newPin: nw });
      if (!ok) return lockFormError(tr("lock.errOldPinWrong"));
      showToast(tr("lock.toastChanged"));
    } else if (lockFormMode === "disable") {
      const ok = await invoke("lock_disable", { pin: old });
      if (!ok) return lockFormError(tr("lock.errPinWrong"));
      lockConfigured = false;
      lockHelloOn = false;
      showToast(tr("lock.toastDisabled"));
    } else if (lockFormMode === "hello") {
      const ok = await invoke("lock_hello_setup", { pin: old });
      if (!ok) return lockFormError(tr("lock.errPinWrong"));
      lockHelloOn = true;
      showToast(tr("lock.toastHelloEnabled"));
    } else {
      return;
    }
    lockFormMode = null;
    el("lockPinForm").hidden = true;
    paintLockSettings();
  } catch (err) {
    lockFormError(String(err));
  }
}

el("lockOnToggle").addEventListener("change", () => {
  if (el("lockOnToggle").checked && !lockConfigured) openLockForm("setup");
  else if (!el("lockOnToggle").checked && lockConfigured) openLockForm("disable");
});
el("lockChangeBtn").addEventListener("click", () => openLockForm("change"));
el("lockNowBtn").addEventListener("click", () => { lockApp(); });
// Arrow-key navigation in every popMenu (S11, v0.17.2): the
// menus carry role="menu", so ARIA expects Up/Down/Home/End,
// not just Tab. One delegated listener covers the notif, mute,
// and group menus alike.
function nextMenuIndex(items, current, dir) {
  if (!items.length) return -1;
  // No item focused yet: Down starts at the first, Up at the last.
  let i = current < 0 ? (dir > 0 ? -1 : 0) : current;
  for (let step = 0; step < items.length; step++) {
    i = (i + dir + items.length) % items.length;
    if (!items[i].disabled) return i;
  }
  return current;
}
document.addEventListener("keydown", (e) => {
  const menu = e.target && e.target.closest ? e.target.closest(".popMenu") : null;
  if (!menu || menu.hidden) return;
  const items = [...menu.querySelectorAll(".popItem")].filter(b => !b.disabled && b.offsetParent !== null);
  if (!items.length) return;
  const cur = items.indexOf(document.activeElement);
  let next = -1;
  if (e.key === "ArrowDown") next = nextMenuIndex(items, cur, 1);
  else if (e.key === "ArrowUp") next = nextMenuIndex(items, cur, -1);
  else if (e.key === "Home") next = 0;
  else if (e.key === "End") next = items.length - 1;
  else return;
  if (next >= 0) { e.preventDefault(); items[next].focus(); }
});

el("lockAutoSel").addEventListener("change", () => {
  localStorage.setItem("sodium.lockAuto", el("lockAutoSel").value);
  scheduleConfigSave();
  pushLockIdle();
  paintLockNote();
});
el("lockTriggerSel").addEventListener("change", () => {
  localStorage.setItem("sodium.lockTrigger", el("lockTriggerSel").value === "idle" ? "idle" : "startup");
  scheduleConfigSave();
  pushLockIdle();
  paintLockNote();
});
el("lockHelloToggle").addEventListener("change", async () => {
  if (el("lockHelloToggle").checked) {
    openLockForm("hello");
  } else {
    try { await invoke("lock_hello_disable"); } catch {}
    lockHelloOn = false;
    paintLockSettings();
  }
});
el("lockFormSave").addEventListener("click", saveLockForm);
el("lockFormCancel").addEventListener("click", closeLockForm);
for (const inp of [el("lockOldPin"), el("lockNewPin"), el("lockNewPin2")]) {
  inp.addEventListener("keydown", (e) => { if (e.key === "Enter") saveLockForm(); });
  inp.addEventListener("input", () => { inp.value = inp.value.replace(/\D/g, "").slice(0, 6); });
}

// ------------------------------------------------------------------
// Multi-pane split view controls (2, 3, and 4 panels + external Windows app dock)
el("splitBtn").addEventListener("click", async () => {
  if (!splitMenu.hidden) { await closePanels(); return; }
  const activeKey = splitOn ? splitLayout : "off";
  for (const b of splitMenu.querySelectorAll("[data-split-layout]")) {
    const on = b.dataset.splitLayout === activeKey;
    b.classList.toggle("on", on);
    b.setAttribute("aria-checked", on ? "true" : "false");
  }
  const r = el("splitBtn").getBoundingClientRect();
  const menuLeft = Math.max(8, Math.min(r.left, window.innerWidth - 250));
  splitMenu.style.left = menuLeft + "px";
  splitMenu.style.top = (r.bottom + 6) + "px";
  const originX = Math.max(0, Math.min(r.left + r.width / 2 - menuLeft, 230));
  splitMenu.style.transformOrigin = originX + "px 0px";
  await openPanel(splitMenu);
  el("splitBtn").setAttribute("aria-expanded", "true");
});
for (const b of splitMenu.querySelectorAll("[data-split-layout]")) {
  b.addEventListener("click", async () => {
    const target = b.dataset.splitLayout;
    await closePanels();
    await setSplitLayout(target);
  });
}

function wireSplitDivider(divEl, axis) {
  if (!divEl) return;
  divEl.addEventListener("pointerdown", (e) => {
    if (e.button !== 0 || !splitOn) return;
    e.preventDefault();
    divEl.classList.add("dragging");
    invoke("split_drag_start", { axis }).catch(() => divEl.classList.remove("dragging"));
  });
  divEl.addEventListener("pointerup", () => divEl.classList.remove("dragging"));
  divEl.addEventListener("dblclick", async () => {
    if (axis === "h") splitVRatio = 0.5;
    else if (axis === "v2") splitRatio2 = 0.5;
    else splitRatio = splitLayout === "3-col" ? (1 / 3) : 0.5;
    saveSplitPrefs();
    try { await invoke("split_set_ratios", { ratio: splitRatio, ratio2: splitRatio2, vratio: splitVRatio }); } catch {}
    layoutSplitChrome();
  });
  divEl.addEventListener("keydown", async (e) => {
    const isH = axis === "h";
    if (isH && e.key !== "ArrowUp" && e.key !== "ArrowDown") return;
    if (!isH && e.key !== "ArrowLeft" && e.key !== "ArrowRight") return;
    e.preventDefault();
    const delta = (e.key === "ArrowRight" || e.key === "ArrowDown") ? 0.025 : -0.025;
    if (axis === "h") splitVRatio = Math.min(0.9, Math.max(0.1, splitVRatio + delta));
    else if (axis === "v2") splitRatio2 = Math.min(0.9, Math.max(0.1, splitRatio2 + delta));
    else splitRatio = Math.min(0.9, Math.max(0.1, splitRatio + delta));
    saveSplitPrefs();
    try { await invoke("split_set_ratios", { ratio: splitRatio, ratio2: splitRatio2, vratio: splitVRatio }); } catch {}
    layoutSplitChrome();
  });
}
wireSplitDivider(el("splitDivV1"), "v1");
wireSplitDivider(el("splitDivV2"), "v2");
wireSplitDivider(el("splitDivH"), "h");

function applySplitRatiosPayload(p) {
  if (!p || typeof p !== "object") return;
  if (Number.isFinite(p.ratio) && p.ratio > 0 && p.ratio < 1) splitRatio = p.ratio;
  if (Number.isFinite(p.ratio2) && p.ratio2 > 0 && p.ratio2 < 1) splitRatio2 = p.ratio2;
  if (Number.isFinite(p.vratio) && p.vratio > 0 && p.vratio < 1) splitVRatio = p.vratio;
}
window.__TAURI__.event.listen("split-ratios", (e) => {
  applySplitRatiosPayload(e.payload);
  layoutSplitChrome();
});
window.__TAURI__.event.listen("split-drag-end", (e) => {
  applySplitRatiosPayload(e.payload);
  saveSplitPrefs();
  for (const id of ["splitDivV1", "splitDivV2", "splitDivH"]) {
    const d = el(id);
    if (d) d.classList.remove("dragging");
  }
  layoutSplitChrome();
});
window.__TAURI__.event.listen("split-external-closed", (e) => {
  const paneIdx = Number(e.payload);
  if (paneIdx >= 1 && paneIdx <= 3) {
    splitSlots[paneIdx - 1] = null;
    splitPicking[paneIdx - 1] = false;
    splitSlotRenderKeys[paneIdx - 1] = null;
    layoutSplitChrome();
    showToast(tr("split.extClosedToast", { num: paneIdx + 1 }));
  }
});
window.__TAURI__.event.listen("pane-focused", (e) => {
  const sid = typeof e.payload === "string" ? e.payload : "";
  if (!sid) return;
  if (sid === activeId || findServiceSlot(sid) > 0) {
    focusedServiceId = sid;
    showZoom();
  }
});
window.__TAURI__.event.listen("split-gate", (e) => {
  splitGateOk = !!e.payload;
  if (!splitGateOk && splitOn) {
    splitOn = false;
    splitPicking = [false, false, false];
    layoutSplitChrome();
  }
  refreshSplitBtn();
});
window.addEventListener("resize", () => layoutSplitChrome());

// ------------------------------------------------------------------
// First-open permission dialog (v0.8.8). WebView2 has no native
// permission prompt, so Sodium asks once itself: the first time a
// service is opened successfully and it has never been asked
// (permAsked absent), this centred modal offers Izinkan / Tolak
// for notifications, microphone and camera. Microphone and camera
// share the one media policy, so their two segmented rows move
// together. ANY way out of the dialog — Simpan, Escape, outside
// click, another panel taking over — saves the choices currently
// shown: openPanel and closePanels both call savePermChoices()
// before doing anything else, and it no-ops once saved.
let permSvc = null;
let permChoice = { notif: "allow", media: "allow" };
function openPermDialog(s) {
  permSvc = s;
  // Initial values come from the service's stored modes; the
  // dialog only knows Izinkan / Tolak, so a stored "default"
  // starts at Izinkan (the historical behaviour).
  permChoice = {
    notif: notifModeOf(s) === "deny" ? "deny" : "allow",
    media: mediaModeOf(s) === "deny" ? "deny" : "allow",
  };
  el("permTitle").textContent = tr("perm.titleFor", { name: s.name });
  paintPermDialog();
  openPanel(permPanel);
}
function paintPermDialog() {
  for (const b of permPanel.querySelectorAll("[data-perm-kind]")) {
    const on = permChoice[b.dataset.permKind] === b.dataset.permVal;
    b.classList.toggle("sel", on);
    b.setAttribute("aria-checked", on ? "true" : "false");
  }
}
function savePermChoices() {
  const s = permSvc;
  if (!s) return;
  permSvc = null;
  // Same storage semantics as the edit dialog: "allow" (and the
  // dialog's Izinkan) is the absence of the field.
  if (permChoice.notif === "deny") s.notif = "deny"; else delete s.notif;
  if (permChoice.media === "deny") s.media = "deny"; else delete s.media;
  s.permAsked = true;
  store.save(services);
  pushNotifPolicy(s);
  pushMediaPolicy(s);
  render();
}
for (const b of permPanel.querySelectorAll("[data-perm-kind]")) {
  b.addEventListener("click", () => {
    permChoice[b.dataset.permKind] = b.dataset.permVal;
    paintPermDialog();
  });
}
// R31: a radiogroup moves with the arrow keys — Tab enters the
// group once, arrows move within it (and choose, like a native
// radio group), following the S11 menu pattern.
for (const seg of permPanel.querySelectorAll(".permSeg")) {
  seg.addEventListener("keydown", (e) => {
    if (e.key !== "ArrowRight" && e.key !== "ArrowLeft" && e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
    const btns = [...seg.querySelectorAll("[data-perm-kind]")];
    const i = btns.indexOf(document.activeElement);
    if (i === -1) return;
    const dir = (e.key === "ArrowRight" || e.key === "ArrowDown") ? 1 : -1;
    const next = btns[(i + dir + btns.length) % btns.length];
    next.focus();
    next.click();
    e.preventDefault();
  });
}
el("permSave").addEventListener("click", async () => {
  savePermChoices();
  await closePanels();
});

// Update check against the public GitHub repo: the latest release
// is compared with the running version. The installer downloads
// inside Sodium (the UI webview has the same download handler as
// the service webviews); once it lands, the panel offers to run it.
let appVer = "";
let updateAssetUrl = "";
let updateReleaseUrl = ""; // S26: the release page, for "Buka di browser"
let updateAssetSha256 = ""; // S7: digest GitHub publishes for the setup asset
let pendingLatest = "";
let installerVerified = false; // S7: true only after the hash matched
function installerReady() {
  // The installer may only run from a file this session
  // actually downloaded (T8): installerPath can also be
  // restored from an old history entry, and an imported entry
  // can point it at any local .exe. A previous session's
  // installer must be downloaded again — a small price for
  // closing that hole.
  return !!installerPath
    && sessionDownloadPaths.has(installerPath)
    && downloads.some(d => d.source === "sodium-update" && d.path === installerPath);
}
function refreshUpdateButtons() {
  // S7: the Install button appears only when the installer
  // was downloaded this session AND its hash verified.
  const ready = installerReady() && installerVerified;
  el("updateInstall").hidden = !ready;
  // S26: with no setup.exe asset there is nothing to download —
  // hide the button instead of pointing it at a web page.
  el("updateDownload").hidden = ready || !updateAssetUrl;
}
// S7 (v0.17.2): verify the downloaded installer against the
// digest GitHub published for it. Install stays unavailable
// until the hash matches — or if no hash could be obtained.
function updateNote(text) {
  const n = el("updateNote");
  if (!n) return;
  n.textContent = text;
  n.hidden = !text;
}
async function verifyInstaller() {
  installerVerified = false;
  updateNote("");
  refreshUpdateButtons();
  if (!installerReady()) return;
  if (!updateAssetSha256) {
    updateNote(tr("update.noHash"));
    refreshUpdateButtons();
    return;
  }
  updateNote(tr("update.verifying"));
  try {
    const hash = String(await invoke("file_sha256", { path: installerPath })).toLowerCase();
    installerVerified = hash === updateAssetSha256;
    updateNote(installerVerified
      ? tr("update.hashOk")
      : tr("update.hashMismatch"));
  } catch {
    updateNote(tr("update.hashErr"));
  }
  refreshUpdateButtons();
}
// Persistent dot on the top-bar update button while a newer
// version is known to exist: it survives the panel being closed
// and only clears once Sodium is up to date again.
function refreshUpdateDot() {
  el("updateDot").hidden = !pendingLatest;
}
function versionNewer(latest, current) {
  const a = String(latest).split(".").map(n => parseInt(n, 10) || 0);
  const b = String(current).split(".").map(n => parseInt(n, 10) || 0);
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    if ((a[i] || 0) !== (b[i] || 0)) return (a[i] || 0) > (b[i] || 0);
  }
  return false;
}

const LUDIEM_GITHUB_REPO = "rakamartha/Ludiem";
const LUDIEM_RELEASES_URL = "https://github.com/" + LUDIEM_GITHUB_REPO + "/releases";
let updateCheckBusy = false;

function setUpdateStatusText(text) {
  const st = el("settingsUpdateStatus");
  if (!st) return;
  st.textContent = text || "";
  st.hidden = !text;
}

function showUpdateInfoDialog(title, body, releaseUrl) {
  updateAssetUrl = "";
  updateAssetSha256 = "";
  updateReleaseUrl = releaseUrl || LUDIEM_RELEASES_URL;
  el("updateTitle").textContent = title;
  el("updateBody").textContent = body;
  updateNote("");
  el("updateLater").textContent = tr("common.close");
  el("updateDownload").hidden = true;
  el("updateInstall").hidden = true;
  el("updateBrowser").hidden = !updateReleaseUrl;
  openPanel(updatePanel);
}

async function checkUpdate(manual) {
  if (updateCheckBusy) return;
  updateCheckBusy = true;
  const verLabel = appVer || "0.1.0";
  const btnTop = el("updateBtn");
  const btnSet = el("settingsUpdateBtn");
  if (manual) {
    if (btnTop) btnTop.disabled = true;
    if (btnSet) btnSet.disabled = true;
    setUpdateStatusText(tr("update.checking"));
    showToast(tr("update.checking"));
  }
  const ctrl = typeof AbortController === "function" ? new AbortController() : null;
  const timer = ctrl ? setTimeout(() => ctrl.abort(), 10000) : null;
  try {
    const res = await fetch("https://api.github.com/repos/" + LUDIEM_GITHUB_REPO + "/releases/latest", {
      headers: { "Accept": "application/vnd.github+json" },
      signal: ctrl ? ctrl.signal : undefined,
    });
    if (res.status === 404) {
      pendingLatest = "";
      refreshUpdateDot();
      if (manual) {
        setUpdateStatusText(tr("update.noReleaseTitle") + " (v" + verLabel + ")");
        showUpdateInfoDialog(
          tr("update.noReleaseTitle"),
          tr("update.noReleaseBody", { ver: verLabel, repo: LUDIEM_GITHUB_REPO }),
          LUDIEM_RELEASES_URL
        );
      }
      return;
    }
    if (!res.ok) throw new Error("HTTP " + res.status);
    const rel = await res.json();
    // The fetch succeeded: only now is the check schedule consumed.
    // A failed check (offline at startup, say) must not burn the
    // day's slot the way the pre-v0.8.0 code did.
    localStorage.setItem("sodium.lastUpdateCheck", new Date().toDateString()); scheduleConfigSave();
    const latest = String(rel.tag_name || "").replace(/^v/, "");
    if (!latest) throw new Error("no version");
    if (!versionNewer(latest, verLabel)) {
      pendingLatest = "";
      refreshUpdateDot();
      if (manual) {
        setUpdateStatusText(tr("update.upToDate", { ver: verLabel }));
        showUpdateInfoDialog(
          tr("update.upToDateTitle"),
          tr("update.upToDateBody", { ver: verLabel, latest }),
          rel.html_url || LUDIEM_RELEASES_URL
        );
      }
      return;
    }
    const asset = (rel.assets || []).find(a => /setup\.exe$/i.test(a.name));
    // S7 (v0.17.2): no "first asset" fallback — only a setup
    // installer is accepted. The digest GitHub publishes for
    // the asset is the trust anchor for the Install button.
    // S26: no fallback to the release page — a Download button
    // that opens a web page is not a download. The release page
    // stays reachable through "Buka di browser" (updateReleaseUrl).
    updateAssetUrl = asset ? asset.browser_download_url : "";
    updateReleaseUrl = rel.html_url || LUDIEM_RELEASES_URL;
    updateAssetSha256 = asset && typeof asset.digest === "string"
      ? String(asset.digest).replace(/^sha256:/i, "").toLowerCase() : "";
    pendingLatest = latest;
    // An installer for this exact version may already sit in the
    // download history (e.g. downloaded in a previous session).
    if (!installerPath) {
      const d = downloads.find(x => x.source === "sodium-update" && x.name.includes(latest));
      if (d) installerPath = d.path;
    }
    el("updateLater").textContent = tr("update.later");
    el("updateBrowser").hidden = !updateReleaseUrl;
    refreshUpdateButtons();
    if (installerReady()) verifyInstaller();
    // S26: say plainly when the release carries no setup.exe —
    // the Download button is hidden, the browser link is the way.
    if (!asset) updateNote(tr("update.noAsset"));
    refreshUpdateDot();
    el("updateTitle").textContent = tr("update.versionAvailable", { ver: latest });
    el("updateBody").textContent = (rel.body || "").trim() || tr("update.noNotes");
    setUpdateStatusText(tr("update.versionAvailable", { ver: latest }));
    // Automatic checks only light the dot; the panel opens from the
    // button (or a manual check), never by popping up on its own.
    if (manual) openPanel(updatePanel);
  } catch (err) {
    if (manual) {
      const detail = err && err.name === "AbortError" ? "Timeout (10s)" : String((err && err.message) || err || "Network error");
      setUpdateStatusText(tr("update.checkFail"));
      showUpdateInfoDialog(
        tr("update.checkFailTitle"),
        tr("update.checkFailBody", { ver: verLabel, err: detail }),
        LUDIEM_RELEASES_URL
      );
    }
  } finally {
    if (timer) clearTimeout(timer);
    updateCheckBusy = false;
    if (btnTop) btnTop.disabled = false;
    if (btnSet) btnSet.disabled = false;
  }
}

// Automatic checks: once shortly after startup, then every 6 hours
// while Sodium keeps running — a release dropped mid-day is noticed
// without waiting for a restart or the next day.
function scheduleAutoUpdateChecks() {
  setTimeout(() => checkUpdate(false), 5000);
  setInterval(() => checkUpdate(false), 6 * 60 * 60 * 1000);
}

el("updateBtn").addEventListener("click", () => {
  if (pendingLatest) { openPanel(updatePanel); return; }
  checkUpdate(true);
});
el("updateLater").addEventListener("click", closePanels);
el("updateBrowser").addEventListener("click", () => {
  if (updateReleaseUrl) invoke("open_external", { url: updateReleaseUrl }).catch(() => {});
  closePanels();
});
el("updateDownload").addEventListener("click", () => {
  if (!updateAssetUrl) return;
  // Anchor navigation to the asset: GitHub serves it as an
  // attachment, so the UI webview's download handler takes over
  // (Save As dialog, progress pill, history) instead of navigating.
  const a = document.createElement("a");
  a.href = updateAssetUrl;
  document.body.appendChild(a);
  a.click();
  a.remove();
  closePanels();
});
el("updateInstall").addEventListener("click", async () => {
  if (!installerReady()) { showToast(tr("update.notDownloaded")); return; }
  if (!installerVerified) { showToast(tr("update.notVerified")); return; }
  // S30: re-hash at click time — the file may have been replaced
  // after the earlier verification. The fresh hash, not the
  // flag, decides whether the installer runs.
  await verifyInstaller();
  if (!installerVerified) { showToast(tr("update.verifyAbort")); return; }
  try {
    await invoke("run_installer", { path: installerPath });
  } catch {
    showToast(tr("update.runFail"));
  }
});

// YouTube adblock (v0.8.0): a small script maintained in the repo
// (adblock/youtube.js) and injected by Rust into YouTube service
// webviews at creation time. It updates independently of app
// releases: this UI periodically downloads the newest script from
// the repo, stores it in localStorage only (M1, 5 Des 2026: never
// mirrored to config.json, imported, or exported) and hands it to
// Rust via set_adblock_script. The copy bundled with
// the app is the fallback until a download succeeds. The on/off
// switch is global for every youtube.com service.
const ADBLOCK_BUNDLED_VERSION = "2.0.0";
const ADBLOCK_MANIFEST_URL = "https://raw.githubusercontent.com/" + LUDIEM_GITHUB_REPO + "/main/adblock/manifest.json";
const ADBLOCK_SCRIPT_URL = "https://raw.githubusercontent.com/" + LUDIEM_GITHUB_REPO + "/main/adblock/youtube.js";
// S6 (v0.17.2): the expected SHA-256 of the adblock script in
// the repo (adblock/youtube.js v2.0.0). A downloaded script
// whose hash does not match is refused, so a compromised repo
// or a corrupted download cannot inject code into YouTube
// webviews. Changing the script means shipping a new app
// release carrying the new hash (see BLUEPRINT §48).
const ADBLOCK_EXPECTED_SHA256 = "cb97f172e2e9ca01967e09ba11255b205982f177c13e22e517ca94b5305f2ae8";
async function sha256Hex(text) {
  if (!window.crypto || !crypto.subtle) throw new Error("no subtle crypto");
  const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return [...new Uint8Array(buf)].map(b => b.toString(16).padStart(2, "0")).join("");
}
let ytAdblockEnabled = localStorage.getItem("sodium.ytAdblock") !== "0";
function ytAdblockInfo() {
  try { return JSON.parse(localStorage.getItem("sodium.ytAdblockInfo") || "{}"); } catch { return {}; }
}
function saveYtAdblockInfo(info) {
  localStorage.setItem("sodium.ytAdblockInfo", JSON.stringify(info)); scheduleConfigSave();
}
function ytAdblockVersion() {
  const info = ytAdblockInfo();
  if (info.version && versionNewer(info.version, ADBLOCK_BUNDLED_VERSION)) return info.version;
  return ADBLOCK_BUNDLED_VERSION;
}
async function pushAdblockToRust() {
  try { await invoke("set_adblock_enabled", { enabled: ytAdblockEnabled }); } catch { /* older Rust */ }
  const script = localStorage.getItem("sodium.ytAdblockScript");
  if (!script) {
    const info = ytAdblockInfo();
    if (
      info.source === "downloaded" ||
      info.source === "Unduhan" ||
      (info.version && versionNewer(ADBLOCK_BUNDLED_VERSION, info.version))
    ) {
      info.version = ADBLOCK_BUNDLED_VERSION;
      delete info.source;
      saveYtAdblockInfo(info);
    }
    return;
  }
  // R41: the stored script may predate the hash pin (or have
  // been edited by hand) — verify it before handing it to Rust.
  // A mismatch is dropped and the version reset, so the next
  // check re-downloads; Rust keeps its bundled script meanwhile.
  try {
    if ((await sha256Hex(script)) !== ADBLOCK_EXPECTED_SHA256) {
      localStorage.removeItem("sodium.ytAdblockScript");
      const info = ytAdblockInfo();
      info.version = ADBLOCK_BUNDLED_VERSION;
      delete info.source;
      saveYtAdblockInfo(info);
      return;
    }
  } catch { return; }
  try { await invoke("set_adblock_script", { script }); } catch { /* older Rust */ }
}
async function checkYtAdblock(manual) {
  try {
    const res = await fetch(ADBLOCK_MANIFEST_URL);
    if (!res.ok) throw new Error("http " + res.status);
    const man = await res.json();
    const latest = String(man.version || "").trim();
    if (!latest) throw new Error("no version");
    const info = ytAdblockInfo();
    info.lastCheck = Date.now();
    if (versionNewer(latest, ytAdblockVersion())) {
      const sres = await fetch(ADBLOCK_SCRIPT_URL);
      if (!sres.ok) throw new Error("http " + sres.status);
      const text = await sres.text();
      if (!text || !text.includes("youtube.com")) throw new Error("bad script");
      // S6: the download is only trusted when its SHA-256
      // matches the hash pinned above; anything else is refused
      // before it is stored or handed to Rust.
      const hash = await sha256Hex(text);
      if (hash !== ADBLOCK_EXPECTED_SHA256) throw new Error("bad hash");
      localStorage.setItem("sodium.ytAdblockScript", text); scheduleConfigSave();
      info.version = latest;
      info.source = "downloaded";
      saveYtAdblockInfo(info);
      try { await invoke("set_adblock_script", { script: text }); } catch { /* older Rust */ }
      if (manual) showToast(tr("settings.adblock.updated", { ver: latest }));
    } else {
      saveYtAdblockInfo(info);
      if (manual) showToast(tr("settings.adblock.upToDate", { ver: ytAdblockVersion() }));
    }
  } catch (err) {
    if (manual) showToast(String(err && err.message) === "bad hash"
      ? tr("settings.adblock.badHash")
      : tr("settings.adblock.checkFail"));
  }
  if (!settingsPanel.hidden && settingsSectionName === "adblock") paintAdblockPanel();
}
function scheduleYtAdblockCheck() {
  const last = ytAdblockInfo().lastCheck || 0;
  if (Date.now() - last < 24 * 60 * 60 * 1000) return;
  setTimeout(() => checkYtAdblock(false), 7000);
}

// The adblock controls live in the Settings panel's Adblock
// section since v0.12.0 (the standalone panel is gone); the
// paint function below just fills its toggle + version meta.
function paintAdblockPanel() {
  const info = ytAdblockInfo();
  el("adblockToggle").checked = ytAdblockEnabled;
  const srcLabel = (info.source === "Unduhan" || info.source === "downloaded")
    ? tr("settings.adblock.sourceDownloaded")
    : tr("settings.adblock.sourceBundled");
  el("adblockVersion").textContent = "v" + ytAdblockVersion() + " (" + srcLabel + ")";
  el("adblockChecked").textContent = info.lastCheck ? new Date(info.lastCheck).toLocaleString(currentLocale()) : tr("settings.adblock.neverChecked");
}
el("adblockToggle").addEventListener("change", async () => {
  ytAdblockEnabled = el("adblockToggle").checked;
  localStorage.setItem("sodium.ytAdblock", ytAdblockEnabled ? "1" : "0"); scheduleConfigSave();
  try { await invoke("set_adblock_enabled", { enabled: ytAdblockEnabled }); } catch { /* older Rust */ }
});
el("adblockCheckBtn").addEventListener("click", () => checkYtAdblock(true));

// Read the version from the app so it cannot go stale.
window.__TAURI__.app.getVersion()
  .then(v => { appVer = v; el("appVersion").textContent = "Ludiem v" + v; el("settingsVersion").textContent = "Ludiem v" + v; })
  .catch(() => {});

// Unread badge counts from Rust (page-title watcher in each service
// webview). Only the affected tile's badge is updated (v0.8.6);
// popId still marks the tile whose count just rose so a full
// render (e.g. a service switch racing the event) pops it too.
let popId = null;
window.__TAURI__.event.listen("unread-changed", (e) => {
  const [id, count] = e.payload;
  const prev = unread.get(id) || 0;
  if (count > 0) unread.set(id, count); else unread.delete(id);
  if (count > prev) popId = id;
  updateBadge(id, count > prev);
});

// Ctrl+1..9 also arrives from Rust as a global shortcut while the
// Sodium window is focused (registered on window focus, released on
// blur), because keydown inside a service webview never reaches this UI.
// S25 (v0.17.2): one helper for "switch, or open the menu when
// the service is off" — the sidebar click, the JS shortcut, the
// palette and the global Rust shortcut all share it, so the
// S17 rule cannot drift apart again.
async function switchOrOpenCtx(s) {
  if (!s) return;
  if (disabled.has(s.id)) { await openCtx(s); return; }
  await switchTo(s);
}

window.__TAURI__.event.listen("shortcut-switch", (e) => {
  if (appLocked) return; // v0.15.0: all global shortcuts are dead while locked
  const s = services[Number(e.payload)];
  if (s) switchOrOpenCtx(s);
});

// Ctrl+Tab / Ctrl+Shift+Tab from Rust (global shortcut while the
// window is focused, v0.18.0): step through the services in
// sidebar order — the order set in Settings — NOT the
// most-recently-used order (Agung, 8 Des 2026). Wraps around
// (last to first, first to last); disabled services are skipped,
// and a service not yet alive opens when reached, like a
// sidebar click. Known trade-off (from the 7 Dec research):
// the global shortcut takes Ctrl+Tab from service pages that
// use it themselves; WhatsApp and Sheets do not.
function cycleStep(n, cur, dir) {
  return ((cur + dir) % n + n) % n;
}
window.__TAURI__.event.listen("shortcut-cycle", (e) => {
  if (appLocked) return; // v0.15.0: all global shortcuts are dead while locked
  const dir = Number(e.payload) >= 0 ? 1 : -1;
  const enabled = services.filter(s => !disabled.has(s.id));
  if (enabled.length < 2) return;
  let idx = enabled.findIndex(s => s.id === activeId);
  if (idx < 0) idx = dir > 0 ? -1 : 0;
  switchOrOpenCtx(enabled[cycleStep(enabled.length, idx, dir)]);
});

// Ctrl+, from Rust (global shortcut while the window is
// focused, v0.12.0): open the Settings panel.
window.__TAURI__.event.listen("shortcut-settings", () => { if (!appLocked) openSettings(); });

// "Mulai kelompok": right-clicking a named group separator in the
// sidebar opens this panel; confirming starts every (enabled)
// member hidden, then switches to the first one. switch_service's
// own eviction trims the alive set to the "Hidup bareng" limit.
let groupCtx = null;
async function openGroupPanel(name) {
  groupCtx = name;
  el("groupTitle").textContent = tr("svc.groupTitle", { name });
  await openPanel(groupPanel);
}
el("groupCancel").addEventListener("click", closePanels);
// Starting a group, shared by the group panel's confirm
// button and the command palette's "Mulai kelompok …"
// rows (v0.16.0): every enabled member starts hidden, then
// the first one is switched to. switch_service's own
// eviction trims the alive set to the "Hidup bareng" limit.
async function startGroup(name) {
  const members = services.filter(s => groupOf(s) === name && !disabled.has(s.id));
  await closePanels();
  for (const m of members) {
    if (m.id === activeId) continue;
    try { await invoke("start_service_hidden", { id: m.id, url: m.url }); } catch { /* ignore */ }
  }
  if (members.length) switchTo(members[0]);
}
el("groupStart").addEventListener("click", () => { if (groupCtx) startGroup(groupCtx); });

// Command palette (v0.16.0; the Quick Switcher grown up):
// Alt+Space (arriving from Rust as a global shortcut while
// the window is focused) opens one centred panel that finds
// SERVICES and runs app COMMANDS. Matching is a scored,
// case-insensitive subsequence ("fuzzy") — exact name >
// prefix > word boundary > scattered, with plain substring
// caught as a contiguous run — and the matched letters are
// bolded in the row. A leading ">" forces command-only mode.
// With an empty query the panel is a browse list: the
// Settings command first (the habit since v0.12.0), then up
// to five most recently used services, then the rest of the
// list. Every command rides a path that already exists (a
// UI function or an invoke) — the palette adds no Rust
// surface at all. Per-service quick actions live in the
// footer; see quickActionKeys for their trigger rule.
const quickList = el("quickList");
const quickSearch = el("quickSearch");
const quickActs = el("quickActs");
let quickRows = []; // { svc | cmd, row } entries currently shown (post-filter)
let quickSel = 0;
let quickAlive = new Set();
const QUICK_MAX_RESULTS = 12;

// --- Fuzzy matching ------------------------------------------
// { score, positions } for query in text (both already
// lowercased), or null when query is not a subsequence of
// text. Tiers: an exact match towers over everything, a
// prefix over a contiguous substring, that over hits on
// word boundaries (after a space / hyphen / slash, or at a
// letter<->digit seam), and scattered hits score by how
// tight and how early they land.
function fuzzyMatch(query, text) {
  if (!query) return { score: 0, positions: [] };
  if (query === text) {
    return { score: 100000, positions: [...text].map((_, i) => i) };
  }
  const positions = [];
  let ti = 0;
  for (let qi = 0; qi < query.length; qi++) {
    let found = -1;
    while (ti < text.length) {
      if (text[ti] === query[qi]) { found = ti; ti++; break; }
      ti++;
    }
    if (found < 0) return null;
    positions.push(found);
  }
  let score = 0;
  if (text.startsWith(query)) score += 50000;
  else if (text.includes(query)) score += 30000;
  let boundary = 0, runs = 0;
  for (let i = 0; i < positions.length; i++) {
    const p = positions[i];
    if (i > 0 && p === positions[i - 1] + 1) runs++;
    if (p === 0) { boundary++; continue; }
    const prev = text[p - 1], cur = text[p];
    if (/[\s\-_/]/.test(prev) || (/\d/.test(cur) && !/\d/.test(prev)) || (/\d/.test(prev) && !/\d/.test(cur))) boundary++;
  }
  score += boundary * 4000 + runs * 1200;
  const span = positions[positions.length - 1] - positions[0] + 1;
  score -= (span - query.length) * 150 + positions[0] * 100 + text.length;
  return { score, positions };
}

// A fragment of `text` with the matched characters wrapped
// in <b>. Positions index the original text; matching ran
// on its lowercase form (same length for the names and
// labels Sodium deals with).
function highlightedText(text, positions) {
  const frag = document.createDocumentFragment();
  if (!positions || !positions.length) {
    frag.appendChild(document.createTextNode(text));
    return frag;
  }
  const set = new Set(positions);
  let run = "", runBold = null;
  const flush = () => {
    if (!run) return;
    if (runBold) {
      const b = document.createElement("b");
      b.textContent = run;
      frag.appendChild(b);
    } else {
      frag.appendChild(document.createTextNode(run));
    }
    run = "";
  };
  for (let i = 0; i < text.length; i++) {
    const bold = set.has(i);
    if (runBold === null || bold === runBold) { run += text[i]; runBold = bold; }
    else { flush(); run = text[i]; runBold = bold; }
  }
  flush();
  return frag;
}

// --- Command registry ----------------------------------------
// Stroke icons for command rows, drawn the same way as the
// gear the Settings row has always used.
function quickIcon(inner) {
  return '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' + inner + "</svg>";
}
const QUICK_ICONS = {
  gear: '<circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 0 1 0 2.83 2 2 0 0 1-2.83 0l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-2 2 2 2 0 0 1-2-2v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 0 1-2.83 0 2 2 0 0 1 0-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1-2-2 2 2 0 0 1 2-2h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 0 1 0-2.83 2 2 0 0 1 2.83 0l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 2-2 2 2 0 0 1 2 2v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 0 1 2.83 0 2 2 0 0 1 0 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 2 2 2 2 0 0 1-2 2h-.09a1.65 1.65 0 0 0-1.51 1z"/>',
  lock: '<rect x="3" y="11" width="18" height="11" rx="2" ry="2"/><path d="M7 11V7a5 5 0 0 1 10 0v4"/>',
  moon: '<path d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z"/>',
  bell: '<path d="M18 8A6 6 0 0 0 6 8c0 7-3 9-3 9h18s-3-2-3-9"/><path d="M13.73 21a2 2 0 0 1-3.46 0"/>',
  download: '<path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="7 10 12 15 17 10"/><line x1="12" y1="15" x2="12" y2="3"/>',
  update: '<circle cx="12" cy="12" r="10"/><polyline points="16 12 12 8 8 12"/><line x1="12" y1="16" x2="12" y2="8"/>',
  reload: '<polyline points="1 4 1 10 7 10"/><path d="M3.51 15a9 9 0 1 0 2.13-9.36L1 10"/>',
  plus: '<line x1="12" y1="5" x2="12" y2="19"/><line x1="5" y1="12" x2="19" y2="12"/>',
  export: '<path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="17 8 12 3 7 8"/><line x1="12" y1="3" x2="12" y2="15"/>',
  import: '<line x1="12" y1="3" x2="12" y2="15"/><polyline points="7 10 12 15 17 10"/><line x1="5" y1="21" x2="19" y2="21"/>',
  play: '<polygon points="5 3 19 12 5 21 5 3"/>',
  split: '<rect x="3" y="3" width="18" height="18" rx="2" ry="2"/><line x1="12" y1="3" x2="12" y2="21"/>',
  single: '<rect x="3" y="3" width="18" height="18" rx="2" ry="2"/>',
  tray: '<polyline points="22 12 16 12 14 15 10 15 8 12 2 12"/><path d="M5.45 5.11 2 12v6a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2v-6l-3.45-6.89A2 2 0 0 0 16.76 4H7.24a2 2 0 0 0-1.79 1.11z"/>',
};

// Group names worth a "Mulai kelompok" command: the stored
// order first, then any group only services know about —
// and only groups that actually have a member (starting an
// empty group would do nothing).
function quickGroupNames() {
  const out = [];
  const push = (name) => {
    if (name && !out.some(x => sameGroupName(x, name))) out.push(name);
  };
  for (const g of groups) if (services.some(s => sameGroupName(groupOf(s), g))) push(canonicalGroup(g));
  for (const s of services) push(groupOf(s));
  return out;
}

// The palette's Mode Senyap command flips the EFFECTIVE
// state (its label promises exactly that): turning off ends
// the manual silence AND switches off a Jadwal Tenang that
// is active right now — it can be re-enabled in Pengaturan
// → Umum. Turning on starts the manual until-off silence,
// the same gesture as the tray item.
function toggleMuteEffective() {
  if (muteOnNow()) {
    if (muteEff.sched) muteCfg.schedOn = false;
    muteCfg.manualOn = false;
    muteCfg.manualUntil = 0;
    saveMuteCfg();
    evaluateMute();
    paintMuteSettings();
  } else {
    startManualMute("on");
  }
}

// The v1 command registry, rebuilt on every render so
// state-dependent labels (Mode Senyap) and availability
// (Kunci only when a PIN exists, split only when it can
// apply) are never stale. `keywords` carries the English
// aliases; `shortcut` is display-only — the real shortcuts
// live in Rust's focus_shortcuts and the UI fallbacks.
function quickCommands() {
  const cmds = [];
  const cmdCap = tr("quick.cmdCaption");
  cmds.push({
    id: "settings", label: tr("settings.title"), caption: cmdCap,
    keywords: "settings preferences setelan pengaturan konfigurasi options",
    shortcut: "Ctrl+,", icon: QUICK_ICONS.gear,
    run: async () => { await closePanels(); await openSettings(); },
  });
  if (lockConfigured) cmds.push({
    id: "lock", label: tr("quick.cmdLock"), caption: cmdCap,
    keywords: "lock kunci pin gembok lock app",
    shortcut: "Alt+Shift+L", icon: QUICK_ICONS.lock,
    run: async () => { await closePanels(); await lockApp(); },
  });
  cmds.push({
    id: "mute", label: muteOnNow() ? tr("quick.cmdMuteOff") : tr("quick.cmdMuteOn"), caption: cmdCap,
    keywords: "mute unmute senyap quiet diam bisukan notifikasi silent",
    icon: QUICK_ICONS.moon,
    run: async () => { await closePanels(); toggleMuteEffective(); },
  });
  cmds.push({
    id: "inbox", label: tr("quick.cmdInbox"), caption: cmdCap,
    keywords: "notifications inbox notifikasi laci pemberitahuan",
    icon: QUICK_ICONS.bell,
    run: async () => { await closePanels(); await openInbox(); },
  });
  cmds.push({
    id: "downloads", label: tr("quick.cmdDownloads"), caption: cmdCap,
    keywords: "downloads download unduhan unduh berkas file",
    icon: QUICK_ICONS.download,
    run: async () => { await closePanels(); openDownloads(); },
  });
  cmds.push({
    id: "update", label: tr("quick.cmdUpdate"), caption: cmdCap,
    keywords: "update check pembaruan versi terbaru upgrade periksa",
    icon: QUICK_ICONS.update,
    run: async () => { await closePanels(); await checkUpdate(true); },
  });
  if (activeId) cmds.push({
    id: "reload", label: tr("quick.cmdReload"), caption: cmdCap,
    keywords: "reload refresh muat ulang segarkan restart",
    icon: QUICK_ICONS.reload,
    run: async () => { await closePanels(); invoke("reload_service").catch(() => {}); },
  });
  cmds.push({
    id: "add", label: tr("quick.cmdAdd"), caption: cmdCap,
    keywords: "add new tambah layanan baru service",
    icon: QUICK_ICONS.plus,
    run: async () => { await closePanels(); openPicker(); },
  });
  cmds.push({
    id: "export", label: tr("quick.cmdExport"), caption: cmdCap,
    keywords: "export ekspor backup cadangan simpan konfigurasi",
    icon: QUICK_ICONS.export,
    run: async () => { await closePanels(); await exportConfig(); },
  });
  cmds.push({
    id: "import", label: tr("quick.cmdImport"), caption: cmdCap,
    keywords: "import impor restore pulihkan konfigurasi",
    icon: QUICK_ICONS.import,
    run: async () => { await closePanels(); await importConfig(); },
  });
  cmds.push({
    id: "lang", label: tr("quick.cmdSwitchLang"), caption: cmdCap,
    keywords: "language bahasa indonesia english locale i18n switch ganti",
    icon: QUICK_ICONS.gear,
    run: async () => {
      await closePanels();
      lang = lang === "en" ? "id" : "en";
      localStorage.setItem("sodium.lang", lang); scheduleConfigSave();
      applyLang(true);
    },
  });
  for (const name of quickGroupNames()) cmds.push({
    id: "group:" + name, label: tr("quick.cmdStartGroup", { name }), caption: tr("quick.groupCaption"),
    keywords: "mulai kelompok grup group start jalankan " + name.toLowerCase(),
    icon: QUICK_ICONS.play,
    run: async () => { await startGroup(name); },
  });
  if (splitGateOk && activeId) {
    cmds.push({
      id: "split-2", label: tr("quick.cmdSplit2"), caption: cmdCap,
      keywords: "split view 2 dua panel kolom berdampingan",
      icon: QUICK_ICONS.split,
      run: async () => { await closePanels(); await setSplitLayout("2-col"); },
    });
    cmds.push({
      id: "split-3-col", label: tr("quick.cmdSplit3Col"), caption: cmdCap,
      keywords: "split view 3 tiga panel kolom sejajar",
      icon: QUICK_ICONS.split,
      run: async () => { await closePanels(); await setSplitLayout("3-col"); },
    });
    cmds.push({
      id: "split-3-grid", label: tr("quick.cmdSplit3Grid"), caption: cmdCap,
      keywords: "split view 3 tiga panel grid kiri kanan",
      icon: QUICK_ICONS.split,
      run: async () => { await closePanels(); await setSplitLayout("3-grid"); },
    });
    cmds.push({
      id: "split-4", label: tr("quick.cmdSplit4"), caption: cmdCap,
      keywords: "split view 4 empat panel grid 2x2 quad",
      icon: QUICK_ICONS.split,
      run: async () => { await closePanels(); await setSplitLayout("4-grid"); },
    });
  }
  if (splitOn) cmds.push({
    id: "split-exit", label: tr("quick.cmdSplitExit"), caption: cmdCap,
    keywords: "split view keluar tutup selesai single exit close 1 panel",
    icon: QUICK_ICONS.single,
    run: async () => { await closePanels(); await exitSplit(); },
  });
  cmds.push({
    id: "tray", label: tr("quick.cmdTray"), caption: cmdCap,
    keywords: "tray hide sembunyikan minimize perkecil latar",
    icon: QUICK_ICONS.tray,
    // window.close() in the UI webview lands in Rust's
    // CloseRequested, which hides to the tray — the same
    // path as the window's own close button.
    run: async () => { await closePanels(); window.close(); },
  });
  return cmds;
}

async function openQuickSwitch() {
  try {
    const labels = await invoke("alive_services");
    quickAlive = new Set(labels.map(l => l.startsWith("service-") ? l.slice("service-".length) : l));
  } catch { quickAlive = new Set(); }
  quickSearch.value = "";
  renderQuickList("");
  await openPanel(quickPanel);
  quickSearch.focus();
}

function quickServiceEntry(s, namePos, groupPos) {
  const row = document.createElement("div");
  row.className = "qRow" + (disabled.has(s.id) ? " off" : "");
  // Listbox semantics (v0.8.6): the container is role=listbox
  // in the markup, rows are options, and paintQuickSel keeps
  // aria-selected + the search input's aria-activedescendant
  // in step with the visual selection.
  row.setAttribute("role", "option");
  row.id = "qrow-" + s.id;
  row.setAttribute("aria-selected", "false");
  const tile = document.createElement("span");
  tile.className = "tileIcon qTile";
  if (s.img) {
    const im = document.createElement("img");
    im.className = "svcImg"; im.src = s.img; im.alt = "";
    const f = imgFilter(s); if (f) im.style.filter = f;
    // Same broken-favicon fallback as the sidebar.
    im.onerror = () => {
      im.replaceWith(iconVisual(s, 20));
      if (s.color) tile.style.background = s.color;
    };
    tile.appendChild(im);
  } else {
    if (s.color) tile.style.background = s.color;
    tile.appendChild(iconVisual(s, 20));
  }
  const info = document.createElement("div");
  info.className = "qInfo";
  const nm = document.createElement("div");
  nm.className = "qName";
  nm.appendChild(highlightedText(s.name, namePos));
  info.appendChild(nm);
  const cap = document.createElement("div");
  cap.className = "qGroup";
  const g = groupOf(s);
  if (g) {
    cap.appendChild(document.createTextNode(tr("quick.serviceInGroup")));
    const gs = document.createElement("span");
    gs.appendChild(highlightedText(g, groupPos));
    cap.appendChild(gs);
  } else {
    cap.textContent = tr("quick.serviceCaption");
  }
  info.appendChild(cap);
  row.append(tile, info);
  if (quickAlive.has(s.id)) {
    const dot = document.createElement("span");
    dot.className = "qAlive";
    dot.title = tr("quick.alive");
    row.appendChild(dot);
  }
  if (s.id === activeId) {
    const p = document.createElement("span");
    p.className = "mgPill pin";
    p.textContent = tr("quick.active");
    row.appendChild(p);
  }
  return { svc: s, row };
}

function quickCommandEntry(c, labelPos) {
  const row = document.createElement("div");
  row.className = "qRow";
  row.setAttribute("role", "option");
  row.id = "qrow-cmd-" + c.id.replace(/[^a-z0-9-]/gi, "-");
  row.setAttribute("aria-selected", "false");
  const tile = document.createElement("span");
  tile.className = "tileIcon qTile";
  tile.innerHTML = quickIcon(c.icon);
  const info = document.createElement("div");
  info.className = "qInfo";
  const nm = document.createElement("div");
  nm.className = "qName";
  nm.appendChild(highlightedText(c.label, labelPos));
  const cap = document.createElement("div");
  cap.className = "qGroup";
  cap.textContent = c.caption;
  info.append(nm, cap);
  row.append(tile, info);
  if (c.shortcut) {
    const k = document.createElement("span");
    k.className = "qKey";
    k.textContent = c.shortcut;
    row.appendChild(k);
  }
  return { cmd: c, row };
}

function renderQuickList(q, keepId) {
  const raw = (q || "").trim();
  const cmdMode = raw.startsWith(">");
  const query = (cmdMode ? raw.slice(1).trim() : raw).toLowerCase();
  quickList.innerHTML = "";
  quickRows = [];
  const addRow = (entry) => {
    entry.row.addEventListener("click", () => activateQuick(entry));
    entry.row.addEventListener("mouseenter", () => {
      const i = quickRows.indexOf(entry);
      if (i >= 0) { quickSel = i; paintQuickSel(); }
    });
    quickRows.push(entry);
    quickList.appendChild(entry.row);
  };
  if (cmdMode && !query) {
    // ">" alone enumerates the registry, in registry order.
    for (const c of quickCommands()) addRow(quickCommandEntry(c, null));
  } else if (!query) {
    // Browse mode: Settings first, then up to five most
    // recently used services (the persisted lastActive seeds
    // the session order), then every remaining service.
    const settings = quickCommands().find(c => c.id === "settings");
    if (settings) addRow(quickCommandEntry(settings, null));
    const recentIds = [];
    for (const id of [localStorage.getItem("sodium.lastActive"), ...recentUse]) {
      if (id && !recentIds.includes(id)) recentIds.push(id);
    }
    const shown = new Set();
    for (const id of recentIds.slice(0, 5)) {
      const s = services.find(x => x.id === id);
      if (s) { addRow(quickServiceEntry(s, null, null)); shown.add(s.id); }
    }
    for (const s of services) {
      if (!shown.has(s.id)) addRow(quickServiceEntry(s, null, null));
    }
  } else {
    // Search mode: fuzzy over services (name first, group
    // name as the fallback field) and commands (label first,
    // keywords as the fallback field). Services before
    // commands, each by score; the fallback field carries a
    // flat penalty so a name/label hit always outranks it.
    const svcHits = [];
    if (!cmdMode) {
      services.forEach((s, idx) => {
        const m = fuzzyMatch(query, s.name.toLowerCase());
        if (m) { svcHits.push({ s, score: m.score, pos: m.positions, gPos: null, idx }); return; }
        const g = groupOf(s);
        if (g) {
          const gm = fuzzyMatch(query, g.toLowerCase());
          if (gm) svcHits.push({ s, score: gm.score - 20000, pos: null, gPos: gm.positions, idx });
        }
      });
      svcHits.sort((a, b) => b.score - a.score || a.idx - b.idx);
    }
    const cmdHits = [];
    quickCommands().forEach((c, idx) => {
      const m = fuzzyMatch(query, c.label.toLowerCase());
      if (m) { cmdHits.push({ c, score: m.score, pos: m.positions, idx }); return; }
      const km = fuzzyMatch(query, c.keywords);
      if (km) cmdHits.push({ c, score: km.score - 20000, pos: null, idx });
    });
    cmdHits.sort((a, b) => b.score - a.score || a.idx - b.idx);
    const makers = [
      ...svcHits.map(h => () => quickServiceEntry(h.s, h.pos, h.gPos)),
      ...cmdHits.map(h => () => quickCommandEntry(h.c, h.pos)),
    ].slice(0, QUICK_MAX_RESULTS);
    for (const make of makers) addRow(make());
  }
  if (!quickRows.length) {
    const d = document.createElement("div");
    d.className = "dlEmpty";
    d.textContent = cmdMode ? tr("quick.noCmd") : tr("quick.noMatch");
    quickList.appendChild(d);
  }
  // Keep the acted-on row selected after an in-palette
  // action re-render; otherwise start on the active service
  // when it is in the list, else the first row.
  let sel = keepId
    ? quickRows.findIndex(r => (r.svc && "svc:" + r.svc.id === keepId) || (r.cmd && "cmd:" + r.cmd.id === keepId))
    : -1;
  if (sel < 0) sel = quickRows.findIndex(r => r.svc && r.svc.id === activeId);
  quickSel = Math.max(0, sel);
  paintQuickSel();
}

function paintQuickSel() {
  quickRows.forEach((r, i) => {
    const on = i === quickSel;
    r.row.classList.toggle("sel", on);
    r.row.setAttribute("aria-selected", on ? "true" : "false");
    if (on) {
      quickSearch.setAttribute("aria-activedescendant", r.row.id);
      r.row.scrollIntoView({ block: "nearest" });
    }
  });
  paintQuickFoot();
}

// Quick-action letters for the selected service row:
// P pin, D nonaktifkan/aktifkan, R muat ulang, S pendamping
// split, E kelola — the same paths as the right-click menu
// and Kelola. The letters are live ONLY while the search
// box is empty: every one of them is also an ordinary query
// character (P in "WhatsApp", E almost everywhere), so any
// scheme where a bare letter both types and acts would eat
// keystrokes unpredictably. With an empty query the panel
// is a browse list — recents first, then every service —
// so each service is reachable by arrows alone and the
// letters can be commands; the moment typing starts, the
// letters are text again and the footer stops offering
// them. R is offered only for the active service:
// reload_service in Rust reloads the active service, and
// there is no per-service reload path without new Rust.
function quickActionKeys(entry) {
  if (!entry || !entry.svc) return null;
  if (quickSearch.value.trim() !== "") return null;
  const s = entry.svc;
  const acts = [
    { key: "p", label: pinned.has(s.id) ? tr("quick.actUnpin") : tr("quick.actPin") },
    { key: "d", label: disabled.has(s.id) ? tr("quick.actEnable") : tr("quick.actDisable") },
  ];
  if (s.id === activeId) acts.push({ key: "r", label: tr("quick.actReload") });
  if (splitGateOk && !disabled.has(s.id) && s.id !== activeId && !(splitOn && isServiceInAnyVisibleSlot(s.id))) {
    acts.push({ key: "s", label: tr("quick.actSplit") });
  }
  acts.push({ key: "e", label: tr("quick.actManage") });
  return acts;
}

function paintQuickFoot() {
  const acts = quickActionKeys(quickRows[quickSel]);
  if (!acts) { quickActs.hidden = true; quickActs.textContent = ""; return; }
  quickActs.textContent = acts.map(a => a.key.toUpperCase() + " " + a.label).join(" · ");
  quickActs.hidden = false;
}

async function runQuickAction(entry, key) {
  const s = entry.svc;
  if (key === "p") {
    togglePin(s);
    renderQuickList(quickSearch.value, "svc:" + s.id);
  } else if (key === "d") {
    await setServiceDisabled(s, !disabled.has(s.id));
    renderQuickList(quickSearch.value, "svc:" + s.id);
  } else if (key === "r") {
    invoke("reload_service").catch(() => {});
  } else if (key === "s") {
    await closePanels();
    await openServiceInSplit(s);
  } else if (key === "e") {
    await closePanels();
    await openEditDialog(s);
  }
}

async function activateQuick(entry) {
  if (!entry) return;
  if (entry.cmd) { await entry.cmd.run(); return; }
  const s = entry.svc;
  await closePanels();
  // Disabled services open their menu instead, like a sidebar click.
  await switchOrOpenCtx(s);
}

quickSearch.addEventListener("input", () => renderQuickList(quickSearch.value));
quickSearch.addEventListener("keydown", (e) => {
  if (e.key === "ArrowDown") {
    e.preventDefault();
    if (quickSel < quickRows.length - 1) { quickSel++; paintQuickSel(); }
  } else if (e.key === "ArrowUp") {
    e.preventDefault();
    if (quickSel > 0) { quickSel--; paintQuickSel(); }
  } else if (e.key === "Enter") {
    e.preventDefault();
    activateQuick(quickRows[quickSel]);
  } else if (!e.ctrlKey && !e.metaKey && !e.altKey && !e.isComposing && e.key.length === 1) {
    // Quick-action letters (see quickActionKeys): keydown
    // runs before the character lands in the input, so the
    // empty-query check still sees the pre-keystroke value.
    const entry = quickRows[quickSel];
    const acts = quickActionKeys(entry);
    const key = e.key.toLowerCase();
    if (acts && acts.some(a => a.key === key)) {
      e.preventDefault();
      runQuickAction(entry, key);
    }
  }
});

window.__TAURI__.event.listen("quick-switch", () => { if (!appLocked) openQuickSwitch(); });

// Export / import the whole configuration (services, groups, pins,
// zoom, settings) as one JSON file — the same snapshot shape that
// config.json uses. Login sessions live in the per-service profile
// folders and deliberately do NOT travel with it.
el("exportBtn").addEventListener("click", exportConfig);
el("importBtn").addEventListener("click", importConfig);
// Restore the pre-import backup (T5): backupCurrentConfig
// writes sodium.preImportBackup on every confirmed import, and
// until now nothing ever read it back — the dialog's promise
// of a backup had no path to redeem it. The button lives in
// Data & Tentang and is only enabled while a backup exists.
function readPreImportBackup() {
  try {
    const b = JSON.parse(localStorage.getItem("sodium.preImportBackup") || "null");
    if (!b || typeof b !== "object" || !b.data || typeof b.data !== "object") return null;
    return b;
  } catch { return null; }
}
function paintRestoreBackupBtn() {
  const b = readPreImportBackup();
  const btn = el("restoreBackupBtn");
  btn.disabled = !b;
  btn.title = b ? tr("settings.data.backupFrom", { when: new Date(b.at).toLocaleString(currentLocale()) }) : tr("settings.data.noBackup");
}
el("restoreBackupBtn").addEventListener("click", () => {
  const b = readPreImportBackup();
  if (!b) { showToast(tr("settings.data.noBackupToast")); return; }
  const when = b.at ? new Date(b.at).toLocaleString(currentLocale()) : "";
  openConfirm({
    title: tr("settings.data.restoreBackup"),
    body: tr("settings.data.restoreConfirmBody", { when: when ? " (" + when + ")" : "" }),
    okLabel: tr("settings.data.restoreOk"),
    returnTo: settingsPanel,
    onOk: async () => {
      try { await applyImport({ rev: b.rev, data: b.data }); }
      catch { showToast(tr("settings.data.restoreFail")); return; }
      await openSettings("data");
      showToast(tr("settings.data.restoreDone"));
    },
  });
});

async function exportConfig() {
  const data = {};
  for (const k of CFG_KEYS) {
    const v = localStorage.getItem(k);
    if (v !== null) data[k] = v;
  }
  try {
    const done = await invoke("export_config", { data: JSON.stringify({ rev: cfgRev, data }) });
    if (done) showToast(tr("settings.data.exported"));
  } catch { showToast(tr("settings.data.exportFail")); }
}

// Import hardening (v0.12.0, from the external plan review):
// an imported file replaces EVERYTHING, so it is validated
// before the confirm dialog — snapshot shape, a numeric rev
// when present, and per-service: id matching ^[a-z0-9-]+$, a
// non-empty name, and an http/https URL only. Colour fields
// are coerced to safe hex values instead of rejected: they
// feed innerHTML in iconVisual, so a malformed one is a
// markup-injection hole, not a cosmetic issue (iconVisual
// also sanitises at render, as defence in depth). The file
// size is capped here and again in Rust's import_config.
const IMPORT_MAX_CHARS = 16 * 1024 * 1024;
function validateImport(snap) {
  if (!snap || typeof snap !== "object" || Array.isArray(snap)) throw new Error("shape");
  if (!snap.data || typeof snap.data !== "object" || Array.isArray(snap.data)) throw new Error("data");
  if (snap.rev !== undefined && typeof snap.rev !== "number") throw new Error("rev");
  const raw = snap.data["sodium.services"];
  if (typeof raw !== "string") throw new Error("services");
  const list = JSON.parse(raw);
  if (!Array.isArray(list) || !list.length) throw new Error("services list");
  const hex = /^#[0-9a-fA-F]{3,8}$/;
  for (const s of list) {
    if (!s || typeof s !== "object" || Array.isArray(s)) throw new Error("entry");
    if (typeof s.id !== "string" || !/^[a-z0-9-]+$/.test(s.id)) throw new Error("id");
    if (typeof s.name !== "string" || !s.name.trim()) throw new Error("name");
    if (typeof s.url !== "string" || !/^https?:\/\//i.test(s.url)) throw new Error("url");
    // R43: the import path used to skip the URL validator the
    // add/edit paths use — a host-less or userinfo URL slipped
    // through. And s.img rode in unchecked (a file:// or a
    // tracking pixel would load on every sidebar render).
    if (!validateServiceUrl(s.url).ok) throw new Error("url");
    if (s.img !== undefined) {
      const img = String(s.img);
      const imgOk = (img.startsWith("data:image/") && img.includes(";base64,") && img.length <= 700 * 1024)
        || /^https:\/\//i.test(img);
      if (!imgOk) delete s.img;
    }
    if (s.color !== undefined && !hex.test(String(s.color))) s.color = "#262a33";
    if (s.iconColor !== undefined && !hex.test(String(s.iconColor))) s.iconColor = "#ffffff";
  }
  // Duplicate ids inside the file are healed, not rejected
  // (v0.16.6) — the same coercive style as the colour fields
  // above: the first occurrence keeps its id, later twins are
  // minted fresh ones before the list is stored.
  healDuplicateIds(list);
  // M1 (5 Des 2026): drop any adblock script the file carries.
  // The script key is not in CFG_KEYS, so applyImport would
  // ignore it — but strip it here too, so no later code path
  // can ever pick it up from the snapshot.
  delete snap.data["sodium.ytAdblockScript"];
  // Group names are stored title-cased (v0.17.0): an old export
  // carrying lowercase names is normalised on import, in the
  // services and in the group list alike.
  for (const s of list) {
    if (s.group) s.group = normalizeGroupName(s.group);
  }
  try {
    const importedGroups = JSON.parse(snap.data["sodium.groups"] || "[]");
    if (Array.isArray(importedGroups)) {
      snap.data["sodium.groups"] = JSON.stringify(importedGroups.map(g => normalizeGroupName(g)).filter(Boolean));
    }
  } catch { /* leave the group list as the file has it */ }
  // The sanitised list is what applyImport will store.
  snap.data["sodium.services"] = JSON.stringify(list);
  // sodium.maxAlive must be one of the values the settings
  // select can hold ("0" is ∞). Anything else in the file is
  // coerced to the current value, like the colour fields
  // above: a hand-edited "abc" would otherwise become NaN on
  // its way into set_max_alive (a usize parameter) and fail
  // silently at the serde bridge — Rust would keep its old
  // limit while the UI believes the imported one applies.
  const MAX_ALIVE_VALUES = ["1", "2", "3", "5", "0"];
  if (snap.data["sodium.maxAlive"] !== undefined
      && !MAX_ALIVE_VALUES.includes(String(snap.data["sodium.maxAlive"]))) {
    const curMax = localStorage.getItem("sodium.maxAlive");
    snap.data["sodium.maxAlive"] = MAX_ALIVE_VALUES.includes(String(curMax)) ? String(curMax) : "1";
  }
  // S1 (v0.17.2): the keys below used to ride the import
  // unvalidated. A wild zoom ("abc" or 999) failed serde in
  // Rust and the service could not be opened at all; wild
  // pinned/disabled/split values could do the same elsewhere.
  // Coercive style, like the colour and maxAlive fields above:
  // drop what cannot be trusted, keep the rest.
  const serviceIds = new Set(list.map(s => s.id));
  try {
    const rawZoom = snap.data["sodium.zoomByService"];
    if (rawZoom !== undefined) {
      const parsedZoom = JSON.parse(rawZoom);
      if (!parsedZoom || typeof parsedZoom !== "object" || Array.isArray(parsedZoom)) {
        delete snap.data["sodium.zoomByService"];
      } else {
        const cleanZoom = {};
        for (const [id, v] of Object.entries(parsedZoom)) {
          if (serviceIds.has(id) && typeof v === "number" && ZOOM_STEPS.includes(v)) cleanZoom[id] = v;
        }
        snap.data["sodium.zoomByService"] = JSON.stringify(cleanZoom);
      }
    }
  } catch { delete snap.data["sodium.zoomByService"]; }
  for (const key of ["sodium.pinned", "sodium.disabled"]) {
    try {
      const rawIds = snap.data[key];
      if (rawIds !== undefined) {
        const parsed = JSON.parse(rawIds);
        snap.data[key] = JSON.stringify(
          Array.isArray(parsed) ? [...new Set(parsed.filter(x => typeof x === "string" && serviceIds.has(x)))] : []);
      }
    } catch { snap.data[key] = "[]"; }
  }
  for (const rk of ["sodium.splitRatio", "sodium.splitRatio2", "sodium.splitVRatio"]) {
    const rv = parseFloat(snap.data[rk]);
    if (snap.data[rk] !== undefined && !(Number.isFinite(rv) && rv > 0.05 && rv < 0.95)) {
      delete snap.data[rk];
    }
  }
  if (snap.data["sodium.splitLayout"] !== undefined && !SPLIT_LAYOUTS.includes(snap.data["sodium.splitLayout"])) {
    delete snap.data["sodium.splitLayout"];
  }
  if (snap.data["sodium.splitSlots"] !== undefined) {
    try {
      const arr = JSON.parse(snap.data["sodium.splitSlots"]);
      if (Array.isArray(arr)) {
        const cleaned = [null, null, null];
        let dis = [];
        try { dis = JSON.parse(snap.data["sodium.disabled"] || "[]"); } catch {}
        const seen = new Set([String(snap.data["sodium.lastActive"] || "")]);
        for (let i = 0; i < 3; i++) {
          const id = typeof arr[i] === "string" ? arr[i] : "";
          if (id && list.some(s => s.id === id) && !dis.includes(id) && !seen.has(id)) {
            cleaned[i] = id;
            seen.add(id);
          }
        }
        snap.data["sodium.splitSlots"] = JSON.stringify(cleaned);
      } else {
        delete snap.data["sodium.splitSlots"];
      }
    } catch { delete snap.data["sodium.splitSlots"]; }
  }
  if (snap.data["sodium.splitCompanion"] !== undefined) {
    // R38: the companion must exist, not be disabled, and not be
    // the imported last-active service — otherwise it is dropped
    // here instead of being cleaned up at the next split entry.
    const comp = String(snap.data["sodium.splitCompanion"]);
    let compBad = !list.some(s => s.id === comp);
    if (!compBad) {
      try {
        const dis = JSON.parse(snap.data["sodium.disabled"] || "[]");
        if (Array.isArray(dis) && dis.includes(comp)) compBad = true;
      } catch { /* treated as not disabled */ }
      if (String(snap.data["sodium.lastActive"] || "") === comp) compBad = true;
    }
    if (compBad) delete snap.data["sodium.splitCompanion"];
  }
  // S29 (v0.17.2): the global zoom and icon size also ride the
  // import unvalidated — a wild zoom ("999") breaks every
  // service view, a wild icon size blows up the sidebar.
  if (snap.data["sodium.zoom"] !== undefined) {
    const z = parseFloat(snap.data["sodium.zoom"]);
    if (!ZOOM_STEPS.includes(z)) delete snap.data["sodium.zoom"];
  }
  if (snap.data["sodium.iconSize"] !== undefined) {
    const iz = parseInt(snap.data["sodium.iconSize"], 10);
    if (![40, 48, 56].includes(iz)) delete snap.data["sodium.iconSize"];
  }
  if (snap.data["sodium.theme"] !== undefined) {
    if (!["obsidian", "glass"].includes(snap.data["sodium.theme"])) delete snap.data["sodium.theme"];
  }
  if (snap.data["sodium.lang"] !== undefined) {
    if (!["id", "en"].includes(snap.data["sodium.lang"])) delete snap.data["sodium.lang"];
  }
  // S5 (v0.17.2): lock settings never ride an import — the
  // user's own lock stays exactly as it is. Overwrite with
  // the current values (or drop the keys when no lock is set,
  // so applyImport leaves them untouched either way).
  for (const k of ["sodium.lockTrigger", "sodium.lockAuto"]) {
    const cur = localStorage.getItem(k);
    if (cur === null) delete snap.data[k];
    else snap.data[k] = cur;
  }
  // Download history rides the import (T8): an imported entry
  // can point open_file / run_installer at any local file, so
  // entries must be well-shaped and their source must be one
  // the file itself knows — a service it carries, the updater,
  // or blank. Anything else is dropped, never rejected whole:
  // the coercive style of the colour and maxAlive fields above.
  // (Path existence cannot be checked here — that is the
  // session gate at open/install time.)
  const DL_STATUSES = ["completed", "failed", "cancelled"];
  try {
    const rawDl = snap.data["sodium.downloads"];
    if (rawDl !== undefined) {
      const parsedDl = JSON.parse(rawDl);
      if (!Array.isArray(parsedDl)) {
        snap.data["sodium.downloads"] = "[]";
      } else {
        const knownSources = new Set(list.map(s => s.id));
        knownSources.add("sodium-update");
        knownSources.add("");
        const cleanDl = parsedDl.filter(d => {
          if (!d || typeof d !== "object" || Array.isArray(d)) return false;
          if (typeof d.name !== "string" || typeof d.path !== "string") return false;
          if (typeof d.time !== "number") return false;
          if (d.status !== undefined && !DL_STATUSES.includes(d.status)) return false;
          if (d.source !== undefined && !knownSources.has(String(d.source))) return false;
          return true;
        });
        // R38: the download history is capped at 50 like the live
        // store (saveDownloads) — an import must not grow it
        // without bound.
        snap.data["sodium.downloads"] = JSON.stringify(cleanDl.slice(0, 50));
      }
    }
  } catch { snap.data["sodium.downloads"] = "[]"; }
  // R44: a hand-edited version newer than the bundled script
  // freezes adblock updates forever (nothing is ever "newer"),
  // and a lastCheck in the future skips the 24h check — drop
  // the whole record so the next check starts from the bundle.
  if (snap.data["sodium.ytAdblockInfo"] !== undefined) {
    try {
      const info = JSON.parse(snap.data["sodium.ytAdblockInfo"]);
      const verOk = info && typeof info.version === "string"
        && /^\d+\.\d+\.\d+$/.test(info.version)
        && !versionNewer(info.version, ADBLOCK_BUNDLED_VERSION);
      const checkOk = !info || typeof info.lastCheck !== "number" || info.lastCheck <= Date.now();
      if (!verOk || !checkOk) delete snap.data["sodium.ytAdblockInfo"];
    } catch { delete snap.data["sodium.ytAdblockInfo"]; }
  }
  return list;
}

// Snapshot of the configuration as it is right now, kept in
// localStorage (deliberately NOT a CFG_KEYS entry: it must
// not ride exports or the config.json mirror). Overwritten
// by every import; the recovery path if an import goes wrong.
function backupCurrentConfig() {
  const data = {};
  for (const k of CFG_KEYS) {
    const v = localStorage.getItem(k);
    if (v !== null) data[k] = v;
  }
  try {
    localStorage.setItem("sodium.preImportBackup", JSON.stringify({ rev: cfgRev, data, at: Date.now() }));
    return true;
  } catch {
    // R35: the caller now knows the backup failed, so the
    // dialog's promise ("a backup is saved first") is corrected
    // instead of failing silently. The import itself still
    // proceeds — it validates first.
    return false;
  }
}

async function importConfig() {
  let text;
  try { text = await invoke("import_config"); }
  catch { showToast(tr("settings.data.importReadFail")); return; }
  if (!text) return; // dialog cancelled
  if (text.length > IMPORT_MAX_CHARS) { showToast(tr("settings.data.importTooBig")); return; }
  let snap;
  let importedServices;
  try {
    snap = JSON.parse(text);
    importedServices = validateImport(snap);
  } catch { showToast(tr("settings.data.importInvalid")); return; }

  // The confirm dialog summarises what the file carries, so
  // the user confirms contents, not just a filename (v0.12.0).
  const grpNames = new Set();
  for (const s of importedServices) {
    const g = (s.group ? String(s.group) : "").trim().toLowerCase();
    if (g) grpNames.add(g);
  }
  try {
    for (const g of JSON.parse(snap.data["sodium.groups"] || "[]")) {
      const n = String(g || "").trim().toLowerCase();
      if (n) grpNames.add(n);
    }
  } catch { /* the services' own groups already counted */ }

  // Replacing the whole configuration is destructive enough to
  // ask first (v0.8.6): the file was validated above, and only a
  // confirmed import proceeds to applyImport. Cancelling returns
  // to the Kelola panel with the current configuration untouched.
  openConfirm({
    title: tr("settings.data.importConfirmTitle"),
    body: tr("settings.data.importConfirmBody", { services: importedServices.length, groups: grpNames.size }),
    okLabel: tr("settings.data.import"),
    fromManage: true,
    onOk: async () => {
      // R35: a failed pre-import backup must not stay silent —
      // the import still runs (it validates first), but the
      // user is told there is no backup to roll back to.
      if (!backupCurrentConfig()) {
        showToast(tr("settings.data.importBackupFull"));
      }
      try { await applyImport(snap); }
      catch { showToast(tr("settings.data.importFailRollback")); }
    },
  });
}

async function applyImport(snap) {
  const oldUrls = new Map(services.map(s => [s.id, s.url]));
  const oldPinned = new Set(pinned);
  // Snapshot the current configuration before touching it
  // (T5): if anything fails mid-way, the stored config rolls
  // back to this snapshot instead of ending up half-old,
  // half-new — and the in-memory state is reloaded from it.
  const prevSnap = snapshotConfigData();
  const restorePrevConfig = () => restoreConfigSnapshot(prevSnap.data, prevSnap.rev);
  applyingConfig = true;
  try {
    for (const k of CFG_KEYS) {
      if (k in snap.data) localStorage.setItem(k, snap.data[k]);
      else localStorage.removeItem(k);
    }
    if (typeof snap.rev === "number") cfgRev = snap.rev;
    localStorage.setItem("sodium.cfgRev", String(cfgRev));
    applyingConfig = false;
    scheduleConfigSave();
    await reloadImportedState(oldUrls, oldPinned);
  } catch (err) {
    applyingConfig = false;
    // Roll the stored configuration back, re-mirror it, and
    // reload the in-memory state from it — the app ends up on
    // the old configuration, not a half-applied mix. Webviews
    // the failed run already closed stay closed (their
    // sessions survive in the profile folders; re-clicking the
    // service recreates them).
    restorePrevConfig();
    scheduleConfigSave();
    try { await reloadImportedState(oldUrls, oldPinned); } catch {}
    throw err;
  }
  showToast(tr("settings.data.imported"));
}

// Snapshot / restore of the stored configuration (T5): the
// rollback pair for applyImport. Kept as named helpers so the
// logic is testable on its own (see /tmp/test-audit-01700.js).
function snapshotConfigData() {
  const data = {};
  for (const k of CFG_KEYS) {
    const v = localStorage.getItem(k);
    if (v !== null) data[k] = v;
  }
  return { data, rev: cfgRev };
}
function restoreConfigSnapshot(prevData, prevRev) {
  for (const k of CFG_KEYS) {
    try {
      if (k in prevData) localStorage.setItem(k, prevData[k]);
      else localStorage.removeItem(k);
    } catch {}
  }
  cfgRev = prevRev;
  try { localStorage.setItem("sodium.cfgRev", String(cfgRev)); } catch {}
}

// Reload the in-memory state from localStorage after an import
// (or after a rollback): services, pins, groups, prefs, and the
// Rust-side settings. Split out of applyImport so a failed
// import can run it a second time against the restored config.
async function reloadImportedState(oldUrls, oldPinned) {
  services = store.load();
  if (healDuplicateIds(services) > 0) store.save(services);
  pinned = store.pinned();
  disabled = store.disabled();
  loadGroups();
  reloadSplitPrefs();
  showNames = localStorage.getItem("sodium.showNames") === "1";
  iconSize = parseInt(localStorage.getItem("sodium.iconSize") || "48", 10) || 48;
  applyIconSize();
  theme = localStorage.getItem("sodium.theme") || "obsidian";
  if (theme !== "glass") theme = "obsidian";
  applyTheme();
  lang = normalizeLang(localStorage.getItem("sodium.lang"));
  applyI18nDom();
  try { zoomByService = JSON.parse(localStorage.getItem("sodium.zoomByService") || "{}"); } catch { zoomByService = {}; }
  try { downloads = JSON.parse(localStorage.getItem("sodium.downloads") || "[]"); } catch { downloads = []; }
  renderDlBtn();
  el("showNamesToggle").checked = showNames;
  el("themeSel").value = theme;
  el("langSel").value = lang;
  invoke("set_lang", { lang }).catch(() => {});
  el("maxAlive").value = localStorage.getItem("sodium.maxAlive") || "1";

  // Push the restored settings into Rust. The maxAlive value
  // goes through parseInt with a hard fallback so a corrupt
  // stored string can never reach set_max_alive as NaN.
  const importedMax = parseInt(localStorage.getItem("sodium.maxAlive") || "1", 10);
  invoke("set_max_alive", { max: Number.isNaN(importedMax) ? 1 : importedMax });
  resyncMute();
  for (const id of pinned) invoke("set_pinned", { id, pinned: true });
  for (const s of services) { pushNotifPolicy(s); pushMediaPolicy(s); }
  for (const id of oldPinned) {
    if (!pinned.has(id)) invoke("set_pinned", { id, pinned: false });
  }

  // Webviews of services that vanished or changed URL must stop;
  // close_webview keeps their profile folders (sessions survive).
  let activeGone = false;
  for (const [id, url] of oldUrls) {
    const now = services.find(s => s.id === id);
    if (!now || now.url !== url) {
      await invoke("close_webview", { id });
      if (activeId === id) activeGone = true;
    }
  }
  if (activeId && !services.some(s => s.id === activeId)) activeGone = true;
  if (activeGone) {
    activeId = null;
    el("activeName").textContent = "Ludiem";
    el("welcome").style.display = "";
    showZoom();
  }
  for (let i = 0; i < 3; i++) {
    const sl = splitSlots[i];
    if (sl && sl.kind === "service" && (!services.some(s => s.id === sl.id) || sl.id === activeId)) {
      splitSlots[i] = null;
      splitPicking[i] = false;
      splitSlotRenderKeys[i] = null;
      invoke("split_set_slot_service", { slot: i + 1, id: null, url: null }).catch(() => {});
    }
  }
  saveSplitPrefs();
  if (activeGone && splitOn) await exitSplit();
  layoutSplitChrome();

  render();
  renderManage();
  refreshSplitBtn();
  renderSplitPicker();
  paintCustomGlyphs();
  paintLockSettings();
  paintAdblockPanel();
  paintRestoreBackupBtn();
  renderDownloads();
  renderInbox();
}

// Keyboard: Escape closes the link popup or any open panel;
// Ctrl/Cmd + 1..9 switches services; Alt+Space opens the quick
// switcher (fallback for when focus sits in this UI webview —
// inside a service webview the Rust global shortcut covers it).
window.addEventListener("keydown", async (e) => {
  // App lock (v0.15.0): every UI-side shortcut fallback below
  // is dead while locked; the lock screen's own PIN field has
  // its own key handler and is unaffected.
  if (appLocked) return;
  if (e.altKey && e.code === "Space") {
    e.preventDefault();
    openQuickSwitch();
    return;
  }
  if (e.key === "Escape") {
    // Replace-picking has its own Esc: back to the companion
    // that is parked behind the picker (v0.9.1).
    if (splitPicking.some(Boolean)) { await cancelSplitPick(); return; }
    if (!groupMenu.hidden) { hideGroupMenu(); return; }
    if (linkPopupOpen) { await closeLinkPopup(); return; }
    const open = allPanels.find(p => !p.hidden);
    if (open) {
      // Same implicit-dismiss guards as the outside-click path:
      // Escape on the discard confirmation cancels back to the
      // edit dialog; Escape on a dirty edit draft asks first.
      if (open === confirmPanel && confirmReturnTo) { await cancelConfirm(); return; }
      if (open === editPanel && editIsDirty()) { confirmDiscardEdit(); return; }
      // R34: Escape on a typed group name asks first, like edit.
      if (open === groupNamePanel && groupNameIsDirty()) { askDiscardGroupName(); return; }
      if (open === settingsPanel && settingsReturnEditId) { await closeSettingsOrReturn(); return; }
      if (open === quickPanel) { await dismissQuickSwitch(); return; }
      await closePanels();
      return;
    }
  }
  if ((e.ctrlKey || e.metaKey) && /^[1-9]$/.test(e.key)) {
    const s = services[Number(e.key) - 1];
    // S17 (v0.17.2): a disabled service opens its context menu
    // instead of doing nothing silently — the same behaviour
    // the quick palette already has for it.
    if (s) switchOrOpenCtx(s);
  }
  // Ctrl+, opens Settings (v0.12.0) — same fallback role as
  // Alt+Space above: inside a service webview the Rust global
  // shortcut ("shortcut-settings") covers it instead.
  if ((e.ctrlKey || e.metaKey) && e.key === ",") {
    e.preventDefault();
    openSettings();
  }
});

// Zoom for the service view (browser-style page zoom), remembered PER
// SERVICE: WhatsApp can sit at 125% while Gmail stays at 100%. The old
// single "sodium.zoom" value remains as the default for services that
// have never been adjusted individually.
const ZOOM_STEPS = [0.5, 0.6, 0.7, 0.8, 0.9, 1.0, 1.1, 1.25, 1.5, 1.75, 2.0];
function getDefaultZoom() { return parseFloat(localStorage.getItem("sodium.zoom") || "1") || 1; }
let zoomByService = {};
try { zoomByService = JSON.parse(localStorage.getItem("sodium.zoomByService") || "{}"); } catch { zoomByService = {}; }
function zoomFor(id) { return (id && zoomByService[id]) || getDefaultZoom(); }
function zoomIdxFor(id) {
  const i = ZOOM_STEPS.indexOf(zoomFor(id));
  return i < 0 ? ZOOM_STEPS.indexOf(1.0) : i;
}
function zoomTargetId() {
  if (splitOn && focusedServiceId) {
    if (focusedServiceId === activeId) return activeId;
    const cnt = splitPaneCount(splitLayout);
    for (let i = 0; i < cnt - 1; i++) {
      const sl = splitSlots[i];
      if (sl && sl.kind === "service" && sl.id === focusedServiceId && !splitPicking[i]) {
        return focusedServiceId;
      }
    }
  }
  return activeId;
}
function showZoom() {
  const tid = zoomTargetId();
  el("zoomLabel").textContent = Math.round(zoomFor(tid) * 100) + "%";
  const zoomCtl = document.querySelector(".zoomCtl");
  if (zoomCtl) {
    if (splitOn && tid) {
      const svc = services.find(x => x.id === tid);
      zoomCtl.title = svc ? tr("topbar.zoomTarget", { name: svc.name }) : tr("topbar.zoom");
    } else {
      zoomCtl.title = tr("topbar.zoom");
    }
  }
  for (let i = 0; i < splitSlotEls.length; i++) {
    const ui = splitSlotEls[i];
    const sl = splitSlots[i];
    if (!ui) continue;
    if (splitOn && sl && sl.kind === "service" && !splitPicking[i]) {
      ui.zLbl.textContent = Math.round(zoomFor(sl.id) * 100) + "%";
      ui.bar.classList.toggle("focused", tid === sl.id);
    } else {
      ui.bar.classList.remove("focused");
    }
  }
}
async function setZoomIdx(idx, targetIdOverride) {
  const scale = ZOOM_STEPS[idx];
  const tid = targetIdOverride !== undefined ? targetIdOverride : zoomTargetId();
  if (tid) {
    zoomByService[tid] = scale;
    localStorage.setItem("sodium.zoomByService", JSON.stringify(zoomByService)); scheduleConfigSave();
    await invoke("set_service_zoom", { id: tid, scale });
  } else {
    // No service open: the buttons adjust the default for new services.
    localStorage.setItem("sodium.zoom", String(scale)); scheduleConfigSave();
  }
  showZoom();
}
el("zoomIn").addEventListener("click", () => { const tid = zoomTargetId(); const i = zoomIdxFor(tid); if (i < ZOOM_STEPS.length - 1) setZoomIdx(i + 1, tid); });
el("zoomOut").addEventListener("click", () => { const tid = zoomTargetId(); const i = zoomIdxFor(tid); if (i > 0) setZoomIdx(i - 1, tid); });
el("zoomLabel").addEventListener("click", () => { const tid = zoomTargetId(); setZoomIdx(ZOOM_STEPS.indexOf(1.0), tid); });
showZoom();

// Startup: a newer config.json (Rust side) replaces the local
// working copy first; only then are settings pushed to Rust and
// the last session restored.
init();
// Boot-restore note (S18, v0.17.2): when the last service
// cannot be restored, say why instead of showing a bare
// welcome screen. Pure, so the logic test can cover it.
function bootRestoreNote(last, isDisabled) {
  if (!last) return tr("welcome.lastMissing");
  if (isDisabled) return tr("welcome.lastDisabled", { name: last.name });
  return "";
}

async function init() {
  await applyConfigFromRust();
  applyI18nDom();
  el("langSel").value = lang;
  invoke("set_lang", { lang }).catch(() => {});

  // Split gate, asked once up front; Rust recomputes it on
  // resize / move / scale changes and reports flips as
  // "split-gate" events.
  try { splitGateOk = await invoke("split_gate"); } catch { splitGateOk = false; }
  refreshSplitBtn();

  // Adblock state goes to Rust before any service webview is
  // created below: the script and the switch only apply at
  // webview-creation time.
  ytAdblockEnabled = localStorage.getItem("sodium.ytAdblock") !== "0";
  await pushAdblockToRust();

  // "Hidup bareng" setting: how many non-pinned services may stay
  // alive. Stored locally, pushed to Rust on startup and on change.
  const maxAliveSel = el("maxAlive");
  const savedMax = localStorage.getItem("sodium.maxAlive") || "1";
  maxAliveSel.value = savedMax;
  const savedMaxParsed = parseInt(savedMax, 10);
  invoke("set_max_alive", { max: Number.isNaN(savedMaxParsed) ? 1 : savedMaxParsed });
  maxAliveSel.addEventListener("change", () => {
    localStorage.setItem("sodium.maxAlive", maxAliveSel.value); scheduleConfigSave();
    invoke("set_max_alive", { max: Number(maxAliveSel.value) });
  });

  // Restore pinned flags into the Rust side on startup
  for (const id of pinned) invoke("set_pinned", { id, pinned: true });

  // Notification and media policies go to Rust too, before any
  // service webview is created below: the permission handler on
  // each webview reads them on every request.
  for (const s of services) { pushNotifPolicy(s); pushMediaPolicy(s); }
  // Mode Senyap (v0.13.0): config.json may have replaced the
  // stored model during applyConfigFromRust, so reload it and
  // push the effective bool before any webview exists.
  resyncMute();
  render();
  renderDlBtn();

  // App lock gate (v0.15.0): if a PIN credential exists, the
  // app starts locked — lock screen up, services hidden —
  // BEFORE anything below can show content. The session
  // restore further down is deferred until the first unlock.
  await initLockGate();

  // One-time favicon fetch for services that still have no icon image
  // (new custom services fetch theirs when they are added).
  for (const s of services) fetchFaviconFor(s);

  // Pinned services start hidden so their notifications work from
  // boot; the visible restore below reuses the webview if the
  // restored service is the pinned one.
  for (const id of pinned) {
    const s = services.find(x => x.id === id);
    if (s && !disabled.has(id)) {
      try { await invoke("start_service_hidden", { id: s.id, url: s.url }); } catch {}
    }
  }

  // First run: show the service picker once. Otherwise reopen the
  // service that was active when Sodium was closed, like Ferdium
  // does, instead of landing on the welcome screen. When the
  // boot gate locked the app, the whole restore is deferred and
  // runs on unlock (pinned services above still start hidden —
  // they are parked, never shown, while locked).
  const restoreSession = async () => {
    if (!localStorage.getItem("sodium.onboarded")) {
      openPicker();
    } else {
      const lastId = localStorage.getItem("sodium.lastActive");
      const last = services.find(s => s.id === lastId);
      let mainRestored = false;
      if (last && !disabled.has(last.id)) { await switchTo(last); mainRestored = true; }
      else if (lastId) {
        // S18 (v0.17.2): say why the welcome screen is showing
        // instead of the last service.
        el("ramNote").textContent = bootRestoreNote(last, last ? disabled.has(last.id) : false);
      }
      // Split view restore: the mode only comes back when it
      // was still ON when Sodium was closed — the
      // persisted sodium.splitOn flag (v0.15.1) decides, not
      // the mere existence of a stored companion (the choice
      // is kept across exits on purpose, so re-entering split
      // restores the same companion). enterSplit additionally
      // checks the gate right now and that the stored
      // companion is still usable next to the restored main.
      // R37: split can only come back with a main service — if
      // the main restore failed, say so instead of silently
      // leaving the flag set for next boot.
      if (localStorage.getItem("sodium.splitOn") === "1") {
        if (mainRestored) await enterSplit();
        else el("ramNote").textContent += tr("split.notRestored");
      }
    }
  };
  if (appLocked) deferredRestore = restoreSession;
  else await restoreSession();
  scheduleAutoUpdateChecks();
  scheduleYtAdblockCheck();
}

async function applyConfigFromRust() {
  try {
    // load_config settles fast with null when config.json does
    // not exist yet (first run: the local snapshot then seeds
    // it via scheduleConfigSave) — but a null produced by the
    // race timer while the invoke is STILL in flight means
    // Rust is merely slow, and the on-disk config may be newer
    // than the local snapshot: pushing the snapshot in that
    // case (the old behaviour) could roll the user's settings
    // back. A settled flag tells the two nulls apart; a slow
    // load gets one longer chance, and if it still has not
    // answered, this cycle applies nothing and saves nothing.
    let loadSettled = false;
    const loadP = invoke("load_config").then(v => { loadSettled = true; return v; });
    let text = await Promise.race([
      loadP,
      new Promise(r => setTimeout(() => r(null), 800)),
    ]);
    if (!loadSettled) {
      text = await Promise.race([
        loadP,
        new Promise(r => setTimeout(() => r(null), 2500)),
      ]);
      if (!loadSettled) return;
    }
    if (!text) { scheduleConfigSave(); return; }
    const snap = JSON.parse(text);
    if (!snap || !snap.data || !(snap.rev > cfgRev)) return;
    applyingConfig = true;
    for (const k of CFG_KEYS) {
      if (k in snap.data) localStorage.setItem(k, snap.data[k]);
      else localStorage.removeItem(k);
    }
    cfgRev = snap.rev;
    localStorage.setItem("sodium.cfgRev", String(cfgRev));
    applyingConfig = false;
    services = store.load();
    if (healDuplicateIds(services) > 0) store.save(services);
    pinned = store.pinned();
    disabled = store.disabled();
    loadGroups();
    reloadSplitPrefs();
    showNames = localStorage.getItem("sodium.showNames") === "1";
    iconSize = parseInt(localStorage.getItem("sodium.iconSize") || "48", 10) || 48;
    applyIconSize();
    theme = localStorage.getItem("sodium.theme") || "obsidian";
    if (theme !== "glass") theme = "obsidian";
    applyTheme();
    lang = normalizeLang(localStorage.getItem("sodium.lang"));
    applyI18nDom();
    try { zoomByService = JSON.parse(localStorage.getItem("sodium.zoomByService") || "{}"); } catch { zoomByService = {}; }
    el("showNamesToggle").checked = showNames;
    el("themeSel").value = theme;
    el("langSel").value = lang;
  } catch { applyingConfig = false; }
}
