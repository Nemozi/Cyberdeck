// PALA – Kalender, Wecker, Timer, Pinnwand und Decks. Zentrale für beide Cyberdecks.
// ===================== KONFIGURATION ======================
// Nur die öffentliche URL und den publishable Key eintragen,
// NIEMALS den service_role / secret Key!
const SUPABASE_URL = "https://xeiuctydfmhvapfyiikp.supabase.co";
const SUPABASE_ANON_KEY = "sb_publishable_rr1-S44G6vuk54ZRgV75ag_Zop7ptmq";
// ==========================================================

if (!window.supabase) {
  document.body.prepend(Object.assign(document.createElement("div"), {
    className: "banner",
    textContent: "Supabase-Bibliothek konnte nicht geladen werden. Bitte Internetverbindung prüfen.",
  }));
  throw new Error("supabase-js nicht geladen");
}

const MAX_ALARMS = 12;
const MAX_TIMERS = 12;
const DAY_NAMES = ["Mo", "Di", "Mi", "Do", "Fr", "Sa", "So"];
const ONLINE_MS = 20 * 60 * 1000;   // Gerät gilt als "online", wenn es so kürzlich synchronisiert hat

const $ = (id) => document.getElementById(id);
const configured = !SUPABASE_URL.includes("DEIN-PROJEKT") && !SUPABASE_ANON_KEY.startsWith("DEIN-");
const db = configured ? window.supabase.createClient(SUPABASE_URL, SUPABASE_ANON_KEY) : null;
const desktopQuery = window.matchMedia("(min-width: 900px)");
const isMobile = () => !desktopQuery.matches;

let user = null;
let alarms = [];
let timers = [];
let devices = [];
let events = [];              // aufgeklappte Termine der sichtbaren Woche
let editingAlarm = null;
let editingTimer = null;
let editingEvent = null;      // { id, occurrenceStart, seriesStart, repeat }
let anchor = startOfDay(new Date());   // ausgewählter Tag
let scrolledToMorning = false;

// ================================================================ Helpers
function el(tag, props = {}, ...children) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (v == null || v === false) continue;
    if (k === "class") node.className = v;
    else if (k === "style") node.style.cssText = v;
    else if (k.startsWith("on")) node.addEventListener(k.slice(2), v);
    else if (k in node) node[k] = v;
    else node.setAttribute(k, v);
  }
  for (const c of children.flat()) {
    if (c == null || c === false) continue;
    node.append(c instanceof Node ? c : document.createTextNode(String(c)));
  }
  return node;
}

/** Icon aus dem SVG-Sprite in index.html. */
function icon(name) {
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.setAttribute("aria-hidden", "true");
  const use = document.createElementNS("http://www.w3.org/2000/svg", "use");
  use.setAttribute("href", `#i-${name}`);
  svg.append(use);
  return svg;
}

function toast(message, type = "info") {
  const t = el("div", { class: `toast toast-${type}` }, message);
  $("toasts").append(t);
  setTimeout(() => t.classList.add("toast-hide"), 3000);
  setTimeout(() => t.remove(), 3300);
}

function errorText(err) {
  const msg = String(err?.message ?? err ?? "");
  if (/Failed to fetch|NetworkError|Load failed/i.test(msg)) return "Keine Verbindung zum Server.";
  if (msg === "Invalid login credentials") return "E-Mail oder Passwort ist falsch.";
  if (err?.code === "23514") return "Eingabe ungültig – bitte Länge und Format prüfen.";
  if (err?.code === "42501") return "Keine Berechtigung.";
  if (err?.code === "42P01" || err?.code === "PGRST205") return "Tabelle fehlt – wurden alle Migrationen (v2, v3) ausgeführt?";
  if (err?.code === "42703" || err?.code === "PGRST204") return "Spalte fehlt – wurden alle Migrationen (v2, v3) ausgeführt?";
  if (/Bucket not found/i.test(msg)) return "Bilder-Speicher fehlt – wurde migration_v3_pinnwand.sql ausgeführt?";
  if (/Maximal 30 Bilder/.test(msg)) return "Maximal 30 Bilder.";
  return msg || "Unbekannter Fehler.";
}

/** Führt eine Aktion aus; der Knopf ist solange gesperrt (ohne Textwechsel, nichts springt). */
async function busy(button, action, successMessage) {
  if (button.getAttribute("aria-busy") === "true") return;
  button.setAttribute("aria-busy", "true");
  button.disabled = true;
  try {
    await action();
    if (successMessage) toast(successMessage, "success");
  } catch (err) {
    console.error(err);
    toast(errorText(err), "error");
  } finally {
    button.removeAttribute("aria-busy");
    button.disabled = false;
  }
}

function check({ error, data }) {
  if (error) throw error;
  return data;
}

const pad = (n) => String(n).padStart(2, "0");
function startOfDay(d) { const x = new Date(d); x.setHours(0, 0, 0, 0); return x; }
function addDays(d, n) { const x = new Date(d); x.setDate(x.getDate() + n); return x; }
function mondayOf(d) { const x = startOfDay(d); return addDays(x, -((x.getDay() + 6) % 7)); }
const ymd = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
function parseYmd(s) { const [y, m, d] = String(s).split("-").map(Number); return new Date(y, m - 1, d); }
const sameDay = (a, b) => ymd(a) === ymd(b);
const hhmm = (d) => `${pad(d.getHours())}:${pad(d.getMinutes())}`;
const weekdayBit = (d) => 1 << ((d.getDay() + 6) % 7);   // Mo = 1 … So = 64
const fmt = (d, o) => d.toLocaleDateString("de-DE", o);
function isoWeek(d) {
  const t = new Date(Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()));
  t.setUTCDate(t.getUTCDate() + 4 - (t.getUTCDay() || 7));
  return Math.ceil(((t - Date.UTC(t.getUTCFullYear(), 0, 1)) / 864e5 + 1) / 7);
}
function dayWord(d, now = new Date()) {
  const diff = Math.round((startOfDay(d) - startOfDay(now)) / 864e5);
  if (diff === 0) return "heute";
  if (diff === 1) return "morgen";
  return fmt(d, { weekday: "short", day: "numeric", month: "numeric" });
}
function formatDuration(sec) {
  const h = Math.floor(sec / 3600), m = Math.floor((sec % 3600) / 60), s = sec % 60;
  if (h) return m || s ? `${h}:${pad(m)}${s ? `:${pad(s)}` : ""} Std` : `${h} Std`;
  if (!s) return `${m} Min`;
  if (!m) return `${s} Sek`;
  return `${m}:${pad(s)} Min`;
}
function formatCountdown(ms) {
  const total = Math.max(0, Math.ceil(ms / 1000));
  const h = Math.floor(total / 3600), m = Math.floor((total % 3600) / 60), s = total % 60;
  return h ? `${h}:${pad(m)}:${pad(s)}` : `${pad(m)}:${pad(s)}`;
}

function fillTimeSelect(sel, count, step = 1) {
  for (let i = 0; i < count; i += step) sel.add(new Option(pad(i), pad(i)));
}
/** Setzt ein Stunden/Minuten-Paar; ungewöhnliche Minuten werden ergänzt. */
function setTimePair(hourSel, minSel, h, m) {
  hourSel.value = pad(h);
  const mm = pad(m);
  if (![...minSel.options].some((o) => o.value === mm)) {
    minSel.add(new Option(mm, mm), [...minSel.options].find((o) => o.value > mm) || null);
  }
  minSel.value = mm;
}

function emptyState(iconName, text, actionLabel, onAction) {
  return el("div", { class: "card empty" }, icon(iconName), el("p", {}, text),
    actionLabel ? el("button", { class: "btn btn-primary", type: "button", onclick: onAction }, icon("plus"), actionLabel) : null);
}

// ================================================================ Sheets
let sheetOpener = null;
const openSheets = [];

function openSheet(id) {
  const sheet = $(id);
  sheetOpener = document.activeElement;
  sheet.hidden = false;
  sheet.style.zIndex = String(50 + openSheets.length);   // zuletzt geöffnet = oben
  sheet.querySelector(".sheet-body")?.scrollTo(0, 0);
  void sheet.offsetWidth;                       // Startzustand rendern, dann animieren
  sheet.classList.add("open");
  document.body.classList.add("sheet-open");
  openSheets.push(sheet);
  if (!isMobile()) {
    const first = sheet.querySelector(".sheet-body input:not([type=checkbox]):not([type=radio]):not([readonly]), .sheet-body select");
    setTimeout(() => first?.focus({ preventScroll: true }), 60);
  }
}

function closeSheet(sheet) {
  if (!sheet || sheet.hidden || !sheet.classList.contains("open")) return;
  const panel = sheet.querySelector(".sheet-panel");
  panel.style.transform = "";
  sheet.classList.remove("open");
  openSheets.splice(openSheets.indexOf(sheet), 1);
  if (!openSheets.length) document.body.classList.remove("sheet-open");
  const done = () => { if (!sheet.classList.contains("open")) sheet.hidden = true; };
  panel.addEventListener("transitionend", done, { once: true });
  setTimeout(done, 450);
  sheetOpener?.focus?.({ preventScroll: true });
}

for (const sheet of document.querySelectorAll(".sheet")) {
  sheet.addEventListener("click", (e) => { if (e.target === sheet) closeSheet(sheet); });
  for (const b of sheet.querySelectorAll("[data-close]")) b.addEventListener("click", () => closeSheet(sheet));

  // Am Handy: Kopfzeile nach unten ziehen schließt das Sheet
  const head = sheet.querySelector(".sheet-head");
  const panel = sheet.querySelector(".sheet-panel");
  let startY = null, dy = 0;
  head.addEventListener("pointerdown", (e) => {
    if (!isMobile() || e.target.closest("button")) return;
    startY = e.clientY; dy = 0;
    panel.style.transition = "none";
    head.setPointerCapture(e.pointerId);
  });
  head.addEventListener("pointermove", (e) => {
    if (startY == null) return;
    dy = Math.max(0, e.clientY - startY);
    panel.style.transform = `translateY(${dy}px)`;
  });
  const end = () => {
    if (startY == null) return;
    startY = null;
    panel.style.transition = "";
    if (dy > 100) closeSheet(sheet);
    else panel.style.transform = "";
  };
  head.addEventListener("pointerup", end);
  head.addEventListener("pointercancel", end);
}
document.addEventListener("keydown", (e) => {
  if (e.key === "Escape" && openSheets.length) closeSheet(openSheets[openSheets.length - 1]);
});

// ================================================================ Auth
let signupMode = false;
function setAuthMode(signup) {
  signupMode = signup;
  $("auth-title").textContent = signup ? "Konto erstellen" : "Anmelden";
  $("auth-submit").textContent = signup ? "Konto erstellen" : "Anmelden";
  $("auth-switch-text").textContent = signup ? "Schon registriert?" : "Noch kein Konto?";
  $("auth-switch").textContent = signup ? "Anmelden" : "Konto erstellen";
  $("auth-password").autocomplete = signup ? "new-password" : "current-password";
}
$("auth-switch").addEventListener("click", () => setAuthMode(!signupMode));
$("auth-form").addEventListener("submit", (e) => {
  e.preventDefault();
  const email = $("auth-email").value.trim();
  const password = $("auth-password").value;
  busy($("auth-submit"), async () => {
    if (signupMode) {
      const data = check(await db.auth.signUp({
        email, password, options: { emailRedirectTo: location.origin + location.pathname },
      }));
      if (!data.session) {
        toast("Konto erstellt. Bitte E-Mail bestätigen und dann anmelden.", "success");
        setAuthMode(false);
      }
    } else {
      check(await db.auth.signInWithPassword({ email, password }));
    }
  });
});
$("logout-btn").addEventListener("click", async () => {
  if (!confirm("Abmelden?")) return;
  const { error } = await db.auth.signOut();
  if (error) toast(errorText(error), "error");
});

function showApp(session) {
  user = session?.user ?? null;
  $("auth-view").hidden = !!user;
  $("app-view").hidden = !user;
  if (!user) return;
  $("user-email").textContent = user.email;
  route();
  reloadAll();
}

function reloadAll() {
  loadEvents();
  loadAlarms();
  loadTimers();
  loadDevices();
  loadSettings();
  loadWeather();
  loadMessages();
  loadImages();
  loadBoardSettings();
}

// ================================================================ Navigation
const VIEWS = ["calendar", "alarms", "timers", "board", "decks"];
function route() {
  const view = VIEWS.includes(location.hash.slice(1)) ? location.hash.slice(1) : "calendar";
  for (const sheet of [...openSheets]) closeSheet(sheet);
  for (const v of VIEWS) $(`view-${v}`).hidden = v !== view;
  for (const a of document.querySelectorAll(".nav-item")) {
    const on = a.dataset.view === view;
    a.classList.toggle("active", on);
    if (on) a.setAttribute("aria-current", "page"); else a.removeAttribute("aria-current");
  }
  window.scrollTo(0, 0);
  if (view === "calendar") requestAnimationFrame(() => { sizeSchedule(); scrollToMorning(); });
}
window.addEventListener("hashchange", route);

// ================================================================ Kalender
const hourPx = () => $("time-labels").getBoundingClientRect().height / 24;

function renderTimeAxis() {
  $("time-labels").replaceChildren(...Array.from({ length: 24 }, (_, h) =>
    el("div", { class: "time-label", style: `top:${(h / 24) * 100}%` }, `${pad(h)}:00`)));
}

/** Kalenderfläche füllt den Bildschirm bis zur Tab-Leiste und scrollt intern. */
function sizeSchedule() {
  const s = $("schedule");
  if ($("view-calendar").hidden || !s.offsetParent) return;
  const top = s.getBoundingClientRect().top + window.scrollY;
  const tabbar = isMobile() ? document.querySelector(".nav").offsetHeight : 0;
  const bottomGap = isMobile() ? 16 : 32;
  s.style.height = `${Math.max(340, window.innerHeight - top - tabbar - bottomGap)}px`;
}

function visibleDays() {
  if (isMobile()) return [startOfDay(anchor)];
  const mon = mondayOf(anchor);
  return Array.from({ length: 7 }, (_, i) => addDays(mon, i));
}

function renderTitle() {
  const now = new Date();
  const mon = mondayOf(anchor), sun = addDays(mon, 6);
  $("cal-title").textContent = fmt(anchor, { month: "long" }) +
    (anchor.getFullYear() !== now.getFullYear() ? ` ${anchor.getFullYear()}` : "");
  $("cal-subtitle").textContent = isMobile()
    ? `${fmt(anchor, { weekday: "long", day: "numeric", month: "long" })} · KW ${isoWeek(anchor)}`
    : `KW ${isoWeek(mon)} · ${fmt(mon, { day: "numeric", month: "short" })} – ${fmt(sun, { day: "numeric", month: "short", year: "numeric" })}`;
  $("today-btn").disabled = isMobile() ? sameDay(anchor, now) : sameDay(mondayOf(now), mon);
}

function renderWeekStrip() {
  const now = new Date();
  const mon = mondayOf(anchor);
  $("week-strip").replaceChildren(...Array.from({ length: 7 }, (_, i) => {
    const d = addDays(mon, i);
    const start = d.getTime(), end = addDays(d, 1).getTime();
    const has = events.some((ev) => ev.start.getTime() < end && ev.end.getTime() > start);
    const selected = sameDay(d, anchor);
    return el("button", {
      type: "button",
      class: `wd${sameDay(d, now) ? " today" : ""}${selected ? " selected" : ""}${has ? " has" : ""}`,
      "aria-pressed": String(selected),
      "aria-label": fmt(d, { weekday: "long", day: "numeric", month: "long" }) + (has ? ", Termine" : ""),
      onclick: () => setAnchor(d),
    }, el("small", {}, DAY_NAMES[i]), el("strong", {}, d.getDate()));
  }));
}

/** Wöchentliche Serien in einzelne Termine im Bereich [from, to) aufklappen. */
function expand(rows, from, to) {
  const out = [];
  for (const r of rows) {
    const start = new Date(r.starts_at), end = new Date(r.ends_at);
    const dur = end - start;
    const push = (s) => {
      const e = new Date(s.getTime() + dur);
      if (e > from && s < to) out.push({ ...r, start: s, end: e, seriesStart: start });
    };
    if (!r.repeat_weekly) { push(start); continue; }
    const until = r.repeat_until ? addDays(parseYmd(r.repeat_until), 1) : null;
    let k = Math.max(0, Math.floor((from - end) / (7 * 864e5)));
    for (let guard = 0; guard < 60; guard++, k++) {
      const s = new Date(start);
      s.setDate(s.getDate() + 7 * k);       // lokale Uhrzeit bleibt über Sommerzeit gleich
      if (s >= to || (until && s >= until)) break;
      push(s);
    }
  }
  return out.sort((a, b) => a.start - b.start);
}

let loadedWeek = null;
async function loadEvents() {
  if (!user) return;
  const mon = mondayOf(anchor);
  const from = mon, to = addDays(mon, 7);
  try {
    const rows = check(await db.from("calendar_events")
      .select("id, title, detail, starts_at, ends_at, color, repeat_weekly, repeat_until")
      .lt("starts_at", to.toISOString())
      .or(`ends_at.gt.${from.toISOString()},repeat_weekly.eq.true`)
      .order("starts_at")
      .limit(1000));
    if (ymd(mondayOf(anchor)) !== ymd(mon)) return;   // inzwischen weitergeblättert
    events = expand(rows, from, to);
    loadedWeek = ymd(mon);
  } catch (err) {
    console.error(err);
    toast(`Kalender: ${errorText(err)}`, "error");
    events = [];
  }
  renderCalendar();
  requestAnimationFrame(scrollToMorning);
}

/** Überlappende Termine nebeneinander legen. */
function layoutDay(items) {
  items.sort((a, b) => a.s - b.s || b.e - a.e);
  let cluster = [], clusterEnd = -1;
  const flush = () => {
    const cols = [];
    for (const x of cluster) {
      let i = cols.findIndex((end) => end <= x.s);
      if (i < 0) i = cols.length;
      cols[i] = x.e;
      x.col = i;
    }
    for (const x of cluster) x.cols = cols.length;
    cluster = [];
  };
  for (const x of items) {
    if (cluster.length && x.s >= clusterEnd) { flush(); clusterEnd = -1; }
    cluster.push(x);
    clusterEnd = Math.max(clusterEnd, x.e);
  }
  flush();
  return items;
}

function renderCalendar(direction = 0) {
  renderTitle();
  renderWeekStrip();
  const now = new Date();
  const days = visibleDays();
  const container = $("days");
  // Termine einer anderen Woche nicht anzeigen, solange die neue lädt
  const shown = ymd(mondayOf(anchor)) === loadedWeek ? events : [];
  container.replaceChildren(...days.map((day) => {
    const dayStart = day.getTime(), dayEnd = addDays(day, 1).getTime();
    const body = el("div", { class: "day-body" });
    body.addEventListener("click", (e) => {
      if (e.target !== body) return;
      const minutes = Math.floor((e.offsetY / hourPx()) * 2) * 30;   // auf 30 Min abrunden
      const start = new Date(day);
      start.setMinutes(minutes);
      openEventSheet(null, start);
    });

    const segments = shown
      .filter((ev) => ev.start.getTime() < dayEnd && ev.end.getTime() > dayStart)
      .map((ev) => ({
        ev,
        s: Math.max(0, (ev.start.getTime() - dayStart) / 60000),
        e: Math.min(1440, (ev.end.getTime() - dayStart) / 60000),
      }));
    for (const { ev, s, e, col, cols } of layoutDay(segments)) {
      const short = e - s < 45;
      body.append(el("div", {
        class: `ev ${ev.color || "blue"}${ev.end < now ? " past" : ""}`,
        style: `top:${(s / 1440) * 100}%;height:calc(${Math.max(((e - s) / 1440) * 100, 1.2)}% - 2px);` +
               `left:calc(${(col / cols) * 100}% + 3px);width:calc(${100 / cols}% - 6px)`,
        tabIndex: 0, role: "button",
        "aria-label": `${hhmm(ev.start)} bis ${hhmm(ev.end)}, ${ev.title}`,
        onclick: () => openEventSheet(ev),
        onkeydown: (k) => { if (k.key === "Enter" || k.key === " ") { k.preventDefault(); openEventSheet(ev); } },
      },
        ev.repeat_weekly ? el("span", { class: "ev-rep" }, icon("repeat")) : null,
        short ? null : el("div", { class: "ev-time" }, `${hhmm(ev.start)}–${hhmm(ev.end)}`),
        el("div", { class: "ev-title" }, short ? `${hhmm(ev.start)} ${ev.title}` : ev.title),
        ev.detail && !short ? el("div", { class: "ev-detail" }, ev.detail) : null));
    }

    if (sameDay(day, now)) {
      body.append(el("div", { class: "now-line", style: `top:${((now.getHours() * 60 + now.getMinutes()) / 1440) * 100}%` }));
    }
    const wd = (day.getDay() + 6) % 7;
    return el("div", { class: `day${sameDay(day, now) ? " today" : ""}${wd >= 5 ? " weekend" : ""}` },
      el("div", { class: "day-head" },
        fmt(day, { weekday: "short" }),
        el("span", { class: "num" }, day.getDate())),
      body);
  }));
  if (direction) {
    container.classList.remove("slide-next", "slide-prev");
    void container.offsetWidth;
    container.classList.add(direction > 0 ? "slide-next" : "slide-prev");
  }
}
$("days").addEventListener("animationend", (e) => e.currentTarget.classList.remove("slide-next", "slide-prev"));

function scrollToMorning() {
  if (scrolledToMorning || $("view-calendar").hidden) return;
  const px = hourPx();
  if (!px) return;
  scrolledToMorning = true;
  $("schedule").scrollTop = Math.max(0, Math.min(7, new Date().getHours() - 1)) * px;
}

function setAnchor(day) {
  const target = startOfDay(day);
  const direction = Math.sign(target - anchor);
  anchor = target;
  renderCalendar(direction);            // sofort umschalten
  if (ymd(mondayOf(anchor)) !== loadedWeek) loadEvents();   // andere Woche: Termine nachladen
}
const step = () => (isMobile() ? 1 : 7);
$("prev-btn").addEventListener("click", () => setAnchor(addDays(anchor, -step())));
$("next-btn").addEventListener("click", () => setAnchor(addDays(anchor, step())));
$("today-btn").addEventListener("click", () => {
  scrolledToMorning = false;
  setAnchor(new Date());
  requestAnimationFrame(scrollToMorning);
});
$("add-event").addEventListener("click", () => openEventSheet(null));

// Wischen: im Kalender = Tag wechseln, auf der Wochenleiste = Woche wechseln
function onSwipe(node, handler) {
  let x0 = null, y0 = 0;
  node.addEventListener("touchstart", (e) => { x0 = e.touches[0].clientX; y0 = e.touches[0].clientY; }, { passive: true });
  node.addEventListener("touchend", (e) => {
    if (x0 == null) return;
    const dx = e.changedTouches[0].clientX - x0, dy = e.changedTouches[0].clientY - y0;
    x0 = null;
    if (Math.abs(dx) > 60 && Math.abs(dx) > Math.abs(dy) * 1.5) handler(dx < 0 ? 1 : -1);
  }, { passive: true });
}
onSwipe($("schedule"), (dir) => { if (isMobile()) setAnchor(addDays(anchor, dir)); });
onSwipe($("week-strip"), (dir) => setAnchor(addDays(anchor, 7 * dir)));

desktopQuery.addEventListener("change", () => { renderCalendar(); sizeSchedule(); });
window.addEventListener("resize", () => requestAnimationFrame(sizeSchedule));

// ---------------------------------------------------------------- Termin-Sheet
for (const k of ["start", "end"]) {
  fillTimeSelect($(`event-${k}-hour`), 24);
  fillTimeSelect($(`event-${k}-minute`), 60, 5);
}
$("event-repeat").addEventListener("change", () => { $("event-until-row").hidden = !$("event-repeat").checked; });

function openEventSheet(ev, presetStart = null) {
  $("event-form").reset();
  editingEvent = ev ? { id: ev.id, occurrenceStart: ev.start, seriesStart: ev.seriesStart, repeat: ev.repeat_weekly } : null;
  let start, end;
  if (ev) {
    start = ev.start;
    end = ev.end;
    $("event-title").value = ev.title;
    $("event-detail").value = ev.detail ?? "";
    $("event-repeat").checked = !!ev.repeat_weekly;
    $("event-until").value = ev.repeat_until ?? "";
    const radio = document.querySelector(`input[name="event-color"][value="${ev.color || "blue"}"]`);
    if (radio) radio.checked = true;
  } else {
    start = presetStart ?? (() => {
      const d = new Date(anchor), n = new Date();
      d.setHours(sameDay(d, n) ? Math.min(23, n.getHours() + 1) : 9, 0, 0, 0);
      return d;
    })();
    end = new Date(start.getTime() + 3600e3);
  }
  $("event-date").value = ymd(start);
  setTimePair($("event-start-hour"), $("event-start-minute"), start.getHours(), start.getMinutes());
  setTimePair($("event-end-hour"), $("event-end-minute"), end.getHours(), end.getMinutes());
  $("event-until-row").hidden = !$("event-repeat").checked;
  $("event-series-note").hidden = !ev?.repeat_weekly;
  $("event-sheet-title").textContent = ev ? "Termin" : "Neuer Termin";
  $("event-delete").hidden = !ev;
  $("event-delete").textContent = ev?.repeat_weekly ? "Serie löschen" : "Termin löschen";
  openSheet("event-sheet");
}

$("event-form").addEventListener("submit", (e) => {
  e.preventDefault();
  busy($("event-submit"), async () => {
    const title = $("event-title").value.trim();
    if (!title) throw new Error("Bitte einen Titel eingeben.");
    const date = parseYmd($("event-date").value);
    if (isNaN(date)) throw new Error("Bitte ein Datum wählen.");
    const sh = Number($("event-start-hour").value), sm = Number($("event-start-minute").value);
    let start = new Date(date);
    start.setHours(sh, sm);
    let end = new Date(date);
    end.setHours(Number($("event-end-hour").value), Number($("event-end-minute").value));
    if (end <= start) end = addDays(end, 1);   // z. B. 23:00–01:00 geht über Mitternacht

    // Bei einer Serie wird die Verschiebung auf den Serienanfang übertragen.
    if (editingEvent?.repeat && $("event-repeat").checked) {
      const shiftDays = Math.round((startOfDay(start) - startOfDay(editingEvent.occurrenceStart)) / 864e5);
      const dur = end - start;
      start = addDays(startOfDay(editingEvent.seriesStart), shiftDays);
      start.setHours(sh, sm);
      end = new Date(start.getTime() + dur);
    }

    const repeat = $("event-repeat").checked;
    const row = {
      title,
      detail: $("event-detail").value.trim(),
      starts_at: start.toISOString(),
      ends_at: end.toISOString(),
      color: document.querySelector('input[name="event-color"]:checked')?.value ?? "blue",
      repeat_weekly: repeat,
      repeat_until: repeat && $("event-until").value ? $("event-until").value : null,
    };
    const wasEdit = !!editingEvent;
    if (wasEdit) check(await db.from("calendar_events").update(row).eq("id", editingEvent.id));
    else check(await db.from("calendar_events").insert(row));
    closeSheet($("event-sheet"));
    await loadEvents();
    toast(wasEdit ? "Termin geändert." : "Termin gesichert.", "success");
  });
});

$("event-delete").addEventListener("click", () => {
  if (!editingEvent) return;
  if (!confirm(editingEvent.repeat ? "Die ganze Serie löschen?" : "Termin löschen?")) return;
  busy($("event-delete"), async () => {
    check(await db.from("calendar_events").delete().eq("id", editingEvent.id));
    closeSheet($("event-sheet"));
    await loadEvents();
  }, "Termin gelöscht.");
});

// ================================================================ Status-Leiste
/** Nächstes Klingeln eines Weckers (lokale Zeit) oder null. */
function nextRing(a, now = new Date()) {
  if (!a.enabled) return null;
  const [h, m] = a.time.split(":").map(Number);
  if (a.days) {
    for (let d = 0; d <= 7; d++) {
      const t = addDays(startOfDay(now), d);
      t.setHours(h, m, 0, 0);
      if (t > now && (a.days & weekdayBit(t))) return t;
    }
    return null;
  }
  if (!a.once_date) return null;
  const t = parseYmd(a.once_date);
  t.setHours(h, m, 0, 0);
  return t > now ? t : null;
}

function nextOccurrenceDate(time, now = new Date()) {
  const [h, m] = time.split(":").map(Number);
  const t = startOfDay(now);
  t.setHours(h, m, 0, 0);
  return ymd(t > now ? t : addDays(t, 1));
}

const runningTimers = (now = Date.now()) => timers.filter((t) => t.ends_at && new Date(t.ends_at) > now);

function renderStatus() {
  const now = new Date();
  const chips = [];
  const next = alarms.map((a) => ({ a, t: nextRing(a, now) })).filter((x) => x.t).sort((x, y) => x.t - y.t)[0];
  if (next) {
    chips.push(el("a", { class: "chip", href: "#alarms" }, icon("alarm"), `${dayWord(next.t, now)} ${hhmm(next.t)}`));
  }
  for (const t of runningTimers(now)) {
    chips.push(el("a", { class: "chip hot", href: "#timers" }, icon("timer"),
      el("span", { class: "mono", "data-ends": t.ends_at }, formatCountdown(new Date(t.ends_at) - now)),
      t.label !== formatDuration(t.duration_seconds) ? ` ${t.label}` : ""));
  }
  const active = devices.filter((d) => !d.revoked_at);
  if (active.length) {
    const online = active.filter((d) => d.last_seen_at && now - new Date(d.last_seen_at) < ONLINE_MS);
    chips.push(el("a", { class: `chip${online.length ? " ok" : ""}`, href: "#decks" }, icon("deck"),
      `${online.length}/${active.length} online`));
  }
  $("status-strip").replaceChildren(...chips);
  requestAnimationFrame(sizeSchedule);
}

// Countdowns jede Sekunde, Listen/Kalender jede Minute
setInterval(() => {
  const now = Date.now();
  for (const node of document.querySelectorAll("[data-ends]")) {
    const left = new Date(node.dataset.ends) - now;
    node.textContent = left > 0 ? formatCountdown(left) : "00:00";
  }
}, 1000);
let lastMinute = new Date().getMinutes();
setInterval(() => {
  if (!user || new Date().getMinutes() === lastMinute) return;
  lastMinute = new Date().getMinutes();
  renderCalendar();
  renderStatus();
  renderAlarms();
  renderTimers();
  renderMessages();
  renderImages();
}, 5000);
document.addEventListener("visibilitychange", () => { if (!document.hidden && user) reloadAll(); });
// Was am 1.54" ein- oder ausgeschaltet wird, erscheint hier ohne Neuladen (jede Minute)
setInterval(() => {
  if (document.hidden || !user || openSheets.length) return;
  loadAlarms();
  loadTimers();
  loadDevices();
}, 60 * 1000);

/** Hält sort_order passend zur Anzeige (Wecker nach Uhrzeit, Timer nach Dauer),
 *  damit die Decks dieselbe Reihenfolge zeigen. Schreibt nur Abweichungen. */
async function normalizeOrder(table, sortedRows) {
  const changes = sortedRows
    .map((r, i) => ({ r, order: (i + 1) * 10 }))
    .filter(({ r, order }) => r.sort_order !== order);
  if (!changes.length) return;
  const results = await Promise.all(changes.map(({ r, order }) =>
    db.from(table).update({ sort_order: order }).eq("id", r.id)));
  results.forEach(check);
  changes.forEach(({ r, order }) => { r.sort_order = order; });
}

// ================================================================ Wecker
fillTimeSelect($("alarm-hour"), 24);
fillTimeSelect($("alarm-minute"), 60);
$("alarm-days").replaceChildren(...DAY_NAMES.map((name, i) =>
  el("label", {}, el("input", { type: "checkbox", value: String(1 << i), onchange: updateAlarmWhen }), el("span", {}, name))));
for (const b of document.querySelectorAll("#alarm-sheet [data-days]")) {
  b.addEventListener("click", () => { setAlarmDays(Number(b.dataset.days)); updateAlarmWhen(); });
}
for (const id of ["alarm-hour", "alarm-minute", "alarm-enabled"]) $(id).addEventListener("change", updateAlarmWhen);

function getAlarmDays() {
  return [...$("alarm-days").querySelectorAll("input")].reduce((m, i) => m | (i.checked ? Number(i.value) : 0), 0);
}
function setAlarmDays(mask) {
  for (const i of $("alarm-days").querySelectorAll("input")) i.checked = !!(mask & Number(i.value));
}
const getAlarmTime = () => `${$("alarm-hour").value}:${$("alarm-minute").value}`;
const timeKey = (a) => a.time.slice(0, 5);

function describeDays(mask) {
  if (mask === 127) return "Täglich";
  if (mask === 31) return "Mo–Fr";
  if (mask === 96) return "Wochenende";
  return DAY_NAMES.filter((_, i) => mask & (1 << i)).join(" ");
}

function updateAlarmWhen() {
  const days = getAlarmDays();
  for (const chip of document.querySelectorAll("#alarm-sheet [data-days]")) {
    chip.classList.toggle("selected", Number(chip.dataset.days) === days);
  }
  const draft = { enabled: $("alarm-enabled").checked, time: getAlarmTime(), days };
  draft.once_date = days ? null : nextOccurrenceDate(draft.time);
  const t = nextRing(draft);
  $("alarm-when").textContent = !draft.enabled
    ? "Inaktiv: bleibt als Schnellwahl im Weckermenü des 1.54\"."
    : t ? `${days ? describeDays(days) : "Einmal"} · klingelt ${dayWord(t)} um ${hhmm(t)}` : "";
}

function openAlarmSheet(a = null) {
  if (!a && alarms.length >= MAX_ALARMS) return toast(`Maximal ${MAX_ALARMS} Wecker.`, "error");
  editingAlarm = a;
  $("alarm-form").reset();
  const [h, m] = a ? timeKey(a).split(":") : ["07", "00"];
  $("alarm-hour").value = h;
  $("alarm-minute").value = m;
  $("alarm-label").value = a && a.label !== timeKey(a) ? a.label : "";
  $("alarm-enabled").checked = a ? a.enabled : true;
  setAlarmDays(a ? a.days : 31);
  $("alarm-sheet-title").textContent = a ? "Wecker" : "Neuer Wecker";
  $("alarm-delete").hidden = !a;
  updateAlarmWhen();
  openSheet("alarm-sheet");
}
$("add-alarm").addEventListener("click", () => openAlarmSheet());

$("alarm-form").addEventListener("submit", (e) => {
  e.preventDefault();
  busy($("alarm-submit"), async () => {
    const time = getAlarmTime();
    const days = getAlarmDays();
    const enabled = $("alarm-enabled").checked;
    const row = {
      time,
      label: $("alarm-label").value.trim() || time,
      days,
      enabled,
      once_date: days ? null : (enabled ? nextOccurrenceDate(time) : null),
    };
    if (editingAlarm) {
      check(await db.from("alarm_options").update(row).eq("id", editingAlarm.id));
    } else {
      row.sort_order = 9990;      // wird nach dem Laden einsortiert
      check(await db.from("alarm_options").insert(row));
    }
    closeSheet($("alarm-sheet"));
    await loadAlarms();
  }, "Wecker gesichert.");
});

$("alarm-delete").addEventListener("click", () => {
  const a = editingAlarm;
  if (!a || !confirm(`Wecker ${timeKey(a)} löschen?`)) return;
  busy($("alarm-delete"), async () => {
    check(await db.from("alarm_options").delete().eq("id", a.id));
    closeSheet($("alarm-sheet"));
    await loadAlarms();
  }, "Wecker gelöscht.");
});

async function loadAlarms() {
  try {
    alarms = check(await db.from("alarm_options")
      .select('id, label, "time", enabled, days, once_date, sort_order')
      .order("time"));
    alarms.sort((x, y) => timeKey(x).localeCompare(timeKey(y)));
    await normalizeOrder("alarm_options", alarms);
  } catch (err) {
    $("alarm-groups").replaceChildren(emptyState("alarm", errorText(err)));
    return;
  }
  renderAlarms();
  renderStatus();
}

function alarmRow(a, now, highlight) {
  const t = nextRing(a, now);
  const custom = a.label !== timeKey(a);
  const when = !a.enabled ? (a.days ? describeDays(a.days) : "Schnellwahl")
    : a.days ? `${describeDays(a.days)} · ${dayWord(t, now)}`
    : t ? `Einmal · ${dayWord(t, now)}` : "Einmal · vorbei";

  const toggle = el("input", { type: "checkbox", checked: !!t, "aria-label": `Wecker ${timeKey(a)} aktiv` });
  toggle.addEventListener("change", async () => {
    toggle.disabled = true;
    try {
      const on = toggle.checked;
      const patch = { enabled: on };
      if (on && !a.days) patch.once_date = nextOccurrenceDate(a.time);
      check(await db.from("alarm_options").update(patch).eq("id", a.id));
      await loadAlarms();
    } catch (err) {
      toggle.checked = !toggle.checked;
      toggle.disabled = false;
      toast(errorText(err), "error");
    }
  });
  const sw = el("label", { class: "switch", onclick: (e) => e.stopPropagation() }, toggle, el("span"));

  return el("li", {
    class: `row tappable${t ? "" : " off"}${highlight ? " on" : ""}`,
    tabIndex: 0,
    onclick: () => openAlarmSheet(a),
    onkeydown: (e) => { if (e.key === "Enter" && e.target === e.currentTarget) openAlarmSheet(a); },
  },
    el("div", { class: "row-main" },
      el("span", { class: "row-big" }, timeKey(a)),
      el("span", { class: "row-sub" }, custom ? [el("b", {}, a.label), when === a.label ? "" : " · "] : null,
        custom && when === a.label ? "" : when)),
    el("div", { class: "row-trail" }, sw));
}

function renderAlarms() {
  const box = $("alarm-groups");
  if (!alarms.length) {
    box.replaceChildren(emptyState("alarm", "Noch keine Wecker.", "Wecker hinzufügen", () => openAlarmSheet()));
    return;
  }
  const now = new Date();
  const active = alarms.filter((a) => nextRing(a, now));
  const rest = alarms.filter((a) => !nextRing(a, now));
  const next = active.map((a) => ({ a, t: nextRing(a, now) })).sort((x, y) => x.t - y.t)[0]?.a;
  const section = (title, list) => el("section", {},
    el("h2", { class: "section-title" }, title),
    el("ul", { class: "group" }, list.map((a) => alarmRow(a, now, a === next))));
  box.replaceChildren(...[
    active.length ? section(`Aktiv · ${active.length}`, active) : null,
    rest.length ? section("Schnellwahl am 1.54\"", rest) : null,
  ].filter(Boolean));
}

// ================================================================ Timer
for (const b of document.querySelectorAll("#timer-quick [data-min]")) {
  b.addEventListener("click", () => {
    $("timer-min").value = b.dataset.min;
    $("timer-sec").value = 0;
    markTimerChip();
  });
}
for (const id of ["timer-min", "timer-sec"]) $(id).addEventListener("input", markTimerChip);
function markTimerChip() {
  const total = Number($("timer-min").value) * 60 + Number($("timer-sec").value);
  for (const b of document.querySelectorAll("#timer-quick [data-min]")) {
    b.classList.toggle("selected", Number(b.dataset.min) * 60 === total);
  }
}

function openTimerSheet(t = null) {
  if (!t && timers.length >= MAX_TIMERS) return toast(`Maximal ${MAX_TIMERS} Timer.`, "error");
  editingTimer = t;
  $("timer-form").reset();
  $("timer-min").value = t ? Math.floor(t.duration_seconds / 60) : 10;
  $("timer-sec").value = t ? t.duration_seconds % 60 : 0;
  $("timer-label").value = t && t.label !== formatDuration(t.duration_seconds) ? t.label : "";
  $("timer-sheet-title").textContent = t ? "Timer" : "Neuer Timer";
  $("timer-delete").hidden = !t;
  const running = t && t.ends_at && new Date(t.ends_at) > Date.now();
  $("timer-start-now").hidden = !!running;
  markTimerChip();
  openSheet("timer-sheet");
}
$("add-timer").addEventListener("click", () => openTimerSheet());

function readTimerForm() {
  const m = Number($("timer-min").value), s = Number($("timer-sec").value);
  if (!Number.isInteger(m) || !Number.isInteger(s) || m < 0 || s < 0 || s > 59) {
    throw new Error("Bitte ganze Minuten und Sekunden (0–59) eingeben.");
  }
  const duration_seconds = m * 60 + s;
  if (duration_seconds < 1 || duration_seconds > 86400) throw new Error("Dauer: 1 Sekunde bis 24 Stunden.");
  return { duration_seconds, label: $("timer-label").value.trim() || formatDuration(duration_seconds) };
}

async function saveTimer(startNow) {
  const row = readTimerForm();
  if (startNow) row.ends_at = new Date(Date.now() + row.duration_seconds * 1000).toISOString();
  if (editingTimer) {
    check(await db.from("timer_presets").update(row).eq("id", editingTimer.id));
  } else {
    row.sort_order = 9990;
    check(await db.from("timer_presets").insert(row));
  }
  closeSheet($("timer-sheet"));
  await loadTimers();
}
$("timer-form").addEventListener("submit", (e) => {
  e.preventDefault();
  busy($("timer-submit"), () => saveTimer(false), "Timer gesichert.");
});
$("timer-start-now").addEventListener("click", () => {
  if (!$("timer-form").reportValidity()) return;
  busy($("timer-start-now"), () => saveTimer(true), "Timer läuft auf den Decks.");
});
$("timer-delete").addEventListener("click", () => {
  const t = editingTimer;
  if (!t || !confirm(`Timer „${t.label}“ löschen?`)) return;
  busy($("timer-delete"), async () => {
    check(await db.from("timer_presets").delete().eq("id", t.id));
    closeSheet($("timer-sheet"));
    await loadTimers();
  }, "Timer gelöscht.");
});

async function loadTimers() {
  try {
    timers = check(await db.from("timer_presets")
      .select("id, label, duration_seconds, enabled, ends_at, sort_order")
      .order("duration_seconds"));
    timers.sort((x, y) => x.duration_seconds - y.duration_seconds);
    await normalizeOrder("timer_presets", timers);
  } catch (err) {
    $("timer-groups").replaceChildren(emptyState("timer", errorText(err)));
    return;
  }
  renderTimers();
  renderStatus();
}

function timerRow(t, now) {
  const running = t.ends_at && new Date(t.ends_at) > now;
  const custom = t.label !== formatDuration(t.duration_seconds);
  const startStop = el("button", {
    class: `btn btn-icon ${running ? "btn-ink" : "btn-teal"}`, type: "button",
    "aria-label": running ? `${t.label} stoppen` : `${t.label} starten`,
  }, icon(running ? "stop" : "play"));
  startStop.addEventListener("click", (e) => {
    e.stopPropagation();
    busy(startStop, async () => {
      const ends_at = running ? null : new Date(Date.now() + t.duration_seconds * 1000).toISOString();
      check(await db.from("timer_presets").update({ ends_at }).eq("id", t.id));
      await loadTimers();
    }, running ? "Timer gestoppt." : "Timer läuft auf den Decks.");
  });
  return el("li", {
    class: `row tappable${running ? " on" : ""}`,
    tabIndex: 0,
    onclick: () => openTimerSheet(t),
    onkeydown: (e) => { if (e.key === "Enter" && e.target === e.currentTarget) openTimerSheet(t); },
  },
    el("div", { class: "row-main" },
      running
        ? el("span", { class: "row-big", "data-ends": t.ends_at }, formatCountdown(new Date(t.ends_at) - now))
        : el("span", { class: "row-big" }, formatDuration(t.duration_seconds)),
      el("span", { class: "row-sub" },
        running ? `${custom ? `${t.label} · ` : ""}${formatDuration(t.duration_seconds)} · läuft` : custom ? t.label : "Vorlage")),
    el("div", { class: "row-trail" }, startStop));
}

function renderTimers() {
  const box = $("timer-groups");
  if (!timers.length) {
    box.replaceChildren(emptyState("timer", "Noch keine Timer.", "Timer hinzufügen", () => openTimerSheet()));
    return;
  }
  const now = Date.now();
  const running = runningTimers(now);
  const rest = timers.filter((t) => !running.includes(t));
  const section = (title, list) => el("section", {},
    el("h2", { class: "section-title" }, title),
    el("ul", { class: "group" }, list.map((t) => timerRow(t, now))));
  box.replaceChildren(...[
    running.length ? section("Läuft", running) : null,
    rest.length ? section("Vorlagen", rest) : null,
  ].filter(Boolean));
}


// ================================================================ Pinnwand
// Nachrichten: erscheinen ab show_at auf beiden Decks (Pico 20 Min, 1.54" bis Tastendruck).
// Bilder: werden hier im Browser in 400x300 Schwarzweiß umgerechnet (gerastert)
// und als Vorschau-PNG + 15000-Byte-Bitmap im privaten Storage abgelegt.
const MSG_MAX = 160;
const PICO_MSG_MS = 20 * 60 * 1000;
const MAX_IMAGES = 30;
const IMG_W = 400, IMG_H = 300;
const BUCKET = "deck-images";

let messages = [];
let images = [];               // { id, title, sort_order, created_at, url }
let boardSettings = { pico_mode: "dashboard", slide_minutes: 120, pico_image_id: null, pico_image_at: null, pico_image_hold: false };
let editingMessage = null;
let editingImage = null;
let sourceImage = null;        // geladenes <img> für die Umrechnung
let ditherResult = null;       // { bits: Uint8Array, canvas }

// ---------- Nachrichten
fillTimeSelect($("message-hour"), 24);
fillTimeSelect($("message-minute"), 60, 5);

function messageWhen() {
  const [h, m] = [Number($("message-hour").value), Number($("message-minute").value)];
  const d = parseYmd($("message-date").value);
  d.setHours(h, m, 0, 0);
  return d;
}
function setMessageWhen(d) {
  $("message-date").value = ymd(d);
  setTimePair($("message-hour"), $("message-minute"), d.getHours(), d.getMinutes());
  updateMessageWhen();
}
function updateMessageWhen() {
  const body = $("message-body").value;
  $("message-count").textContent = `${body.length}/${MSG_MAX}`;
  $("message-count").classList.toggle("full", body.length >= MSG_MAX);
  const t = messageWhen(), now = new Date();
  const soon = t - now <= 60 * 1000;
  $("message-when").textContent = Number.isNaN(t.getTime()) ? ""
    : soon ? "Erscheint sofort: großes Display beim nächsten Sync (ca. 1 Min), 1.54\" innerhalb von 5 Min."
    : `Erscheint ${dayWord(t, now)} um ${hhmm(t)} auf beiden Decks.`;
  const quick = { now: soon };
  for (const chip of document.querySelectorAll("#message-quick [data-when]")) {
    chip.classList.toggle("selected", !!quick[chip.dataset.when]);
  }
}
function quickWhen(key) {
  const d = new Date();
  if (key === "now") return d;
  if (key === "1h") { d.setTime(d.getTime() + 3600e3); d.setMinutes(Math.ceil(d.getMinutes() / 5) * 5, 0, 0); }
  if (key === "evening") { d.setHours(20, 0, 0, 0); if (d < new Date()) d.setDate(d.getDate() + 1); }
  if (key === "morning") { d.setDate(d.getDate() + 1); d.setHours(7, 0, 0, 0); }
  return d;
}
for (const b of document.querySelectorAll("#message-quick [data-when]")) {
  b.addEventListener("click", () => setMessageWhen(quickWhen(b.dataset.when)));
}
for (const id of ["message-body", "message-date", "message-hour", "message-minute"]) {
  $(id).addEventListener(id === "message-body" ? "input" : "change", updateMessageWhen);
}

function openMessageSheet(m = null) {
  editingMessage = m;
  $("message-form").reset();
  $("message-body").value = m ? m.body : "";
  setMessageWhen(m ? new Date(m.show_at) : new Date());
  $("message-sheet-title").textContent = m ? "Nachricht" : "Neue Nachricht";
  $("message-delete").hidden = !m;
  openSheet("message-sheet");
}
$("add-message").addEventListener("click", () => openMessageSheet());

$("message-form").addEventListener("submit", (e) => {
  e.preventDefault();
  busy($("message-submit"), async () => {
    const body = $("message-body").value.replace(/\s+/g, " ").trim();
    if (!body) throw new Error("Bitte eine Nachricht eingeben.");
    let when = messageWhen();
    if (Number.isNaN(when.getTime())) throw new Error("Bitte Datum und Uhrzeit wählen.");
    // "jetzt" (oder knapp vorbei) = sofort; weiter in der Vergangenheit ergibt keinen Sinn
    if (when < Date.now() - 10 * 60 * 1000) throw new Error("Der Zeitpunkt liegt in der Vergangenheit.");
    if (when < Date.now()) when = new Date();
    const row = { body: body.slice(0, MSG_MAX), show_at: when.toISOString() };
    if (editingMessage) check(await db.from("deck_messages").update(row).eq("id", editingMessage.id));
    else check(await db.from("deck_messages").insert(row));
    closeSheet($("message-sheet"));
    await loadMessages();
  }, "Nachricht gesichert.");
});

$("message-delete").addEventListener("click", () => {
  const m = editingMessage;
  if (!m || !confirm("Nachricht löschen?")) return;
  busy($("message-delete"), async () => {
    check(await db.from("deck_messages").delete().eq("id", m.id));
    closeSheet($("message-sheet"));
    await loadMessages();
  }, "Nachricht gelöscht.");
});

async function loadMessages() {
  try {
    messages = check(await db.from("deck_messages").select("id, body, show_at, created_at")
      .order("show_at", { ascending: false }).limit(30));
  } catch (err) {
    $("message-groups").replaceChildren(emptyState("msg", errorText(err)));
    return;
  }
  renderMessages();
}

/** Die Nachricht, die gerade auf den Decks steht (neueste fällige). */
function currentMessage(now = Date.now()) {
  return messages.find((m) => new Date(m.show_at) <= now) ?? null;
}

function messageRow(m, now, current) {
  const t = new Date(m.show_at);
  const onPico = m === current && now - t < PICO_MSG_MS;
  const sub = t > now ? `${dayWord(t)} ${hhmm(t)}`
    : onPico ? `seit ${hhmm(t)} · Pico noch ${Math.max(1, Math.ceil((PICO_MSG_MS - (now - t)) / 60000))} Min`
    : m === current ? `${dayWord(t)} ${hhmm(t)} · 1.54" bis Tastendruck`
    : `${dayWord(t)} ${hhmm(t)}`;
  const badge = t > now ? el("span", { class: "badge" }, "geplant")
    : m === current ? el("span", { class: "badge ok" }, "aktuell") : null;
  return el("li", {
    class: `row tappable${onPico ? " on" : ""}${t <= now && m !== current ? " off" : ""}`,
    tabIndex: 0,
    onclick: () => openMessageSheet(m),
    onkeydown: (e) => { if (e.key === "Enter" && e.target === e.currentTarget) openMessageSheet(m); },
  },
    el("div", { class: "row-main" },
      el("span", { class: "msg-body" }, m.body),
      el("span", { class: "row-sub" }, sub)),
    badge ? el("div", { class: "row-trail" }, badge) : null);
}

function renderMessages() {
  const box = $("message-groups");
  if (!box) return;
  if (!messages.length) {
    box.replaceChildren(emptyState("msg", "Noch keine Nachrichten.", "Nachricht schreiben", () => openMessageSheet()));
    return;
  }
  const now = Date.now();
  const current = currentMessage(now);
  const planned = messages.filter((m) => new Date(m.show_at) > now).reverse();   // nächste zuerst
  const shown = messages.filter((m) => new Date(m.show_at) <= now).slice(0, 10);
  const section = (title, list) => el("section", {},
    el("h3", { class: "section-title" }, title),
    el("ul", { class: "group" }, list.map((m) => messageRow(m, now, current))));
  box.replaceChildren(...[
    planned.length ? section(`Geplant · ${planned.length}`, planned) : null,
    shown.length ? section("Angezeigt", shown) : null,
  ].filter(Boolean));
}

// ---------- Diashow-Einstellungen
async function loadBoardSettings() {
  try {
    // Mit Bildauswahl (Migration v4); fehlt sie noch, ohne.
    let res = await db.from("user_settings")
      .select("pico_mode, slide_minutes, pico_image_id, pico_image_at, pico_image_hold").eq("user_id", user.id).maybeSingle();
    if (res.error) res = await db.from("user_settings").select("pico_mode, slide_minutes").eq("user_id", user.id).maybeSingle();
    const s = check(res);
    if (s) boardSettings = {
      pico_mode: s.pico_mode ?? "dashboard", slide_minutes: s.slide_minutes ?? 120,
      pico_image_id: s.pico_image_id ?? null, pico_image_at: s.pico_image_at ?? null, pico_image_hold: s.pico_image_hold === true,
    };
  } catch (err) {
    console.warn("Pinnwand-Einstellungen:", errorText(err));
  }
  for (const r of document.querySelectorAll('input[name="pico-mode"]')) r.checked = r.value === boardSettings.pico_mode;
  const sel = $("slide-minutes");
  const v = String(boardSettings.slide_minutes);
  if (![...sel.options].some((o) => o.value === v)) sel.add(new Option(`${v} Minuten`, v));
  sel.value = v;
  renderImages();
}

async function saveBoardSettings(patch, message) {
  const previous = { ...boardSettings };
  boardSettings = { ...boardSettings, ...patch };
  try {
    check(await db.from("user_settings").upsert(
      { user_id: user.id, ...patch, updated_at: new Date().toISOString() }, { onConflict: "user_id" }));
    toast(message, "success");
  } catch (err) {
    boardSettings = previous;
    toast(errorText(err), "error");
    loadBoardSettings();
  }
  renderImages();
}
for (const r of document.querySelectorAll('input[name="pico-mode"]')) {
  r.addEventListener("change", () => {
    if (r.value === "slideshow" && !images.length) toast("Noch keine Bilder – das Display zeigt solange die Übersicht.");
    saveBoardSettings({ pico_mode: r.value },
      r.value === "slideshow" ? "Diashow an. Das große Display wechselt beim nächsten Sync." : "Das große Display zeigt wieder die Übersicht.");
  });
}
$("slide-minutes").addEventListener("change", (e) =>
  saveBoardSettings({ slide_minutes: Number(e.target.value) }, "Gesichert."));

// ---------- Bilder
async function loadImages() {
  try {
    const rows = check(await db.from("deck_images").select("id, title, sort_order, created_at")
      .order("sort_order").order("created_at"));
    const paths = rows.map((r) => `${user.id}/${r.id}.png`);
    let urls = [];
    if (paths.length) {
      const { data, error } = await db.storage.from(BUCKET).createSignedUrls(paths, 3600);
      if (error) throw error;
      urls = data ?? [];
    }
    images = rows.map((r, i) => ({ ...r, url: urls[i]?.signedUrl ?? "" }));
  } catch (err) {
    $("image-grid").replaceChildren(el("p", { class: "footnote" }, errorText(err)));
    return;
  }
  renderImages();
}

/** Welches Bild der Pico gerade zeigt – gleiche Rechnung wie auf dem Gerät:
 *  ohne Auswahl nach Uhrzeit; mit Auswahl ab diesem Bild weiter (oder festgehalten). */
function currentImageIndex(now = Date.now()) {
  const n = images.length;
  if (!n) return -1;
  const slideS = boardSettings.slide_minutes * 60;
  const nowS = Math.floor(now / 1000);
  const picked = images.findIndex((img) => img.id === boardSettings.pico_image_id);
  if (picked < 0) return Math.floor(nowS / slideS) % n;
  if (boardSettings.pico_image_hold) return picked;
  const atS = boardSettings.pico_image_at ? Math.floor(new Date(boardSettings.pico_image_at).getTime() / 1000) : nowS;
  return (picked + Math.floor(Math.max(0, nowS - atS) / slideS)) % n;
}

function isHeld(img) {
  return boardSettings.pico_image_hold && boardSettings.pico_image_id === img?.id;
}

/** Bild auswählen: hold=false -> ab jetzt, danach weiter wechseln; hold=true -> festhalten. */
function showImageNow(img, hold) {
  return saveBoardSettings(
    { pico_image_id: img.id, pico_image_at: new Date().toISOString(), pico_image_hold: hold },
    hold ? "Festgehalten. Das große Display zeigt das Bild in spätestens einer Minute."
         : "Das große Display zeigt das Bild in spätestens einer Minute, danach geht die Diashow weiter.");
}

function releaseImage() {
  return saveBoardSettings({ pico_image_id: null, pico_image_at: null, pico_image_hold: false },
    "Die Diashow wechselt wieder automatisch.");
}

function renderImages() {
  const grid = $("image-grid");
  if (!grid) return;
  $("image-count").textContent = images.length ? `${images.length}/${MAX_IMAGES}` : "";
  // Das Badge erscheint immer: am Pico kann ein Kippschalter die Diashow einschalten.
  const showing = currentImageIndex();
  const held = images.find(isHeld);
  const tiles = images.map((img, i) => el("button", {
    class: `image-tile${i === showing ? " now" : ""}`, type: "button",
    "aria-label": img.title ? `Bild ${img.title}` : `Bild ${i + 1}`,
    onclick: () => openImageSheet(img),
  },
    img.url ? el("img", { src: img.url, alt: "", loading: "lazy" }) : null,
    i === showing ? el("span", { class: "badge ok tile-badge" }, held ? "festgehalten" : "ist dran") : null));
  if (images.length < MAX_IMAGES) {
    tiles.push(el("button", { class: "image-tile image-add", type: "button", onclick: pickImage },
      el("span", {}, icon("plus"), el("br"), "Bild hinzufügen")));
  }
  grid.replaceChildren(...tiles);
  const status = $("image-status");
  if (status) {
    status.hidden = !held;
    if (held) {
      status.replaceChildren(
        el("span", {}, `Festgehalten: ${held.title || `Bild ${images.indexOf(held) + 1}`}`),
        el("button", { class: "btn-link strong", type: "button", onclick: releaseImage }, "Automatisch wechseln"));
    }
  }
}

function pickImage() {
  if (images.length >= MAX_IMAGES) return toast(`Maximal ${MAX_IMAGES} Bilder.`, "error");
  $("image-file").value = "";
  $("image-file").click();
}
$("add-image").addEventListener("click", pickImage);

$("image-file").addEventListener("change", () => {
  const file = $("image-file").files?.[0];
  if (!file) return;
  if (!file.type.startsWith("image/")) return toast("Bitte eine Bilddatei wählen.", "error");
  const url = URL.createObjectURL(file);
  const img = new Image();
  img.onload = () => {
    sourceImage = img;
    editingImage = null;
    $("image-sheet-title").textContent = "Bild hinzufügen";
    $("image-submit").hidden = false;
    $("image-controls").hidden = false;
    $("image-delete").hidden = true;
    $("image-pick").hidden = true;
    $("image-title").value = file.name.replace(/\.[^.]+$/, "").slice(0, 48);
    $("image-bright").value = 0;
    $("image-contrast").value = 20;
    for (const r of document.querySelectorAll('input[name="image-fit"]')) r.checked = r.value === "cover";
    renderDither();
    openSheet("image-sheet");
  };
  img.onerror = () => { URL.revokeObjectURL(url); toast("Das Bild konnte nicht gelesen werden.", "error"); };
  img.src = url;
});
for (const id of ["image-bright", "image-contrast"]) $(id).addEventListener("input", renderDither);
for (const r of document.querySelectorAll('input[name="image-fit"]')) r.addEventListener("change", renderDither);

/**
 * Rechnet das Bild in 400x300 Schwarzweiß um (Atkinson-Rasterung, wirkt auf
 * E-Ink ruhiger als Floyd-Steinberg) und zeichnet die Vorschau.
 * Bits: Zeile für Zeile, 50 Bytes pro Zeile, höchstes Bit links, 1 = schwarz.
 */
function renderDither() {
  if (!sourceImage) return;
  const canvas = $("image-canvas");
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  const fit = document.querySelector('input[name="image-fit"]:checked')?.value ?? "cover";
  const sw = sourceImage.naturalWidth, sh = sourceImage.naturalHeight;
  const scale = fit === "cover" ? Math.max(IMG_W / sw, IMG_H / sh) : Math.min(IMG_W / sw, IMG_H / sh);
  const dw = sw * scale, dh = sh * scale;
  ctx.fillStyle = "#fff";
  ctx.fillRect(0, 0, IMG_W, IMG_H);
  ctx.imageSmoothingQuality = "high";
  ctx.drawImage(sourceImage, (IMG_W - dw) / 2, (IMG_H - dh) / 2, dw, dh);

  const px = ctx.getImageData(0, 0, IMG_W, IMG_H);
  const bright = Number($("image-bright").value);
  const c = Number($("image-contrast").value);
  const factor = (259 * (c + 255)) / (255 * (259 - c));
  const gray = new Float32Array(IMG_W * IMG_H);
  for (let i = 0; i < gray.length; i++) {
    const r = px.data[i * 4], g = px.data[i * 4 + 1], b = px.data[i * 4 + 2];
    const y = 0.299 * r + 0.587 * g + 0.114 * b;
    gray[i] = factor * (y - 128) + 128 + bright;
  }
  const bits = new Uint8Array((IMG_W * IMG_H) / 8);
  const spread = [[1, 0], [2, 0], [-1, 1], [0, 1], [1, 1], [0, 2]];
  for (let y = 0; y < IMG_H; y++) {
    for (let x = 0; x < IMG_W; x++) {
      const i = y * IMG_W + x;
      const black = gray[i] < 128;
      const err = (gray[i] - (black ? 0 : 255)) / 8;
      for (const [dx, dy] of spread) {
        const nx = x + dx, ny = y + dy;
        if (nx >= 0 && nx < IMG_W && ny < IMG_H) gray[ny * IMG_W + nx] += err;
      }
      const v = black ? 0 : 255;
      px.data[i * 4] = px.data[i * 4 + 1] = px.data[i * 4 + 2] = v;
      px.data[i * 4 + 3] = 255;
      if (black) bits[i >> 3] |= 0x80 >> (x & 7);
    }
  }
  ctx.putImageData(px, 0, 0);
  ditherResult = { bits, canvas };
}

$("image-submit").addEventListener("click", () => {
  if (!ditherResult || editingImage) return;
  busy($("image-submit"), async () => {
    const title = $("image-title").value.trim().slice(0, 48);
    const row = check(await db.from("deck_images")
      .insert({ title, sort_order: (images.at(-1)?.sort_order ?? 0) + 10 }).select("id").single());
    const base = `${user.id}/${row.id}`;
    try {
      const png = await new Promise((ok, fail) => ditherResult.canvas.toBlob((b) => (b ? ok(b) : fail(new Error("PNG fehlgeschlagen"))), "image/png"));
      check(await db.storage.from(BUCKET).upload(`${base}.png`, png, { contentType: "image/png", upsert: true }));
      const bin = new Blob([ditherResult.bits], { type: "application/octet-stream" });
      check(await db.storage.from(BUCKET).upload(`${base}.bin`, bin, { contentType: "application/octet-stream", upsert: true }));
    } catch (err) {
      // Halbe Uploads aufräumen, damit der Pico keine kaputte Liste bekommt
      await db.storage.from(BUCKET).remove([`${base}.png`, `${base}.bin`]);
      await db.from("deck_images").delete().eq("id", row.id);
      throw err;
    }
    closeSheet($("image-sheet"));
    await loadImages();
  }, boardSettings.pico_mode === "slideshow" ? "Bild hochgeladen." : "Bild hochgeladen. Für die Diashow oben „Diashow“ wählen.");
});

function openImageSheet(img) {
  editingImage = img;
  sourceImage = null;
  ditherResult = null;
  $("image-sheet-title").textContent = img.title || "Bild";
  $("image-submit").hidden = true;
  $("image-controls").hidden = true;
  $("image-delete").hidden = false;
  $("image-pick").hidden = false;
  const held = isHeld(img);
  $("image-show-now").hidden = held;
  $("image-hold").textContent = held ? "Nicht mehr festhalten" : "Festhalten";
  const canvas = $("image-canvas");
  const ctx = canvas.getContext("2d");
  ctx.fillStyle = "#fff";
  ctx.fillRect(0, 0, IMG_W, IMG_H);
  if (img.url) {
    const preview = new Image();
    preview.crossOrigin = "anonymous";
    preview.onload = () => ctx.drawImage(preview, 0, 0, IMG_W, IMG_H);
    preview.src = img.url;
  }
  openSheet("image-sheet");
}

$("image-show-now").addEventListener("click", () => {
  const img = editingImage;
  if (!img) return;
  closeSheet($("image-sheet"));
  showImageNow(img, false);
});
$("image-hold").addEventListener("click", () => {
  const img = editingImage;
  if (!img) return;
  closeSheet($("image-sheet"));
  if (isHeld(img)) releaseImage();
  else showImageNow(img, true);
});

$("image-delete").addEventListener("click", () => {
  const img = editingImage;
  if (!img || !confirm("Bild löschen? Es verschwindet auch vom großen Display.")) return;
  busy($("image-delete"), async () => {
    check(await db.from("deck_images").delete().eq("id", img.id));
    await db.storage.from(BUCKET).remove([`${user.id}/${img.id}.png`, `${user.id}/${img.id}.bin`]);
    closeSheet($("image-sheet"));
    await loadImages();
  }, "Bild gelöscht.");
});

// ================================================================ Decks
function fmtStamp(iso) {
  if (!iso) return "noch nie";
  const d = new Date(iso), min = Math.round((Date.now() - d) / 60000);
  if (min < 1) return "gerade eben";
  if (min < 60) return `vor ${min} Min`;
  if (min < 12 * 60) return `vor ${Math.round(min / 60)} Std`;
  return `${dayWord(d) === "heute" ? "heute" : fmt(d, { weekday: "short", day: "numeric", month: "numeric" })}, ${hhmm(d)}`;
}

$("add-device").addEventListener("click", () => {
  $("device-form").hidden = false;
  $("device-result").hidden = true;
  $("device-name").value = "Pico 4.2";
  openSheet("device-sheet");
});
$("device-form").addEventListener("submit", (e) => {
  e.preventDefault();
  busy($("device-submit"), async () => {
    const { data, error } = await db.functions.invoke("register-device", { body: { name: $("device-name").value.trim() } });
    if (error) {
      let detail = "";
      try { detail = (await error.context?.json())?.error ?? ""; } catch { /* kein JSON */ }
      throw new Error(detail || error.message);
    }
    if (!data?.device_id || !data?.device_token) throw new Error("Die Registrierung lieferte keine Zugangsdaten.");
    $("device-id-value").value = data.device_id;
    $("device-token-value").value = data.device_token;
    $("device-form").hidden = true;
    $("device-result").hidden = false;
    await loadDevices();
  }, "Gerät registriert. Token jetzt sichern!");
});
for (const [btn, field] of [["copy-device-id", "device-id-value"], ["copy-device-token", "device-token-value"]]) {
  $(btn).addEventListener("click", () => busy($(btn), () => navigator.clipboard.writeText($(field).value), "Kopiert."));
}

async function loadDevices() {
  try {
    devices = check(await db.from("devices").select("id, name, revoked_at, created_at, last_seen_at").order("created_at"));
  } catch (err) {
    $("device-list").replaceChildren(el("li", { class: "empty" }, errorText(err)));
    return;
  }
  renderStatus();
  if (!devices.length) {
    $("device-list").replaceChildren(el("li", { class: "empty" }, icon("deck"), el("p", {}, "Noch kein Gerät registriert.")));
    return;
  }
  const now = Date.now();
  const sorted = [...devices].sort((a, b) => !!a.revoked_at - !!b.revoked_at);
  $("device-list").replaceChildren(...sorted.map((d) => {
    const online = !d.revoked_at && d.last_seen_at && now - new Date(d.last_seen_at) < ONLINE_MS;
    const badge = d.revoked_at ? el("span", { class: "badge off" }, "widerrufen")
      : el("span", { class: `badge${online ? " ok" : ""}` }, online ? "online" : "offline");
    let trail = null;
    if (!d.revoked_at) {
      trail = el("button", { class: "btn-link destructive", type: "button" }, "Widerrufen");
      trail.addEventListener("click", () => {
        if (!confirm(`„${d.name}“ widerrufen? Das Gerät kann danach nicht mehr synchronisieren.`)) return;
        busy(trail, async () => {
          check(await db.from("devices").update({ revoked_at: new Date().toISOString() }).eq("id", d.id));
          await loadDevices();
        }, "Gerät widerrufen.");
      });
    }
    return el("li", { class: `row${d.revoked_at ? " off" : ""}` },
      el("div", { class: "row-main" },
        el("span", { class: "row-title" }, d.name, " ", badge),
        el("span", { class: "row-sub" }, `Letzter Sync: ${fmtStamp(d.last_seen_at)}`)),
      trail ? el("div", { class: "row-trail" }, trail) : null);
  }));
}
$("devices-reload").addEventListener("click", (e) => busy(e.currentTarget, () => Promise.all([loadDevices(), loadWeather()])));

async function loadSettings() {
  try {
    const s = check(await db.from("user_settings").select("latitude, longitude, place_name").eq("user_id", user.id).maybeSingle());
    $("set-lat").value = s?.latitude ?? "";
    $("set-lon").value = s?.longitude ?? "";
    $("set-place").value = s?.place_name ?? "";
  } catch (err) {
    toast(`Standort: ${errorText(err)}`, "error");
  }
}

$("set-locate").addEventListener("click", () => {
  if (!navigator.geolocation) return toast("Dein Browser unterstützt keine Standortabfrage.", "error");
  navigator.geolocation.getCurrentPosition(
    (pos) => {
      $("set-lat").value = pos.coords.latitude.toFixed(4);
      $("set-lon").value = pos.coords.longitude.toFixed(4);
      toast("Standort übernommen – bitte sichern.");
    },
    (err) => toast(`Standort nicht verfügbar: ${err.message}`, "error"),
    { timeout: 10000 },
  );
});

$("settings-form").addEventListener("submit", (e) => {
  e.preventDefault();
  busy($("settings-submit"), async () => {
    const latText = $("set-lat").value, lonText = $("set-lon").value;
    if ((latText === "") !== (lonText === "")) throw new Error("Bitte Breiten- und Längengrad zusammen angeben.");
    const lat = latText === "" ? null : Math.round(Number(latText) * 1e4) / 1e4;
    const lon = lonText === "" ? null : Math.round(Number(lonText) * 1e4) / 1e4;
    if (lat !== null && (!(lat >= -90 && lat <= 90) || !(lon >= -180 && lon <= 180))) {
      throw new Error("Koordinaten außerhalb des gültigen Bereichs.");
    }
    check(await db.from("user_settings").upsert({
      user_id: user.id, latitude: lat, longitude: lon,
      place_name: $("set-place").value.trim() || null, updated_at: new Date().toISOString(),
    }, { onConflict: "user_id" }));
  }, "Gesichert. Das Wetter kommt beim nächsten Geräte-Sync.");
});

async function loadWeather() {
  const box = $("weather-box");
  try {
    const w = check(await db.from("weather_cache").select("*").eq("user_id", user.id).maybeSingle());
    if (!w) {
      box.replaceChildren(el("p", { class: "footnote" }, "Noch keine Wetterdaten. Sie entstehen beim nächsten Geräte-Sync, sobald ein Standort gesichert ist."));
      return;
    }
    const r = (v) => (v == null ? "–" : Math.round(v));
    const meta = [
      `Max ${r(w.today_max_c)}° · Min ${r(w.today_min_c)}°`,
      [w.humidity_pct != null ? `${r(w.humidity_pct)} % Feuchte` : null,
        w.wind_kmh != null ? `Wind ${r(w.wind_kmh)} km/h` : null,
        w.precip_pct != null ? `Regen ${w.precip_pct} %` : null].filter(Boolean).join(" · "),
      w.sunrise ? `Sonne ${w.sunrise}–${w.sunset}` : null,
    ].filter(Boolean);
    box.replaceChildren(...[
      el("div", { class: "weather-now" },
        el("span", { class: "temp" }, `${r(w.current_temp_c)}°`),
        el("span", {}, el("b", {}, w.condition ?? ""), w.feels_c != null ? ` · gefühlt ${r(w.feels_c)}°` : "")),
      el("div", { class: "weather-meta" }, meta.map((m) => el("span", {}, m)),
        w.advice ? el("b", { class: "weather-advice" }, w.advice) : null),
      (w.forecast ?? []).length ? el("ul", { class: "forecast" }, w.forecast.map((d) => el("li", {},
        el("b", {}, new Date(`${d.date}T12:00:00`).toLocaleDateString("de-DE", { weekday: "short" })),
        el("span", { class: "mono" }, `${d.min_c}°/${d.max_c}°`),
        el("span", { class: "footnote" }, d.condition)))) : null,
      el("p", { class: "footnote weather-stamp" }, `Aktualisiert: ${fmtStamp(w.fetched_at)}`),
    ].filter(Boolean));
  } catch (err) {
    box.replaceChildren(el("p", { class: "footnote" }, errorText(err)));
  }
}

// ================================================================ Als App installieren
// Android/Chrome/Edge: eigener Knopf über beforeinstallprompt.
// iOS/iPadOS: nur über Teilen -> "Zum Home-Bildschirm" möglich, daher eine Anleitung.
let installPrompt = null;
const isStandalone = () => matchMedia("(display-mode: standalone)").matches || navigator.standalone === true;
const isIOS = () => /iphone|ipad|ipod/i.test(navigator.userAgent) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);

function renderInstall() {
  const section = $("install-section");
  if (!section) return;
  if (isStandalone()) { section.hidden = true; return; }
  section.hidden = false;
  $("install-btn").hidden = !installPrompt;
  let text;
  if (installPrompt) text = "Installiere die Website als App: eigenes Symbol auf dem Startbildschirm, Vollbild ohne Browserleiste.";
  else if (isIOS()) text = "So wird die Website zur App: unten (iPad: oben rechts) auf Teilen tippen, dann „Zum Home-Bildschirm“ und „Hinzufügen“. Danach startet Cyberdeck vom Startbildschirm im Vollbild.";
  else text = "So wird die Website zur App: im Browser-Menü (⋮) „App installieren“ oder „Zum Startbildschirm hinzufügen“ wählen.";
  $("install-text").textContent = text;
}

window.addEventListener("beforeinstallprompt", (e) => {
  e.preventDefault();
  installPrompt = e;
  renderInstall();
});
window.addEventListener("appinstalled", () => {
  installPrompt = null;
  renderInstall();
  toast("Cyberdeck ist installiert und liegt jetzt auf dem Startbildschirm.", "success");
});
$("install-btn").addEventListener("click", async () => {
  if (!installPrompt) return;
  const prompt = installPrompt;
  installPrompt = null;
  prompt.prompt();
  await prompt.userChoice.catch(() => null);
  renderInstall();
});
matchMedia("(display-mode: standalone)").addEventListener?.("change", renderInstall);
renderInstall();

// ================================================================ Start
renderTimeAxis();
if (!db) {
  $("config-warning").hidden = false;
} else {
  db.auth.onAuthStateChange((event, session) => {
    // Nur bei echtem Benutzerwechsel neu laden (nicht bei Token-Refresh).
    if ((session?.user?.id ?? null) !== (user?.id ?? null) || event === "INITIAL_SESSION") {
      setTimeout(() => showApp(session), 0);
    }
  });
}
