-- =====================================================================
--  PALA / Cyberdeck – Migration v4: Bild für die Diashow auswählen
--
--  Auf der Website kann man ein Bild antippen und
--    "Jetzt anzeigen"  -> der Pico zeigt dieses Bild, danach geht die
--                         Diashow von dort aus normal weiter
--    "Festhalten"      -> der Pico zeigt nur dieses Bild, bis man wieder
--                         "Automatisch wechseln" wählt
--
--  Gespeichert wird das in user_settings:
--    pico_image_id    gewähltes Bild (null = normal nach Uhrzeit wechseln)
--    pico_image_at    ab wann es angezeigt wird (Startpunkt der Diashow)
--    pico_image_hold  true = festhalten, nicht weiterwechseln
--
--  Voraussetzung: Migration v3 (Pinnwand). Im Supabase Dashboard ->
--  SQL Editor komplett ausführen. Wiederholbar.
-- =====================================================================

alter table public.user_settings
  add column if not exists pico_image_id uuid,
  add column if not exists pico_image_at timestamptz,
  add column if not exists pico_image_hold boolean not null default false;

-- Wird das gewählte Bild gelöscht, geht die Diashow automatisch normal weiter.
alter table public.user_settings drop constraint if exists user_settings_pico_image_fkey;
alter table public.user_settings add constraint user_settings_pico_image_fkey
  foreign key (pico_image_id) references public.deck_images (id) on delete set null;

-- Kontrolle
select column_name, data_type, column_default
  from information_schema.columns
 where table_schema = 'public' and table_name = 'user_settings'
   and column_name in ('pico_mode', 'slide_minutes', 'pico_image_id', 'pico_image_at', 'pico_image_hold')
 order by ordinal_position;
