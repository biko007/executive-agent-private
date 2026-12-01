-- Modul snow (Global Snow Monitor), Version 1 — Owner-Auftrag 30.11.2026.
--
-- Eigene, logisch abgegrenzte Tabellen mit Präfix snow_. Nichts hier
-- verweist auf andere Module, kein anderes Modul liest hier außer über
-- die Exporte von src/modules/snow/index.ts.
--
-- Grundsätze:
--   * Prognosen werden NIE überschrieben: jede Zeile hängt an ihrem Lauf
--     (lauf_id) und trägt Erstellungszeitpunkt und Horizont. Nur so lässt
--     sich die Prognosegüte später gegen das Eingetretene prüfen.
--   * Beobachtungen (gemessen oder modelliert) gelten je Tag und Quelle;
--     eine spätere Korrektur derselben Quelle ersetzt den Tageswert.
--   * Fehlende Werte bleiben NULL — nie 0. Null heißt hier „nicht bekannt".
--   * Art der Zahl wird immer mitgeführt: gemessen | betreiber | modelliert
--     | prognose | abgeleitet.
--
-- Datenklassifizierung: öffentlich/intern (Wetter- und Schneedaten, keine
-- personenbezogenen Daten). Reine DDL, idempotent (Boot-Migration).

CREATE TABLE IF NOT EXISTS snow_gebiete (
  id              TEXT PRIMARY KEY,               -- sprechende Kennung, z. B. 'zermatt'
  name            TEXT NOT NULL,
  land            TEXT NOT NULL,                  -- ISO-3166-1 alpha-2
  region          TEXT NOT NULL CHECK (region IN ('europa','nordamerika','japan','international','suedhalbkugel')),
  kategorie       TEXT NOT NULL CHECK (kategorie IN ('kern','ergaenzend','hidden_gem')),
  lat             DOUBLE PRECISION NOT NULL,
  lon             DOUBLE PRECISION NOT NULL,
  hoehe_tal       INTEGER,
  hoehe_berg      INTEGER,
  -- Bezugshöhe aller Modellwerte (Tal + 70 % der Höhendifferenz)
  hoehe_bezug     INTEGER NOT NULL,
  stammdaten      JSONB NOT NULL,                 -- vollständiger Eintrag aus stammdaten.json
  -- automatisch ermittelte Zuordnungen (Messstation, Lawinenregion)
  zuordnung       JSONB NOT NULL DEFAULT '{}'::jsonb,
  zuordnung_at    TIMESTAMPTZ,
  aktiv           BOOLEAN NOT NULL DEFAULT TRUE,
  aktualisiert_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Ein Lauf = ein planmäßiger oder manueller Durchgang.
CREATE TABLE IF NOT EXISTS snow_laeufe (
  id            SERIAL PRIMARY KEY,
  art           TEXT NOT NULL,                    -- planlauf | erfassung | klima | briefing | test
  gestartet_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  beendet_at    TIMESTAMPTZ,
  status        TEXT NOT NULL DEFAULT 'laeuft' CHECK (status IN ('laeuft','ok','teilweise','fehler')),
  -- je Quelle: { ok, gebiete, fehler, letzter_erfolg }
  quellen       JSONB NOT NULL DEFAULT '{}'::jsonb,
  zusammenfassung TEXT
);
CREATE INDEX IF NOT EXISTS snow_laeufe_zeit_idx ON snow_laeufe (gestartet_at DESC);

-- Fehlerprotokoll der Datenerfassung (je Quelle und Gebiet).
CREATE TABLE IF NOT EXISTS snow_fehler (
  id        SERIAL PRIMARY KEY,
  lauf_id   INTEGER REFERENCES snow_laeufe(id),
  quelle    TEXT NOT NULL,
  gebiet    TEXT,
  meldung   TEXT NOT NULL,
  at        TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS snow_fehler_zeit_idx ON snow_fehler (at DESC);

-- Tageswerte je Gebiet und Quelle (gemessen oder modelliert, Vergangenheit).
CREATE TABLE IF NOT EXISTS snow_beobachtung (
  gebiet          TEXT NOT NULL REFERENCES snow_gebiete(id),
  datum           DATE NOT NULL,                  -- Ortsdatum des Gebiets
  quelle          TEXT NOT NULL,                  -- z. B. 'om:ecmwf_ifs025', 'slf:DAV2', 'snotel:766:UT:SNTL', 'jma:12345', 'era5'
  art             TEXT NOT NULL CHECK (art IN ('gemessen','betreiber','modelliert','abgeleitet')),
  hoehe_m         INTEGER,                        -- Höhe, auf die sich der Wert bezieht
  neuschnee_cm    NUMERIC(6,1),
  schneehoehe_cm  NUMERIC(6,1),
  temp_min        NUMERIC(5,1),
  temp_max        NUMERIC(5,1),
  abgerufen_at    TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (gebiet, datum, quelle)
);
CREATE INDEX IF NOT EXISTS snow_beob_datum_idx ON snow_beobachtung (datum DESC);

-- Prognosen: unveränderlich, je Lauf, Modell und Zieltag.
CREATE TABLE IF NOT EXISTS snow_prognose (
  lauf_id         INTEGER NOT NULL REFERENCES snow_laeufe(id),
  gebiet          TEXT NOT NULL REFERENCES snow_gebiete(id),
  modell          TEXT NOT NULL,                  -- ecmwf_ifs025 | gfs_seamless | icon_seamless
  erstellt_at     TIMESTAMPTZ NOT NULL,
  ziel_datum      DATE NOT NULL,                  -- Ortsdatum
  horizont_tage   SMALLINT NOT NULL,
  neuschnee_cm    NUMERIC(6,1),
  niederschlag_mm NUMERIC(6,1),
  temp_min        NUMERIC(5,1),
  temp_max        NUMERIC(5,1),
  boeen_max_kmh   NUMERIC(5,1),
  nullgrad_m      INTEGER,
  bewoelkung_tag  SMALLINT,                       -- mittlere Bewölkung 09–15 Uhr Ortszeit, %
  PRIMARY KEY (lauf_id, gebiet, modell, ziel_datum)
);
CREATE INDEX IF NOT EXISTS snow_prog_ziel_idx ON snow_prognose (gebiet, ziel_datum);

-- Lawinenwarnstufe je Gebiet und Tag (offizielle Dienste).
CREATE TABLE IF NOT EXISTS snow_lawine (
  gebiet        TEXT NOT NULL REFERENCES snow_gebiete(id),
  datum         DATE NOT NULL,
  quelle        TEXT NOT NULL,                    -- eaws | avalanche.org | avalanche.ca
  region        TEXT,
  stufe         SMALLINT CHECK (stufe BETWEEN 1 AND 5),
  abgerufen_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (gebiet, datum, quelle)
);

-- Klimatologie aus ERA5 (Open-Meteo-Archiv), je Gebiet einmal berechnet.
CREATE TABLE IF NOT EXISTS snow_klima (
  gebiet        TEXT PRIMARY KEY REFERENCES snow_gebiete(id),
  quelle        TEXT NOT NULL,
  jahre         TEXT NOT NULL,                    -- z. B. '2011/12–2025/26'
  daten         JSONB NOT NULL,                   -- Mittel je Saisontag, kumuliert, 7-Tage-Perzentile
  berechnet_at  TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Laufende Saison aus derselben Quelle wie die Klimatologie (vergleichbar).
CREATE TABLE IF NOT EXISTS snow_saison (
  gebiet        TEXT NOT NULL REFERENCES snow_gebiete(id),
  saison        TEXT NOT NULL,                    -- '2026/27'
  bis_datum     DATE NOT NULL,
  summe_cm      NUMERIC(7,1) NOT NULL,
  mittel_cm     NUMERIC(7,1),                     -- Klimamittel bis zum selben Saisontag
  abgerufen_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (gebiet, saison, bis_datum)
);

-- Bewertungen je Lauf und Gebiet — Historie bleibt erhalten.
CREATE TABLE IF NOT EXISTS snow_bewertung (
  lauf_id             INTEGER NOT NULL REFERENCES snow_laeufe(id),
  gebiet              TEXT NOT NULL REFERENCES snow_gebiete(id),
  berechnet_at        TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  ski_score           SMALLINT,
  piste_score         SMALLINT,
  tiefschnee_score    SMALLINT,
  travel_score        SMALLINT,
  anomalie_score      SMALLINT,
  datenqualitaet      SMALLINT,
  prognosesicherheit  SMALLINT,
  kennzahlen          JSONB NOT NULL,             -- alle Eingangswerte mit Art und Quelle
  begruendung         JSONB NOT NULL,             -- Teilpunkte, Deckel, Hinweise
  PRIMARY KEY (lauf_id, gebiet)
);
CREATE INDEX IF NOT EXISTS snow_bew_gebiet_idx ON snow_bewertung (gebiet, berechnet_at DESC);

-- ENSO-Status (NOAA CPC), je Abruftag.
CREATE TABLE IF NOT EXISTS snow_enso (
  datum         DATE PRIMARY KEY,
  status        TEXT,                             -- z. B. 'El Niño Advisory'
  oni_saison    TEXT,                             -- z. B. 'ASO 2026'
  oni_wert      NUMERIC(4,2),
  synopsis      TEXT,
  quelle        TEXT NOT NULL,
  abgerufen_at  TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Snow Briefings (regelmäßig und Test), vollständig für das Dashboard.
CREATE TABLE IF NOT EXISTS snow_briefings (
  id              SERIAL PRIMARY KEY,
  lauf_id         INTEGER REFERENCES snow_laeufe(id),
  art             TEXT NOT NULL CHECK (art IN ('regulaer','test')),
  erstellt_at     TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  inhalt          JSONB NOT NULL,                 -- strukturierter Bericht (Abschnitte A–G)
  telegram_text   TEXT,
  briefing_zeile  TEXT,                           -- Einschub für das Morgenbriefing
  zustellung      JSONB NOT NULL DEFAULT '{}'::jsonb,
  im_morgenbriefing_at TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS snow_briefings_zeit_idx ON snow_briefings (erstellt_at DESC);

-- Powder Alerts inkl. Dublettenschutz.
CREATE TABLE IF NOT EXISTS snow_alarme (
  id            SERIAL PRIMARY KEY,
  lauf_id       INTEGER REFERENCES snow_laeufe(id),
  gebiet        TEXT NOT NULL REFERENCES snow_gebiete(id),
  typ           TEXT NOT NULL CHECK (typ IN ('fruehwarnung','gelegenheit','bestaetigung','aenderung')),
  test          BOOLEAN NOT NULL DEFAULT FALSE,
  -- Wetterlage: Gebiet + Beginn des Schneefensters (ISO-Woche) — Dublettenschlüssel
  lage          TEXT NOT NULL,
  erstellt_at   TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  gesendet      BOOLEAN NOT NULL DEFAULT FALSE,
  unterdrueckt  TEXT,                             -- Grund, wenn nicht gesendet
  text          TEXT NOT NULL,
  kennzahlen    JSONB NOT NULL
);
CREATE INDEX IF NOT EXISTS snow_alarme_gebiet_idx ON snow_alarme (gebiet, erstellt_at DESC);
