// PALA device-sync – liefert beiden Cyberdecks (1.54" und Pico 4.2") denselben
// Snapshot. Deploy:  supabase functions deploy device-sync --no-verify-jwt
//
// Anfrage vom Gerät:
//   GET  /functions/v1/device-sync[?max_events=40&days=14]
//   POST /functions/v1/device-sync   (gleiche Parameter, Antwort wie GET)
//        Body: { "alarm_changes": [ ... ] }  – am Gerät geänderte Wecker:
//          { "op": "set",    "id": "<uuid>", "enabled": true, "once_date": "2026-12-07" | null }
//          { "op": "create", "time": "06:45", "days": 0, "once_date": "2026-12-07", "label": "06:45", "enabled": true }
//          { "op": "delete", "id": "<uuid>" }
//        Die Änderungen werden zuerst gespeichert, dann kommt der neue Snapshot.
//   GET  /functions/v1/device-sync?image=<bild-uuid>
//        Liefert ein Pinnwand-Bild als 15000 Bytes (400x300, 1 Bit pro Pixel,
//        Zeile für Zeile, höchstes Bit links, 1 = schwarz) für den Pico.
//   Authorization: Bearer <device-token>
//   X-Device-ID:   <device-uuid>
//
// Antwort: schema_version 1 (abwärtskompatibel, nur neue Felder ergänzt).
//   messages: Nachrichten der letzten 24 h und nächsten 48 h, aufsteigend
//   images:   Bilder für die Diashow (nur IDs), pico: Modus + Minuten pro Bild
//             + optional image_id/image_at/hold (auf der Website gewähltes Bild)
import { createClient } from "jsr:@supabase/supabase-js@2";

const SUPABASE_URL = Deno.env.get("SUPABASE_URL")!;
const SERVICE_KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
const db = createClient(SUPABASE_URL, SERVICE_KEY, { auth: { persistSession: false } });

const WEATHER_MAX_AGE_MS = 15 * 60 * 1000;
const WEATHER_LIVE_MS = 30 * 60 * 1000;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const IMAGE_BYTES = 400 * 300 / 8;

function json(status: number, body: unknown) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" },
  });
}

async function sha256Hex(text: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

function timingSafeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

// ---------------------------------------------------------------- Zeitzonen
/** Offset der Zeitzone in Minuten (z. B. +60 für Berlin im Winter). */
function tzOffsetMin(date: Date, tz: string): number {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: tz, hourCycle: "h23",
    year: "numeric", month: "2-digit", day: "2-digit",
    hour: "2-digit", minute: "2-digit", second: "2-digit",
  }).formatToParts(date);
  const get = (t: string) => Number(parts.find((p) => p.type === t)?.value);
  const asUtc = Date.UTC(get("year"), get("month") - 1, get("day"), get("hour"), get("minute"), get("second"));
  return Math.round((asUtc - date.getTime()) / 60000);
}

/** Beginn des lokalen Kalendertags (00:00 in tz) als Date. */
function localDayStart(date: Date, tz: string): Date {
  const ymd = new Intl.DateTimeFormat("en-CA", { timeZone: tz }).format(date); // YYYY-MM-DD
  const [y, m, d] = ymd.split("-").map(Number);
  const guess = new Date(Date.UTC(y, m - 1, d));
  return new Date(guess.getTime() - tzOffsetMin(guess, tz) * 60000);
}

/** Verschiebt um n Wochen und behält die lokale Uhrzeit (Sommerzeit!). */
function addWeeksLocal(date: Date, weeks: number, tz: string): Date {
  const shifted = new Date(date.getTime() + weeks * 7 * 864e5);
  return new Date(shifted.getTime() + (tzOffsetMin(date, tz) - tzOffsetMin(shifted, tz)) * 60000);
}

const epoch = (d: Date) => Math.floor(d.getTime() / 1000);

function pickedImage(s: Record<string, unknown> | null, imgs: { id: string }[]) {
  const id = typeof s?.pico_image_id === "string" ? s.pico_image_id : null;
  if (!id || !imgs.some((i) => i.id === id)) return {};
  const at = s?.pico_image_at ? new Date(String(s.pico_image_at)) : null;
  return {
    image_id: id,
    image_at: at && !isNaN(at.getTime()) ? epoch(at) : 0,
    hold: s?.pico_image_hold === true,
  };
}

// Einstellungen lesen. Fehlen die Spalten der Bildauswahl noch (Migration v4
// nicht gelaufen), ohne sie weitermachen, damit Ort, Zeitzone usw. bleiben.
const SETTINGS_BASE = "timezone, latitude, longitude, place_name, pico_mode, slide_minutes";
async function loadSettings(userId: string) {
  const full = await db.from("user_settings")
    .select(`${SETTINGS_BASE}, pico_image_id, pico_image_at, pico_image_hold`)
    .eq("user_id", userId).maybeSingle();
  if (!full.error) return full;
  console.error("user_settings (Migration v4 fehlt?)", full.error.message);
  return await db.from("user_settings").select(SETTINGS_BASE).eq("user_id", userId).maybeSingle();
}

// ---------------------------------------------------------------- Wetter
function conditionText(code: number): string {
  if (code === 0) return "Sonnig";
  if (code === 1) return "Heiter";
  if (code === 2) return "Wolkig";
  if (code === 3) return "Bedeckt";
  if (code === 45 || code === 48) return "Nebel";
  if (code >= 51 && code <= 57) return "Nieselregen";
  if (code === 66 || code === 67) return "Eisregen";
  if (code >= 61 && code <= 65) return code === 65 ? "Starkregen" : "Regen";
  if (code >= 71 && code <= 77) return code === 75 ? "Starker Schnee" : "Schnee";
  if (code >= 80 && code <= 82) return "Schauer";
  if (code === 85 || code === 86) return "Schneeschauer";
  if (code >= 95) return "Gewitter";
  return "Bewoelkt";
}

function adviceText(max: number, precip: number, code: number): string {
  const rain = precip >= 50 || (code >= 51 && code <= 67) || (code >= 80 && code <= 82) || code >= 95;
  const snow = (code >= 71 && code <= 77) || code === 85 || code === 86;
  if (snow) return "Warm anziehen, es schneit";
  if (max <= 3) return rain ? "Dicke Jacke und Schirm" : "Muetze und dicke Jacke";
  if (max <= 12) return rain ? "Jacke und Schirm" : "Jacke mitnehmen";
  if (max <= 20) return rain ? "Leichte Jacke und Schirm" : "Pulli reicht";
  return rain ? "Leicht anziehen, Schirm mit" : "Leichte Kleidung";
}

type Settings = { timezone: string; latitude: number | null; longitude: number | null };

async function refreshWeather(userId: string, s: Settings, cached: Record<string, unknown> | null) {
  if (s.latitude == null || s.longitude == null) return cached;
  const age = cached ? Date.now() - new Date(String(cached.fetched_at)).getTime() : Infinity;
  const moved = cached && (cached.latitude !== s.latitude || cached.longitude !== s.longitude);
  if (age < WEATHER_MAX_AGE_MS && !moved) return cached;

  const url = new URL("https://api.open-meteo.com/v1/forecast");
  url.searchParams.set("latitude", String(s.latitude));
  url.searchParams.set("longitude", String(s.longitude));
  url.searchParams.set("current",
    "temperature_2m,apparent_temperature,relative_humidity_2m,weather_code,wind_speed_10m,is_day");
  url.searchParams.set("daily",
    "weather_code,temperature_2m_max,temperature_2m_min,precipitation_probability_max,sunrise,sunset");
  url.searchParams.set("timezone", s.timezone || "Europe/Berlin");
  url.searchParams.set("forecast_days", "7");

  try {
    const res = await fetch(url, { signal: AbortSignal.timeout(6000) });
    if (!res.ok) throw new Error(`Open-Meteo ${res.status}`);
    const w = await res.json();
    const c = w.current, d = w.daily;
    const code = Number(c.weather_code ?? 3);
    const max = Number(d.temperature_2m_max?.[0]);
    if (!Number.isFinite(Number(c.temperature_2m)) || !Number.isFinite(max)) throw new Error("Open-Meteo: Werte fehlen");
    const precip = Number(d.precipitation_probability_max?.[0] ?? 0);
    const row = {
      user_id: userId,
      fetched_at: new Date().toISOString(),
      latitude: s.latitude,
      longitude: s.longitude,
      current_temp_c: Number(c.temperature_2m),
      feels_c: Number(c.apparent_temperature),
      humidity_pct: Math.round(Number(c.relative_humidity_2m)),
      wind_kmh: Number(c.wind_speed_10m),
      weather_code: code,
      is_day: Number(c.is_day) === 1,
      today_max_c: max,
      today_min_c: Number(d.temperature_2m_min?.[0]),
      precip_pct: Math.round(precip),
      sunrise: String(d.sunrise?.[0] ?? "").slice(11, 16),
      sunset: String(d.sunset?.[0] ?? "").slice(11, 16),
      condition: conditionText(code),
      advice: adviceText(max, precip, code),
      forecast: (d.time ?? []).slice(0, 7).map((date: string, i: number) => ({
        date,
        min_c: Math.round(Number(d.temperature_2m_min[i])),
        max_c: Math.round(Number(d.temperature_2m_max[i])),
        code: Number(d.weather_code[i]),
        precip_pct: Math.round(Number(d.precipitation_probability_max?.[i] ?? 0)),
        condition: conditionText(Number(d.weather_code[i])),
      })),
    };
    const { error } = await db.from("weather_cache").upsert(row, { onConflict: "user_id" });
    if (error) console.error("weather_cache upsert", error.message);
    return row;
  } catch (err) {
    console.error("weather refresh failed", String(err));
    return cached; // alte Daten bleiben gültig, is_live wird false
  }
}

// ---------------------------------------------------------------- Wecker vom Gerät
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const CLOCK = /^([01]\d|2[0-3]):[0-5]\d$/;

type AlarmChange = {
  op?: string; id?: string; enabled?: boolean; once_date?: string | null;
  time?: string; days?: number; label?: string;
};

/** Übernimmt am Gerät geänderte Wecker. Ungültige Einträge werden übersprungen. */
async function applyAlarmChanges(userId: string, changes: AlarmChange[]) {
  for (const c of changes.slice(0, 24)) {
    try {
      const once = typeof c.once_date === "string" && DATE.test(c.once_date) ? c.once_date : null;
      if (c.op === "set" && UUID.test(c.id ?? "")) {
        const patch: Record<string, unknown> = { enabled: !!c.enabled };
        if (c.enabled && once) patch.once_date = once;
        // Ein Wecker ohne Wochentage und ohne Datum darf nicht aktiv sein (Constraint)
        const { error } = await db.from("alarm_options").update(patch).eq("id", c.id!).eq("user_id", userId);
        if (error) console.error("alarm set", error.message);
      } else if (c.op === "delete" && UUID.test(c.id ?? "")) {
        const { error } = await db.from("alarm_options").delete().eq("id", c.id!).eq("user_id", userId);
        if (error) console.error("alarm delete", error.message);
      } else if (c.op === "create" && CLOCK.test(c.time ?? "")) {
        const days = Number.isInteger(c.days) && c.days! > 0 && c.days! < 128 ? c.days! : 0;
        const { count } = await db.from("alarm_options").select("id", { count: "exact", head: true }).eq("user_id", userId);
        // Gleiche Uhrzeit schon vorhanden? Dann diesen Wecker aktivieren statt einen neuen anzulegen.
        const { data: same } = await db.from("alarm_options").select("id")
          .eq("user_id", userId).eq("time", c.time!).eq("days", days).limit(1).maybeSingle();
        if (same) {
          const { error } = await db.from("alarm_options")
            .update({ enabled: c.enabled !== false, ...(days ? {} : { once_date: once }) }).eq("id", same.id);
          if (error) console.error("alarm reuse", error.message);
        } else if ((count ?? 0) < 12) {
          const label = String(c.label ?? "").trim().slice(0, 24) || c.time!;
          const { error } = await db.from("alarm_options").insert({
            user_id: userId, time: c.time, label, days,
            once_date: days ? null : once,
            enabled: c.enabled !== false && (days > 0 || !!once),
            sort_order: 9990,
          });
          if (error) console.error("alarm create", error.message);
        }
      }
    } catch (err) {
      console.error("alarm change failed", String(err));
    }
  }
}

// ---------------------------------------------------------------- Handler
Deno.serve(async (req) => {
  if (req.method !== "GET" && req.method !== "POST") return json(405, { error: "method_not_allowed" });

  const deviceId = req.headers.get("x-device-id") ?? "";
  const auth = req.headers.get("authorization") ?? "";
  const token = auth.startsWith("Bearer ") ? auth.slice(7).trim() : "";
  if (!UUID.test(deviceId) || token.length < 24 || token.length > 128) {
    return json(401, { error: "unauthorized" });
  }

  const { data: device, error: devErr } = await db.from("devices")
    .select("id, user_id, token_hash, revoked_at").eq("id", deviceId).maybeSingle();
  if (devErr) return json(500, { error: "server_error" });
  const hash = await sha256Hex(token);
  if (!device || !timingSafeEqual(hash, device.token_hash)) return json(401, { error: "unauthorized" });
  if (device.revoked_at) return json(403, { error: "revoked" });
  const userId = device.user_id as string;

  const params = new URL(req.url).searchParams;

  // ---------- Einzelnes Bild für den Pico ----------
  const imageId = params.get("image");
  if (imageId !== null) {
    if (!UUID.test(imageId)) return json(400, { error: "invalid_image" });
    const { data: img } = await db.from("deck_images").select("id").eq("id", imageId).eq("user_id", userId).maybeSingle();
    if (!img) return json(404, { error: "not_found" });
    const { data: file, error } = await db.storage.from("deck-images").download(`${userId}/${imageId}.bin`);
    if (error || !file) return json(404, { error: "not_found" });
    const bytes = new Uint8Array(await file.arrayBuffer());
    if (bytes.length !== IMAGE_BYTES) return json(422, { error: "bad_image" });
    return new Response(bytes, {
      status: 200,
      headers: { "Content-Type": "application/octet-stream", "Content-Length": String(bytes.length), "Cache-Control": "no-store" },
    });
  }

  if (req.method === "POST") {
    let body: { alarm_changes?: unknown } = {};
    try { body = await req.json(); } catch { return json(400, { error: "invalid_json" }); }
    if (Array.isArray(body.alarm_changes)) await applyAlarmChanges(userId, body.alarm_changes as AlarmChange[]);
  }

  const maxEvents = Math.min(60, Math.max(1, Number(params.get("max_events")) || 16));
  const horizonDays = Math.min(31, Math.max(1, Number(params.get("days")) || 14));

  const msgFrom = new Date(Date.now() - 24 * 3600e3).toISOString();
  const msgTo = new Date(Date.now() + 48 * 3600e3).toISOString();
  const [settingsRes, alarmsRes, timersRes, weatherRes, messagesRes, imagesRes] = await Promise.all([
    loadSettings(userId),
    db.from("alarm_options").select('id, label, "time", enabled, days, once_date, sort_order')
      .eq("user_id", userId).order("time").order("created_at").limit(12),
    db.from("timer_presets").select("id, label, duration_seconds, enabled, ends_at, sort_order")
      .eq("user_id", userId).order("duration_seconds").order("created_at").limit(12),
    db.from("weather_cache").select("*").eq("user_id", userId).maybeSingle(),
    db.from("deck_messages").select("id, body, show_at").eq("user_id", userId)
      .gte("show_at", msgFrom).lte("show_at", msgTo).order("show_at", { ascending: false }).limit(6),
    db.from("deck_images").select("id").eq("user_id", userId).order("sort_order").order("created_at").limit(30),
  ]);
  // Fehlen die Pinnwand-Tabellen noch (Migration v3 nicht gelaufen), läuft der Rest normal weiter.
  if (messagesRes.error) console.error("deck_messages", messagesRes.error.message);
  if (imagesRes.error) console.error("deck_images", imagesRes.error.message);
  if (alarmsRes.error || timersRes.error) return json(500, { error: "server_error" });

  const settings: Settings = {
    timezone: settingsRes.data?.timezone || "Europe/Berlin",
    latitude: settingsRes.data?.latitude ?? null,
    longitude: settingsRes.data?.longitude ?? null,
  };
  const tz = settings.timezone;
  const now = new Date();
  const dayStart = localDayStart(now, tz);
  const horizon = new Date(dayStart.getTime() + horizonDays * 864e5);
  const todayStr = new Intl.DateTimeFormat("en-CA", { timeZone: tz }).format(now);

  // Termine: Einzeltermine im Fenster + wöchentliche Serien aufklappen
  const { data: rawEvents, error: evErr } = await db.from("calendar_events")
    .select("id, title, detail, starts_at, ends_at, repeat_weekly, repeat_until")
    .eq("user_id", userId)
    .lt("starts_at", horizon.toISOString())
    .or(`ends_at.gte.${dayStart.toISOString()},repeat_weekly.eq.true`)
    .order("starts_at").limit(500);
  if (evErr) return json(500, { error: "server_error" });

  type Out = { id: string; title: string; detail: string; starts_at: number; ends_at: number };
  const events: Out[] = [];
  for (const ev of rawEvents ?? []) {
    const start = new Date(ev.starts_at), end = new Date(ev.ends_at);
    const push = (s: Date, e: Date) => {
      if (e > dayStart && s < horizon) {
        events.push({ id: ev.id, title: ev.title, detail: ev.detail ?? "", starts_at: epoch(s), ends_at: epoch(e) });
      }
    };
    if (!ev.repeat_weekly) { push(start, end); continue; }
    const until = ev.repeat_until ? new Date(localDayStart(new Date(`${ev.repeat_until}T12:00:00Z`), tz).getTime() + 864e5) : null;
    const duration = end.getTime() - start.getTime();
    // erste Woche, die ins Fenster fallen kann
    let k = Math.max(0, Math.floor((dayStart.getTime() - end.getTime()) / (7 * 864e5)));
    for (let guard = 0; guard < 10; guard++, k++) {
      const s = addWeeksLocal(start, k, tz);
      if (s >= horizon || (until && s >= until)) break;
      push(s, new Date(s.getTime() + duration));
    }
  }
  events.sort((a, b) => a.starts_at - b.starts_at);

  const weather = await refreshWeather(userId, settings, weatherRes.data);
  let weatherOut: Record<string, unknown> | null = null;
  if (weather && weather.current_temp_c != null && weather.today_max_c != null) {
    const fetched = new Date(String(weather.fetched_at));
    weatherOut = {
      updated_at: fetched.toISOString(),
      is_live: Date.now() - fetched.getTime() < WEATHER_LIVE_MS,
      current_temp_c: Math.round(Number(weather.current_temp_c)),
      today_max_c: Math.round(Number(weather.today_max_c)),
      today_min_c: weather.today_min_c == null ? null : Math.round(Number(weather.today_min_c)),
      humidity_pct: Math.round(Number(weather.humidity_pct ?? 0)),
      feels_c: weather.feels_c == null ? null : Math.round(Number(weather.feels_c)),
      wind_kmh: weather.wind_kmh == null ? null : Math.round(Number(weather.wind_kmh)),
      precip_pct: weather.precip_pct ?? null,
      code: weather.weather_code ?? null,
      is_day: weather.is_day ?? true,
      sunrise: weather.sunrise ?? null,
      sunset: weather.sunset ?? null,
      condition: weather.condition ?? "",
      advice: weather.advice ?? "",
      forecast: Array.isArray(weather.forecast) ? weather.forecast.slice(0, 7) : [],
    };
  }

  // Letzten Kontakt merken (Fehler hier sind nicht kritisch)
  await db.from("devices").update({ last_seen_at: now.toISOString() }).eq("id", deviceId);

  return json(200, {
    schema_version: 1,
    generated_at: now.toISOString(),
    timezone: tz,
    today: todayStr,
    place: settingsRes.data?.place_name ?? "",
    events: events.slice(0, maxEvents),
    alarms: (alarmsRes.data ?? []).map((a) => ({
      id: a.id,
      label: a.label,
      time: a.time,
      enabled: a.enabled,
      days: a.days ?? 0,
      once_date: a.once_date ?? null,
    })),
    timer_presets: (timersRes.data ?? []).map((t) => {
      const ends = t.ends_at ? new Date(t.ends_at) : null;
      const running = ends && ends.getTime() > now.getTime() - 15 * 60 * 1000;
      return {
        id: t.id,
        label: t.label,
        duration_seconds: t.duration_seconds,
        enabled: t.enabled,
        ends_at: running ? epoch(ends!) : null,
      };
    }),
    weather: weatherOut,
    messages: (messagesRes.data ?? []).reverse().map((m) => ({
      id: m.id,
      body: String(m.body ?? "").slice(0, 160),
      show_at: epoch(new Date(m.show_at)),
    })),
    images: (imagesRes.data ?? []).map((i) => ({ id: i.id })),
    pico: {
      mode: settingsRes.data?.pico_mode === "slideshow" ? "slideshow" : "dashboard",
      slide_minutes: Math.min(1440, Math.max(10, Number(settingsRes.data?.slide_minutes) || 120)),
      // Auf der Website gewähltes Bild: ab image_at zeigen, danach weiter
      // wechseln (oder festhalten, wenn hold). Nur wenn es noch existiert.
      ...pickedImage(settingsRes.data as Record<string, unknown> | null, imagesRes.data ?? []),
    },
  });
});
