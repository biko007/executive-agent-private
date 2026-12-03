-- Modul sekretariat, Version 2 — Bezüge: das Gedächtnis je Objekt, Fahrzeug, Vertrag …
-- Owner-Auftrag 03.12.2026 („Gedächtnis a–c bauen“): Aus den Vorgängen soll über
-- Jahre eine Geschichte je Fahrzeug, je Objekt usw. entstehen, abrufbar im Kontext.
--
-- Grundsätze:
--   * Ein Vorgang hat beliebig viele Bezüge (n:m), ein Bezug beliebig viele Vorgänge.
--   * Bezüge entstehen automatisch (bezug.ts): aus den Stammdaten (Objekte,
--     Einheiten, Fahrzeuge, Versicherungen), aus Erkennungsmerkmalen (Kennzeichen,
--     Vertrags-/Kundennummern, Mail-Domain der Gegenseite) und aus Vorschlägen der
--     KI im Stundenlauf. Der Owner kann umbenennen, zusammenführen, entfernen.
--   * Vom Owner entfernte Zuordnungen bleiben als Zeile (entfernt_at), damit die
--     Automatik sie nicht wieder anlegt.
--   * Zusammengeführte Bezüge bleiben als Zeile mit `ziel` (Verweis), damit alte
--     Kennungen weiter auflösbar sind.
--
-- Datenklassifizierung: intern/vertraulich. Reine DDL, idempotent (Boot-Migration).

CREATE TABLE IF NOT EXISTS sek_bezuege (
  id            TEXT PRIMARY KEY,                       -- art:schluessel, z. B. objekt:MG24, fahrzeug:11, vertrag:vodafone-402897201
  art           TEXT NOT NULL CHECK (art IN ('objekt','einheit','fahrzeug','vertrag','firma','person','thema')),
  titel         TEXT NOT NULL,
  merkmale      TEXT[] NOT NULL DEFAULT '{}',           -- Erkennungsmerkmale, klein geschrieben, ohne Leerzeichen
  quelle        TEXT NOT NULL CHECK (quelle IN ('stamm','auto','owner')),
  status        TEXT NOT NULL DEFAULT 'aktiv' CHECK (status IN ('aktiv','zusammengefuehrt')),
  ziel          TEXT REFERENCES sek_bezuege(id),        -- bei zusammengefuehrt: wohin
  oberbezug     TEXT REFERENCES sek_bezuege(id),        -- Einheit → Objekt, Versicherung → Fahrzeug
  daten         JSONB NOT NULL DEFAULT '{}'::jsonb,     -- Stammdaten-Verweis (tabelle, id) u. Ä.
  erstellt_at   TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at    TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS sek_bezuege_merkmale_idx ON sek_bezuege USING gin (merkmale);
CREATE INDEX IF NOT EXISTS sek_bezuege_ober_idx ON sek_bezuege (oberbezug);

CREATE TABLE IF NOT EXISTS sek_vorgang_bezuege (
  vorgang       TEXT NOT NULL REFERENCES sek_vorgaenge(id),
  bezug         TEXT NOT NULL REFERENCES sek_bezuege(id),
  quelle        TEXT NOT NULL CHECK (quelle IN ('regel','ki','owner','nachzug')),
  grund         TEXT,
  erstellt_at   TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  entfernt_at   TIMESTAMPTZ,                            -- vom Owner entfernt: bleibt, damit die Automatik nicht neu zuordnet
  PRIMARY KEY (vorgang, bezug)
);
CREATE INDEX IF NOT EXISTS sek_vorgang_bezuege_bezug_idx ON sek_vorgang_bezuege (bezug) WHERE entfernt_at IS NULL;

-- Verlauf: Bezugsänderungen sind eigene Ereignisse.
ALTER TABLE sek_ereignisse DROP CONSTRAINT IF EXISTS sek_ereignisse_art_check;
ALTER TABLE sek_ereignisse ADD CONSTRAINT sek_ereignisse_art_check CHECK (art IN ('kommentar','anweisung','entscheidung',
  'freigabe','ablehnung','uebergabe','ergebnis','abschluss','besprochen','statuswechsel','wiedervorlage','bezug','vermerk'));
