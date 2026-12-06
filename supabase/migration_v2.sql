-- =====================================================================
--  PALA / Cyberdeck – Migration v2
--  Website = Zentrale, beide Decks (1.54" + Pico 4.2") lesen denselben
--  Snapshot über die Edge Function "device-sync".
--
--  Im Supabase Dashboard -> SQL Editor komplett ausführen.
--  Das Skript ist wiederholbar (if not exists / drop policy if exists).
-- =====================================================================

-- ---------------------------------------------------------------------
-- 1) Kalender: Farbe + wöchentliche Wiederholung (wie in der Uni-App)
-- ---------------------------------------------------------------------
create table if not exists public.calendar_events (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null default auth.uid() references auth.users (id) on delete cascade,
  title text not null,
  detail text not null default '',
  starts_at timestamptz not null,
  ends_at timestamptz not null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

alter table public.calendar_events
  add column if not exists color text not null default 'blue',
  add column if not exists repeat_weekly boolean not null default false,
  add column if not exists repeat_until date null;

alter table public.calendar_events drop constraint if exists calendar_events_color_check;
alter table public.calendar_events add constraint calendar_events_color_check
  check (color in ('blue', 'pink', 'green', 'orange', 'yellow'));

alter table public.calendar_events drop constraint if exists calendar_events_range_check;
-- "not valid": alte Zeilen werden nicht geprüft, nur neue/geänderte
alter table public.calendar_events add constraint calendar_events_range_check
  check (ends_at > starts_at and ends_at - starts_at <= interval '14 days') not valid;

create index if not exists calendar_events_user_start_idx
  on public.calendar_events (user_id, starts_at);

-- ---------------------------------------------------------------------
-- 2) Wecker: Wochentage + Einmal-Datum
--    days      Bitmaske Mo=1, Di=2, Mi=4, Do=8, Fr=16, Sa=32, So=64
--    once_date nur bei days = 0: klingelt einmal an diesem Tag
--    enabled   = AKTIV, klingelt auf allen Decks
--              (bisher hieß enabled "auf dem Gerät als Auswahl zeigen")
-- ---------------------------------------------------------------------
alter table public.alarm_options
  add column if not exists days smallint not null default 0,
  add column if not exists once_date date null;

alter table public.alarm_options drop constraint if exists alarm_options_days_check;
alter table public.alarm_options add constraint alarm_options_days_check
  check (days between 0 and 127);

-- Bestehende Einträge waren nur Auswahl-Vorlagen. Damit nach der Migration
-- nicht alle gleichzeitig klingeln, werden sie deaktiviert. Sie bleiben als
-- Vorlagen erhalten und erscheinen weiter in der Weckerliste des 1.54".
update public.alarm_options
   set enabled = false
 where days = 0 and once_date is null and enabled = true;

-- Aktiv heißt ab jetzt: Wochentage ODER ein Datum ist gesetzt.
alter table public.alarm_options drop constraint if exists alarm_options_active_check;
alter table public.alarm_options add constraint alarm_options_active_check
  check (not enabled or days > 0 or once_date is not null);

-- ---------------------------------------------------------------------
-- 3) Timer: auf der Website starten -> läuft auf beiden Decks
--    ends_at = null  -> Timer steht
--    ends_at = Zeit  -> Timer läuft bis dahin
-- ---------------------------------------------------------------------
create table if not exists public.timer_presets (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null default auth.uid() references auth.users (id) on delete cascade,
  label text not null,
  duration_seconds integer not null,
  enabled boolean not null default true,
  sort_order integer not null default 0,
  created_at timestamptz not null default now()
);

alter table public.timer_presets
  add column if not exists ends_at timestamptz null;

create index if not exists timer_presets_user_idx
  on public.timer_presets (user_id, sort_order);

-- ---------------------------------------------------------------------
-- 4) Wetter-Cache: zusätzliche Felder für das große Display
-- ---------------------------------------------------------------------
create table if not exists public.weather_cache (
  user_id uuid primary key references auth.users (id) on delete cascade,
  fetched_at timestamptz not null default now(),
  current_temp_c double precision,
  today_max_c double precision,
  humidity_pct double precision,
  condition text,
  advice text,
  forecast jsonb not null default '[]'::jsonb
);

alter table public.weather_cache
  add column if not exists today_min_c double precision,
  add column if not exists feels_c double precision,
  add column if not exists wind_kmh double precision,
  add column if not exists precip_pct integer,
  add column if not exists weather_code integer,
  add column if not exists is_day boolean,
  add column if not exists sunrise text,
  add column if not exists sunset text,
  add column if not exists latitude double precision,
  add column if not exists longitude double precision;

-- Ortsname für die Anzeige auf dem großen Display ("Berlin, KW 49")
alter table public.user_settings
  add column if not exists place_name text null;
alter table public.user_settings drop constraint if exists user_settings_place_check;
alter table public.user_settings add constraint user_settings_place_check
  check (place_name is null or char_length(place_name) <= 32);

-- ---------------------------------------------------------------------
-- 5) Row Level Security: jeder sieht nur seine eigenen Zeilen.
--    Die Edge Functions nutzen den service_role-Key und umgehen RLS.
-- ---------------------------------------------------------------------
alter table public.calendar_events enable row level security;
alter table public.alarm_options   enable row level security;
alter table public.timer_presets   enable row level security;
alter table public.user_settings   enable row level security;
alter table public.weather_cache   enable row level security;
alter table public.devices         enable row level security;

-- Eigene Policies (events_own, alarms_own, timers_own, settings_own,
-- devices_read_own, weather_read_own) existieren bereits. Frühere Doppel
-- dieser Migration werden entfernt; neu ist nur das Widerrufen von Geräten.
drop policy if exists "pala own calendar_events" on public.calendar_events;
drop policy if exists "pala own alarm_options"   on public.alarm_options;
drop policy if exists "pala own timer_presets"   on public.timer_presets;
drop policy if exists "pala own user_settings"   on public.user_settings;
drop policy if exists "pala read devices"        on public.devices;
drop policy if exists "pala read weather_cache"  on public.weather_cache;

drop policy if exists "pala revoke devices" on public.devices;
create policy "pala revoke devices" on public.devices
  for update to authenticated
  using (user_id = (select auth.uid())) with check (user_id = (select auth.uid()));

-- Der Token-Hash darf vom Browser nie gelesen werden, und die Website darf
-- an einem Gerät nur revoked_at ändern:
revoke select, insert, update, delete on public.devices from anon, authenticated;
grant select (id, user_id, name, revoked_at, created_at, last_seen_at)
  on public.devices to authenticated;
grant update (revoked_at) on public.devices to authenticated;
revoke insert, update, delete on public.weather_cache from anon, authenticated;

-- ---------------------------------------------------------------------
-- 6) Kontrolle: alle Tabellen + Spalten auflisten
-- ---------------------------------------------------------------------
select table_name, string_agg(column_name, ', ' order by ordinal_position) as columns
  from information_schema.columns
 where table_schema = 'public'
   and table_name in ('calendar_events','alarm_options','timer_presets',
                      'user_settings','weather_cache','devices')
 group by table_name
 order by table_name;
