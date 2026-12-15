-- Hans Dampf, Variante A (Bauauftrag 15.12.2026, Owner „Freigegeben! Wir bauen jetzt!“).
-- Nur neue Tabellen, keine bestehenden Daten berührt.

-- Gesprächsverlauf aller Kanäle (Telegram, Dashboard-Feld, Prompt-Inbox). Append-only.
CREATE TABLE IF NOT EXISTS hd_gespraech (
  id          BIGSERIAL PRIMARY KEY,
  zeit        TIMESTAMPTZ NOT NULL DEFAULT now(),
  kanal       TEXT NOT NULL CHECK (kanal IN ('telegram', 'dashboard', 'inbox', 'cli', 'sonst')),
  sitzung     TEXT,
  rolle       TEXT NOT NULL CHECK (rolle IN ('owner', 'hans-dampf', 'cc', 'system')),
  text        TEXT NOT NULL,
  -- Herkunftsschlüssel gegen Doppelerfassung (z. B. runId:rolle oder Inbox-Dateiname)
  schluessel  TEXT UNIQUE
);
CREATE INDEX IF NOT EXISTS hd_gespraech_zeit ON hd_gespraech (zeit DESC);
CREATE INDEX IF NOT EXISTS hd_gespraech_text_trgm ON hd_gespraech USING gin (text gin_trgm_ops);

-- Entscheidungen und Merksätze: append-only. Eine Änderung ist eine neue Zeile mit „ersetzt“.
CREATE TABLE IF NOT EXISTS hd_entscheidungen (
  id          BIGSERIAL PRIMARY KEY,
  zeit        TIMESTAMPTZ NOT NULL DEFAULT now(),
  art         TEXT NOT NULL CHECK (art IN ('entscheidung', 'merken')),
  wortlaut    TEXT NOT NULL,
  thema       TEXT,
  quelle      TEXT NOT NULL,
  datum       DATE NOT NULL DEFAULT current_date,
  ersetzt     BIGINT REFERENCES hd_entscheidungen(id)
);
CREATE INDEX IF NOT EXISTS hd_entscheidungen_text_trgm ON hd_entscheidungen USING gin ((coalesce(thema, '') || ' ' || wortlaut) gin_trgm_ops);

-- Kosten je Modellaufruf, selbst gerechnet (OpenClaw 2026.9.1 meldet für Opus 5.5 0 $).
CREATE TABLE IF NOT EXISTS hd_kosten (
  id            BIGSERIAL PRIMARY KEY,
  zeit          TIMESTAMPTZ NOT NULL DEFAULT now(),
  run_id        TEXT,
  sitzung       TEXT,
  kanal         TEXT,
  modell        TEXT NOT NULL,
  abrechnung    TEXT NOT NULL CHECK (abrechnung IN ('api', 'abo')),
  eingabe       INTEGER NOT NULL DEFAULT 0,
  ausgabe       INTEGER NOT NULL DEFAULT 0,
  cache_lesen   INTEGER NOT NULL DEFAULT 0,
  cache_schreiben INTEGER NOT NULL DEFAULT 0,
  kosten_usd    NUMERIC(10, 5) NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS hd_kosten_zeit ON hd_kosten (zeit DESC);

-- Aufträge an cc aus Telegram: damit der Bericht in denselben Chat zurückgeht.
CREATE TABLE IF NOT EXISTS hd_cc_auftraege (
  nr          TEXT PRIMARY KEY,
  zeit        TIMESTAMPTZ NOT NULL DEFAULT now(),
  chat        TEXT NOT NULL,
  datei       TEXT NOT NULL,
  wortlaut    TEXT NOT NULL,
  report      TEXT,
  gemeldet_at TIMESTAMPTZ
);
