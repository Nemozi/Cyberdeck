-- =====================================================================
--  PALA / Cyberdeck – Migration v3: Pinnwand (Nachrichten + Bilder)
--
--  Nachrichten: auf der Website schreiben, Zeitpunkt wählen. Ab dann
--    - Pico 4.2":  20 Min in der Ecke (oder bis eine neuere kommt)
--    - 1.54":      bis eine Taste gedrückt wird
--  Bilder: auf der Website hochladen. Der Browser rechnet sie schon in
--    400x300 Schwarzweiß um (gerastert, wie E-Ink es kann) und legt zwei
--    Dateien im privaten Storage-Bucket "deck-images" ab:
--      <user_id>/<bild_id>.png  Vorschau für die Website
--      <user_id>/<bild_id>.bin  15000 Bytes, 1 Bit pro Pixel, für den Pico
--    Der Pico zeigt sie als Diashow (Dauer pro Bild einstellbar).
--
--  Im Supabase Dashboard -> SQL Editor komplett ausführen. Wiederholbar.
-- =====================================================================

-- ---------------------------------------------------------------------
-- 1) Nachrichten
-- ---------------------------------------------------------------------
create table if not exists public.deck_messages (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null default auth.uid() references auth.users (id) on delete cascade,
  body text not null,
  show_at timestamptz not null default now(),
  created_at timestamptz not null default now()
);

alter table public.deck_messages drop constraint if exists deck_messages_body_check;
alter table public.deck_messages add constraint deck_messages_body_check
  check (char_length(btrim(body)) between 1 and 160);

create index if not exists deck_messages_user_show_idx
  on public.deck_messages (user_id, show_at desc);

-- ---------------------------------------------------------------------
-- 2) Bilder (die Dateien selbst liegen im Storage, siehe 4)
-- ---------------------------------------------------------------------
create table if not exists public.deck_images (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null default auth.uid() references auth.users (id) on delete cascade,
  title text not null default '',
  sort_order integer not null default 0,
  created_at timestamptz not null default now()
);

alter table public.deck_images drop constraint if exists deck_images_title_check;
alter table public.deck_images add constraint deck_images_title_check
  check (char_length(title) <= 48);

create index if not exists deck_images_user_idx
  on public.deck_images (user_id, sort_order, created_at);

-- Höchstens 30 Bilder pro Konto (der Pico speichert sie zwischen)
create or replace function public.deck_images_limit()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if (select count(*) from public.deck_images where user_id = new.user_id) >= 30 then
    raise exception 'Maximal 30 Bilder' using errcode = 'check_violation';
  end if;
  return new;
end $$;

drop trigger if exists deck_images_limit on public.deck_images;
create trigger deck_images_limit before insert on public.deck_images
  for each row execute function public.deck_images_limit();

-- ---------------------------------------------------------------------
-- 3) Einstellungen für den Pico
--    pico_mode     'dashboard' = Übersicht (Uhr, Termine, Wetter)
--                  'slideshow' = Bilder, Uhrzeit klein in der Ecke
--    slide_minutes so lange bleibt ein Bild stehen
-- ---------------------------------------------------------------------
alter table public.user_settings
  add column if not exists pico_mode text not null default 'dashboard',
  add column if not exists slide_minutes integer not null default 120;

alter table public.user_settings drop constraint if exists user_settings_pico_mode_check;
alter table public.user_settings add constraint user_settings_pico_mode_check
  check (pico_mode in ('dashboard', 'slideshow'));
alter table public.user_settings drop constraint if exists user_settings_slide_minutes_check;
alter table public.user_settings add constraint user_settings_slide_minutes_check
  check (slide_minutes between 10 and 1440);

-- ---------------------------------------------------------------------
-- 4) Storage-Bucket für die Bilddateien (privat, max. 1 MB pro Datei)
-- ---------------------------------------------------------------------
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('deck-images', 'deck-images', false, 1048576, array['image/png', 'application/octet-stream'])
on conflict (id) do update
  set public = false, file_size_limit = 1048576,
      allowed_mime_types = array['image/png', 'application/octet-stream'];

-- Jeder darf nur in seinem eigenen Ordner <user_id>/... lesen und schreiben.
drop policy if exists "deck images own read"   on storage.objects;
drop policy if exists "deck images own insert" on storage.objects;
drop policy if exists "deck images own update" on storage.objects;
drop policy if exists "deck images own delete" on storage.objects;

create policy "deck images own read" on storage.objects for select to authenticated
  using (bucket_id = 'deck-images' and (storage.foldername(name))[1] = (select auth.uid())::text);
create policy "deck images own insert" on storage.objects for insert to authenticated
  with check (bucket_id = 'deck-images' and (storage.foldername(name))[1] = (select auth.uid())::text);
create policy "deck images own update" on storage.objects for update to authenticated
  using (bucket_id = 'deck-images' and (storage.foldername(name))[1] = (select auth.uid())::text);
create policy "deck images own delete" on storage.objects for delete to authenticated
  using (bucket_id = 'deck-images' and (storage.foldername(name))[1] = (select auth.uid())::text);

-- ---------------------------------------------------------------------
-- 5) Row Level Security: jeder sieht nur seine eigenen Zeilen.
--    Die Edge Function device-sync nutzt den service_role-Key.
-- ---------------------------------------------------------------------
alter table public.deck_messages enable row level security;
alter table public.deck_images   enable row level security;

drop policy if exists messages_own on public.deck_messages;
create policy messages_own on public.deck_messages for all to authenticated
  using (user_id = (select auth.uid())) with check (user_id = (select auth.uid()));

drop policy if exists images_own on public.deck_images;
create policy images_own on public.deck_images for all to authenticated
  using (user_id = (select auth.uid())) with check (user_id = (select auth.uid()));

revoke all on public.deck_messages, public.deck_images from anon;
grant select, insert, update, delete on public.deck_messages, public.deck_images to authenticated;

-- ---------------------------------------------------------------------
-- 6) Kontrolle
-- ---------------------------------------------------------------------
select table_name, string_agg(column_name, ', ' order by ordinal_position) as columns
  from information_schema.columns
 where table_schema = 'public'
   and table_name in ('deck_messages', 'deck_images', 'user_settings')
 group by table_name
 order by table_name;
