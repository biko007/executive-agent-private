-- Modul sekretariat, Version 1 — Vorgangsakte in Postgres.
-- Owner-Entscheidung 03.12.2026 (Zielbild Sekretariat, Pilot im Dashboard).
--
-- Bis hierher lagen Vorgänge und Elemente in vorgaenge.json/elemente.json.
-- Ab dieser Version ist die Datenbank die Akte; die JSON-Dateien werden nach
-- jedem Schreiben als reines Lese-Abbild neu erzeugt (speicher.ts).
--
-- Grundsätze:
--   * Vorgang und Element werden als vollständiger Datensatz (daten jsonb)
--     gehalten — die TypeScript-Typen in lauf.ts bleiben maßgeblich. Die
--     Spalten daneben sind daraus abgeleitet und dienen Filter und Sortierung.
--   * Spalten `id` und `updated_at` tragen die Stand-Prüfung der vorhandenen
--     Freigabe-Middleware (approval.ts: entity_versions „tabelle:id").
--   * sek_ereignisse ist der Verlauf: Es wird nur angehängt. Ein Trigger
--     verbietet UPDATE und DELETE. Korrekturen sind neue Ereignisse.
--   * auftrag_nr ist eindeutig: Eine Freigabe kann höchstens einen Auftrag
--     erzeugen, auch bei Doppelklick oder Wiederholung.
--
-- Datenklassifizierung: intern/vertraulich (Mailbetreffs, Namen von
-- Geschäftspartnern). Reine DDL, idempotent (Boot-Migration).

CREATE TABLE IF NOT EXISTS sek_vorgaenge (
  id            TEXT PRIMARY KEY,                       -- Kennung v-xxxxxxxx
  kurz          TEXT,
  status        TEXT NOT NULL,                          -- offen | wartet | ruhend | pruefen | freigegeben | erledigt | abgelegt
  objekt        TEXT,
  mandant       TEXT,
  vorschlag     TEXT,
  frist         DATE,
  daten         JSONB NOT NULL,                         -- vollständiger Vorgang (lauf.ts: Vorgang)
  erstellt_at   TIMESTAMPTZ NOT NULL,
  updated_at    TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE UNIQUE INDEX IF NOT EXISTS sek_vorgaenge_kurz_idx ON sek_vorgaenge (kurz) WHERE kurz IS NOT NULL;
CREATE INDEX IF NOT EXISTS sek_vorgaenge_status_idx ON sek_vorgaenge (status, frist);

CREATE TABLE IF NOT EXISTS sek_elemente (
  id            TEXT PRIMARY KEY,                       -- Element-Kennung
  vorgang       TEXT,                                   -- kein Fremdschlüssel: Elemente entstehen vor dem Vorgang
  status        TEXT NOT NULL,
  datum         TEXT,
  daten         JSONB NOT NULL,                         -- vollständiges Element (lauf.ts: ElementStand)
  updated_at    TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS sek_elemente_vorgang_idx ON sek_elemente (vorgang);

-- Ein Schritt ist das, was als Nächstes zu tun ist und worüber entschieden wird.
CREATE TABLE IF NOT EXISTS sek_schritte (
  id            SERIAL PRIMARY KEY,
  vorgang       TEXT NOT NULL REFERENCES sek_vorgaenge(id),
  art           TEXT NOT NULL CHECK (art IN ('aufgabe','rueckfrage','freigabe','wiedervorlage')),
  inhalt        JSONB NOT NULL,                         -- was freigegeben wird: Schritttext, Absender, Gegenüber
  inhalt_hash   TEXT NOT NULL,
  status        TEXT NOT NULL DEFAULT 'offen'
                CHECK (status IN ('offen','freigegeben','abgelehnt','uebergeben','pruefen','erledigt','erloschen')),
  erstellt_at   TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at    TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS sek_schritte_vorgang_idx ON sek_schritte (vorgang, status);

CREATE TABLE IF NOT EXISTS sek_ereignisse (
  id            BIGSERIAL PRIMARY KEY,
  vorgang       TEXT NOT NULL REFERENCES sek_vorgaenge(id),
  schritt       INTEGER REFERENCES sek_schritte(id),
  art           TEXT NOT NULL CHECK (art IN ('kommentar','anweisung','entscheidung','freigabe','ablehnung',
                  'uebergabe','ergebnis','abschluss','besprochen','statuswechsel','wiedervorlage')),
  kanal         TEXT NOT NULL CHECK (kanal IN ('dashboard','telegram','gespraech','chat','agent','system')),
  akteur        TEXT NOT NULL,
  text          TEXT,
  daten         JSONB,
  auftrag_nr    TEXT,
  zeit          TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS sek_ereignisse_vorgang_idx ON sek_ereignisse (vorgang, zeit);
CREATE UNIQUE INDEX IF NOT EXISTS sek_ereignisse_auftrag_idx ON sek_ereignisse (auftrag_nr) WHERE auftrag_nr IS NOT NULL;

CREATE OR REPLACE FUNCTION sek_ereignisse_unveraenderlich() RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION 'sek_ereignisse ist nur anhängbar (% verboten)', TG_OP;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS sek_ereignisse_nur_anhaengen ON sek_ereignisse;
CREATE TRIGGER sek_ereignisse_nur_anhaengen
  BEFORE UPDATE OR DELETE ON sek_ereignisse
  FOR EACH ROW EXECUTE FUNCTION sek_ereignisse_unveraenderlich();
