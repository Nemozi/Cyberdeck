# PALA System v2: eine Website, zwei Cyberdecks

```
Website (GH Pages, Handy-App)  ──schreibt──▶  Supabase (Tabellen)
                                                   │
                         device-sync (Edge Function, Snapshot JSON)
                              ┌────────────────────┴───────────────────┐
                    1.54" Pala Note (Anhänger)              Pico 4.2" (neben dem Bett)
                    laute Weckmelodie, Tasten, Cache SD     Klingel-Animation, 1 Min
                    schaltet Wecker zurück (POST)
```

## Was wo eingestellt wird

| Website | 1.54" | Pico 4.2" |
| --- | --- | --- |
| Termine (auch wöchentlich) | Home + Tageskalender (16 Termine) | Agenda heute + nächste Tage (40 Termine) |
| Wecker **aktiv** (Wochentage oder einmal) | klingelt mit lauter Melodie (max. 10 Min) | Animation: schwingende Glocke, Lauflicht, hell/dunkel, 1 Min lang |
| Wecker **inaktiv** | steht im Weckermenü, OK schaltet ihn an | – |
| Timer **Start** | klingelt mit Ton | Countdown + blinkt |
| Standort | Wetter | Wetter, Wind, Regen, 3-Tage-Vorschau |

**Wecker haben nur einen Zustand, und der liegt in der Datenbank.** OK auf einem
Wecker am 1.54" schaltet ihn an oder aus; das Gerät sendet die Änderung kurz danach
an `device-sync` (POST). Dann klingelt er auch am Pico und die Website zeigt ihn als
aktiv. Ohne WLAN merkt sich das 1.54" die Änderung (`/assistant/pending.json`) und
sendet sie beim nächsten Sync. „+ Zeit wählen“ legt einen neuen Einmal-Wecker an
(oder schaltet einen mit derselben Uhrzeit an). Inaktive Wecker bleiben gespeichert;
löschen geht auf der Website.

Timer: Ein Timer am Gerät läuft nur dort; OK auf einem Website-Timer stoppt ihn nur
auf diesem Gerät.

## Einrichtung, Reihenfolge

Optional: `supabase/seed_stascha_stundenplan.sql` trägt Staschas Stundenplan als
wöchentliche Termine ein (E-Mail im Skript anpassen).


1. **SQL**: `supabase/migration_v2.sql` im Supabase SQL Editor ausführen.
   Achtung: Bestehende Wecker werden dabei auf *inaktiv* gesetzt (sie waren bisher
   nur Auswahl-Vorlagen); auf der Website wieder aktivieren.
2. **Edge Functions** (Supabase CLI, im Ordner `cyberdeck/`):
   ```sh
   supabase functions deploy device-sync --no-verify-jwt --project-ref xeiuctydfmhvapfyiikp
   supabase functions deploy register-device --project-ref xeiuctydfmhvapfyiikp
   ```
   `device-sync` prüft den Geräte-Token selbst (SHA-256 gegen `devices.token_hash`).
3. **Website**: Inhalt von `website/` nach GitHub Pages (ohne `_backup_v1/` und `*.bak`).
   In Supabase unter Authentication → URL Configuration die GH-Pages-Adresse als
   Site URL / Redirect URL eintragen.
4. **1.54"**: `pio run -e pala_note_classic -t upload` (Token/WLAN bleiben im NVS).
5. **Pico 4.2"**: Website → Decks → Gerät registrieren → ID + Token in
   `pico_deck/secrets.h` eintragen (Vorlage: `secrets.example.h`), in der Arduino IDE
   flashen: ESP32S3 Dev Module, Flash 16MB, PSRAM OPI, USB CDC On Boot Enabled,
   Partition Scheme „16M Flash (3MB APP/9.9MB FATFS)“.

## Sync-Abstände

- Pico: jede Minute (Dauerstrom). Neuer Timer erscheint also spätestens nach ~1 Min.
- 1.54": beim Aufwachen, alle 5 Min wenn wach, alle 5 Min im Schlummermodus (Akku unter 40 %: alle 30 Min, unter 15 %: keiner). Protokoll für Fehlersuche: /assistant/debug.log auf der SD-Karte, wird beim Start über USB ausgegeben
  (`DOZE_SYNC_INTERVAL_S` in `assistant.cpp`). Im Tiefschlaf
  (leerer Akku) nur beim Aufwachen. Wecker funktionieren auch offline.

## Pinnwand (Migration v3)

`supabase/migration_v3_pinnwand.sql` legt an: `deck_messages`, `deck_images`,
`user_settings.pico_mode` / `slide_minutes` und den privaten Storage-Bucket
`deck-images` (jeder nur im eigenen Ordner `<user_id>/`).

- **Nachrichten** (max. 160 Zeichen, Zeitpunkt wählbar): `device-sync` liefert
  die der letzten 24 h und nächsten 48 h als `messages`.
  - Pico: ab `show_at` 20 Min als Kasten oben rechts, oder bis eine neuere kommt.
  - 1.54": ersetzt den Home-Bildschirm mit kurzem Hinweiston (wenn Töne an),
    bis eine Taste gedrückt wird (`message_ack` in runtime.json).
- **Bilder**: Die Website rechnet sie im Browser auf 400×300 Schwarzweiß um
  (Atkinson-Rasterung) und speichert `<id>.png` (Vorschau) und `<id>.bin`
  (15000 Bytes, 1 Bit/Pixel, MSB links, 1 = schwarz). Der Pico holt die `.bin`
  über `device-sync?image=<id>` und speichert sie in LittleFS unter `/i/`.
  Welches Bild dran ist, ergibt sich aus der Uhrzeit:
  `(epoch / (slide_minutes*60)) % Anzahl` – Website und Pico rechnen gleich.
  In der Diashow bleiben Uhrzeit (unten rechts), nächster Wecker, Nachrichten
  und die Klingel-Animation. Max. 30 Bilder.
- Reihenfolge beim Einrichten: erst Migration v3, dann `device-sync` deployen.

## Bildauswahl und Kippschalter (Migration v4)

`supabase/migration_v4_bildauswahl.sql` ergänzt `user_settings` um
`pico_image_id` (gewähltes Bild, wird beim Löschen des Bildes `null`),
`pico_image_at` und `pico_image_hold`. `device-sync` liefert sie im `pico`-Block
als `image_id`, `image_at` (Epoch) und `hold`, aber nur, wenn das Bild noch
existiert. Fehlt Migration v4, läuft `device-sync` ohne diese Felder weiter.

- Website: Bild antippen →
  - **Jetzt anzeigen**: Das Bild ist sofort dran, danach wechselt die Diashow
    normal weiter.
  - **Festhalten**: Nur dieses Bild, bis man „Automatisch wechseln“ wählt.
- Welches Bild dran ist (Website und Pico rechnen gleich):
  - ohne Auswahl: `(epoch / slide_s) % n`
  - festgehalten: das gewählte Bild
  - sonst: `(gewählt + (epoch - image_at) / slide_s) % n`
- Der Pico holt den Snapshot jede Minute, die Auswahl erscheint also nach
  spätestens etwa einer Minute.
- **Kippschalter** am Pico (IO4 ↔ GND, `USE_MODE_SWITCH 1`): offen = Übersicht,
  geschlossen = Diashow. Er hat Vorrang vor „Übersicht | Diashow“ auf der
  Website. Verkabelung: `docs/verkabelung_pico.pdf`.
- Reihenfolge: erst Migration v4, dann `device-sync` deployen.

## Website als App (PWA)

- `website/manifest.json`: Name „Cyberdeck“, Vollbild (`standalone`), normale und
  „maskable“ Icons (Android schneidet sie rund/eckig zu), Shortcuts zu Kalender,
  Wecker und Pinnwand.
- `website/sw.js`: Service Worker. Speichert das App-Gerüst (HTML, JS, CSS,
  Schriften, Icons, Supabase-Bibliothek), damit die App installierbar ist und auch
  offline startet. Daten von Supabase werden nie zwischengespeichert. Die Seite
  selbst kommt immer zuerst aus dem Netz, Dateien mit `?v=` in genau dieser Version.
  Bei größeren Änderungen `VERSION` in `sw.js` hochzählen, dann wird der alte
  Speicher gelöscht.
- Installieren: Android/Chrome über den Knopf im Tab „Decks“ → „App“; iOS über
  Teilen → „Zum Home-Bildschirm“ (dort steht eine Anleitung).
- Der Pages-Workflow veröffentlicht `sw.js` mit (Liste in `.github/workflows/pages.yml`).
