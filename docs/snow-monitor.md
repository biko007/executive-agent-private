# Global Snow Monitor – Architektur, Datenquellen, Bewertung, Betrieb

Stand: 01.12.2026 · Owner-Auftrag „Global Snow Monitor – Wintersaison 2026/27" (Version 1.0, 30.11.2026)
Modul: `src/modules/snow` (Agent-Repo) · Reiter „Snow Monitor" im Dashboard · Timer `snow-lauf`

## 1. Architekturentscheidung

**Gewählt: integriertes Modul in Hans Dampf (modularer Monolith), kein eigenständiger Dienst.**

| Kriterium | Begründung |
|---|---|
| Geringe Komplexität | kein neuer Dienst, kein neuer Port, keine neue Datenbank; ein Timer, eigene Tabellen `snow_*` in `openclaw_core` |
| Zuverlässigkeit | Erfassung läuft als eigenständiger Timer-Prozess (`bun scripts/snow-lauf.ts`), unabhängig vom Gateway; der Gateway liest nur (Dashboard-Routen, Briefingzeile) |
| Abgrenzung | eigene Tabellen, eigene Datei `einstellungen.json`, Zugriff von außen nur über `src/modules/snow/index.ts` (ESLint `no-deep-module-import`) |
| Wiederverwendung | Postgres, Boot-Migration (`runMigrations`), Telegram über `/api/internal/notify` (Rolle `operativ`), Dashboard über `proxyToCore`, Audit-Log, Lebenszeichen-Überwachung, Advisory-Lock-Muster |
| KI-Unabhängigkeit | Erfassung, Prüfung, Bewertung, Alarme und Briefing sind deterministisch. KI nur als optionale „Einordnung" im Briefing (Anthropic, wie Sekretariat), **Vorgabe aus**: im Test am 01.12.2026 nannte sie modellierte Schneehöhen „gemessen" und deutete den Anomalie-Score falsch. Einschaltbar unter Einstellungen; Ausgabe wird auf 600 Zeichen ohne Markdown begrenzt |
| Anbieter-Unabhängigkeit | drei Modellzentren (ECMWF, NOAA, DWD) und drei Messnetze; Ausfall einer Quelle senkt nur die Datenqualität der betroffenen Gebiete |

**Laufende Kosten:** keine. Alle Quellen sind frei und ohne Schlüssel. KI-Einordnung ≈ 2 Aufrufe/Woche à ~1.500 Token (Cent-Bereich, bestehender Anthropic-Zugang). Speicher: ~1 Mio. Prognosezeilen je Saison (≈ 150 MB), unkritisch.

```mermaid
flowchart LR
  T[Timer snow-lauf 05:15/17:15] --> L[scripts/snow-lauf.ts]
  L --> Q1[Open-Meteo: ECMWF, GFS, ICON]
  L --> Q2[SNOTEL · SLF IMIS · JMA AMeDAS]
  L --> Q3[EAWS · avalanche.org · Avalanche Canada]
  L --> Q4[NOAA CPC ENSO · ERA5-Archiv]
  L --> DB[(Postgres snow_*)]
  L --> B[Bewertung deterministisch]
  B --> A[Powder Alerts → /api/internal/notify]
  B --> S[Snow Briefing Mo/Do]
  S --> M[Zeile im Morgenbriefing]
  DB --> G[Gateway /api/snow/*] --> D[Dashboard-Reiter Snow Monitor]
```

## 2. Datenquellen (praktisch geprüft 30.11./01.12.2026)

| Quelle | Inhalt | Art | Zugriff | Aktualität | Historie | Bedingungen | Einsatz |
|---|---|---|---|---|---|---|---|
| **Open-Meteo Forecast** (ECMWF IFS 0,25°, NOAA GFS, DWD ICON) | Schneefall, Niederschlag, Temperatur, Nullgradgrenze, Böen, Bewölkung, Schneehöhe (Gitter) stündlich, 7 Tage zurück, 14 Tage voraus, Höhe einstellbar | modelliert / Prognose | JSON-API, viele Orte je Abruf | stündlich, Modellläufe 00/06/12/18 UTC | 7 Tage zurück je Abruf; ab jetzt in `snow_prognose`/`snow_beobachtung` | frei für nicht-kommerzielle Nutzung, < 10.000 Abrufe/Tag, CC BY 4.0 | Kern aller Bewertungen |
| **Open-Meteo Archiv (ERA5)** | Tagesschneefall 2011–2026 | Reanalyse | JSON-API | ~5–6 Tage Verzug | ab 1940 | wie oben; lange Zeiträume zählen als viele Abrufe | Klimatologie, Saison-Anomalie |
| **NRCS SNOTEL** (USA) | Schneehöhe täglich | **gemessen** | AWDB REST API | täglich | Jahrzehnte | US-Behörde, frei | Messung, Bestätigung |
| **SLF IMIS** (Schweiz) | Schneehöhe 30-min | **gemessen** | measurement-api.slf.ch | 30 min, letzter Tag | ab Start im Modul | öffentlich, frei | Messung, Bestätigung |
| **JMA AMeDAS** (Japan) | Schneehöhe, Neuschnee 24 h | **gemessen** | JSON (Stundendateien hh:00!) | stündlich | ab Start im Modul | öffentlich, ohne Schlüssel | Messung, Bestätigung (Stationen meist im Tal) |
| **EAWS** (Europa) | Lawinenstufe je Mikroregion | offiziell | ratings.json + Regions-GeoJSON | täglich | – | öffentlich | Tiefschnee-Deckel |
| **avalanche.org** (USA) | Gefahrenstufe je Warndienst | offiziell | Kartenebene GeoJSON | täglich | – | öffentlich | Tiefschnee-Deckel |
| **Avalanche Canada** | Gefahrenstufe je Punkt | offiziell | Punkt-API | täglich | – | öffentlich | Tiefschnee-Deckel |
| **NOAA CPC** | ENSO-Status, ONI | offiziell | Textdatei + HTML | monatlich | ab 1950 | US-Behörde, frei | Hintergrund |

**Geprüft und nicht verwendet:**

| Quelle | Grund |
|---|---|
| OpenSnow, Snow-Forecast, OnTheSnow, skiresort.de, Bergfex, SnowJapan | keine offene API; Nutzungsbedingungen verbieten automatisches Auslesen bzw. Seiten sperren Abrufe (skiresort.de: HTTP 403). Fragiles Auslesen von Webseiten wurde bewusst vermieden. Als Links nutzbar. |
| Pistenplan (Owner 02.12.2026) | Die bemalten Panorama-Pläne sind urheberrechtlich geschützte Werke der Betreiber und werden **nur verlinkt**, nie eingebettet oder kopiert. Feld `pistenplan` in `stammdaten.json` = direkter, geprüfter Link auf die Pistenplan-Seite des Betreibers (Chip „Pistenplan“, Fuß der Karte „Offizieller Pistenplan ↗ (© Betreiber)“); fehlt er, verlinkt die Karte die Betreiber-Website, keine Websuche. Die eingebettete Karte ist OpenTopoMap (Relief, Höhenlinien; CC BY-SA) mit Pisten-Overlay OpenSnowMap (CC BY-SA), über den Kachel-Proxy des Dashboards. |
| Betreiberangaben (Schneebericht, Lift-/Pistenstatus) | kein einheitliches maschinenlesbares Format; **Öffnungsgrad fehlt deshalb** und ist im Score als Saison-Schätzung ersetzt (ausgewiesen). Links in der Detailansicht. |
| GeoSphere Austria, MeteoSchweiz, Météo-France, DWD, ECCC | Primärquellen der Modelle bzw. Stationsdaten mit eigenem Format je Land; Mehrwert gegenüber Open-Meteo + SLF/SNOTEL/JMA im ersten Ausbau zu gering. Erweiterung: neues Messnetz in `quellen/messnetz.ts`. |
| Japan, Zentralasien, Kaukasus: Lawinenstufe | keine maschinenlesbare offizielle Warnstufe gefunden → „nicht verfügbar", Hinweis in Bewertung |

**Unabhängigkeit:** ECMWF, GFS und ICON sind unabhängige Modelle verschiedener Zentren, werden aber über einen Vermittler (Open-Meteo) bezogen. Messnetze sind von den Modellen unabhängig. Eine außergewöhnliche Meldung gilt erst mit zweiter Quelle als bestätigt (Messstation oder ≥ 2 Modelle, `alarm.ts`).

**Zahlenarten** (überall mitgeführt): `gemessen` (Station), `modelliert` (Modellanalyse vergangener Tage), `prognose`, `abgeleitet`. Betreiberangaben: derzeit keine.

## 3. Datenmodell (`migrations/001_snow.sql`)

| Tabelle | Inhalt | Regel |
|---|---|---|
| `snow_gebiete` | Stammdaten (aus `stammdaten.json`), Bezugshöhe, automatische Zuordnung (Station, Lawinenregion) | Sync bei jedem Lauf; entfernte Gebiete → `aktiv = false`, Historie bleibt |
| `snow_laeufe`, `snow_fehler` | jeder Lauf mit Status je Quelle; Fehlerprotokoll je Quelle/Gebiet | – |
| `snow_beobachtung` | Tageswerte je Gebiet, Tag, Quelle (gemessen/modelliert) | Upsert je Quelle; NULL bleibt NULL |
| `snow_prognose` | je Lauf, Modell, Zieltag: Neuschnee, Niederschlag, Temperatur, Böen, Nullgrad, Bewölkung; Erstellzeit und Horizont | **nie überschrieben** (`ON CONFLICT DO NOTHING`) → Prognosegüte prüfbar |
| `snow_lawine` | Stufe je Gebiet, Tag, Dienst | – |
| `snow_klima` | ERA5-Klimatologie je Gebiet (Mittel, kumuliert, 7-Tage-Perzentile) | einmalig, `--klima --neu` rechnet neu |
| `snow_saison` | Saisonsumme ERA5 vs. Mittel bis zum selben Tag | täglich |
| `snow_bewertung` | alle Scores je Lauf mit Kennzahlen (Eingangswerte) und Begründung (Teile, Deckel, Hinweise, Skifenster) | Historie bleibt |
| `snow_enso` | ENSO-Status je Abruftag | – |
| `snow_briefings` | vollständiger Bericht (A–G) als JSON, Telegram-Text, Briefingzeile, Zustellung | Historie im Dashboard |
| `snow_alarme` | jeder geprüfte Alarm mit Typ, Lage, gesendet/unterdrückt (Grund), Test-Kennzeichen | Dublettenschutz |

Rohantworten werden nicht gespeichert (nur aggregierte Tageswerte).

## 4. Bewertung (`bewertung.ts`, Tests `__tests__/bewertung.test.ts`)

Alle Werte an der **Bezugshöhe** = Tal + 70 % der Höhendifferenz. Neuschnee = Median der Modelle.

**Fehlende Daten:** Ein fehlender Teil fällt aus der Gewichtung; die übrigen werden neu normiert. Ergebnis = Rohwert × (0,6 + 0,4 × Abdeckung). Fehlend ist nie 0, und Lücken können den Score nicht erhöhen.

### 4.1 Snow & Ski Score (0–100) = (1 − a) × Piste + a × Tiefschnee, a = 0,5 (einstellbar)

| Piste | Gewicht | Wert 0…1 |
|---|---|---|
| Schneehöhe | 35 | 20 cm → 0, 150 cm → 1 (Messung vor Modell; Talstation > 400 m tiefer nur Untergrenze) |
| Schneequalität | 20 | Tmax Ø 3 Tage: +4 °C → 0, −3 °C → 1; Regenrisiko × 0,4 |
| Wind | 15 | Böen 3 Tage: 100 km/h → 0, 40 km/h → 1 |
| Betrieb | 15 | in typischer Saison 1, Schneehöhe < 30 cm 0,3, außerhalb 0 (Öffnungsgrad nicht verfügbar) |
| Neuschnee 7 T | 15 | 40 cm → 1 |

| Tiefschnee | Gewicht | Wert |
|---|---|---|
| Neuschnee | 45 | 0,6 × N72/50 + 0,4 × N7/100, × Freeride-Faktor (0,7…1,1 aus Geländeeignung 1–5) |
| Schneequalität | 20 | wie oben |
| Prognose 7 T | 15 | 80 cm → 1 |
| Schneehöhe | 10 | wie oben |
| Wind | 10 | wie oben |

**Lawinendeckel (nur Tiefschnee):** Stufe 3 → max. 75, Stufe 4 → max. 45, Stufe 5 → max. 25. Außerhalb der Saison Piste und Tiefschnee max. 30.

### 4.2 Travel Opportunity Score (0–100)

Gewichte (einstellbar): Ski 0,40 · Skifenster 0,15 · Größe/Infrastruktur 0,12 · Erreichbarkeit 0,10 · Sicherheit (Prognosesicherheit × 0,6 + Datenqualität × 0,4) 0,10 · Besonderheit (Anomalie) 0,13.
Skifenster: gute Tage in 7 (Tmax ≤ 3 °C, Böen ≤ 70, kein Regen, Basis) und Powdertage (≥ 15 cm in 48 h, Bewölkung ≤ 50 %). Erreichbarkeit: ≤ 3 h → 1, 8 h → 0,6, 16 h → 0,35, ≥ 24 h → 0,2.
**Deckel:** Travel ≤ Ski + 15 · außerhalb Saison ≤ 20 · **Fernreise (> 8 h)** ≤ 60, wenn keine Woche mit tragfähiger Basis (≥ 80 cm oder Saison ≥ Mittel) und ≥ 4 guten Tagen absehbar ist.
Anreise: bester Tag − 1 (Europa) bzw. − 2 (Fernreise); Aufenthalt Europa 2–5 Tage, Fernreise ≥ 7.

### 4.3 Snow Anomaly Score (0–100)

0,6 × Perzentil des 7-Tage-Neuschnees in der ERA5-Verteilung (±15 Tage um den Saisontag, 15 Winter) + 0,4 × w × Saisonanteil (100 % → 50, 200 % → 100), w = min(1, Mittel bisher / 50 cm). Unter 15 cm Neuschnee in 7 Tagen höchstens 60. Ohne Klimatologie: kein Wert (nicht 0). So wird eine außergewöhnliche Lage in Georgien oder Tschechien erkennbar, auch wenn Hokkaido absolut mehr Schnee hat.

### 4.4 Datenqualität und Prognosesicherheit

Datenqualität (0–100): ≥ 2 Modelle 30 · Messung ≤ 3 Tage alt 25 · Lawinenstufe (oder kein Dienst vorhanden) 15 · Klimatologie 15 · Daten ≤ 18 h 15.
Prognosesicherheit: 3 Modelle 85, 2 → 70, 1 → 45, minus Spannweite der 72-h-Prognose relativ zur Menge (max. 40), minus 20 bei > 18 h alten Daten.

## 5. Powder Alerts (`alarm.ts`)

Voraussetzung: in Saison, Daten ≤ 18 h, Datenqualität ≥ 45. Schwellen (einstellbar): 50 cm/72 h, 100 cm/7 T, Travel ≥ 72 (Europa) bzw. ≥ 78 (Fernreise), Anomalie ≥ 85.

| Typ | Bedingung |
|---|---|
| Frühwarnung | Prognose über Schwelle, aber Modelle uneinig (< 2 einig oder Sicherheit < 60); nur größere Gebiete oder Hidden Gems |
| Reisegelegenheit | Travel ≥ Schwelle und (≥ 2 Modelle einig, Sicherheit ≥ 60, genug gute Tage) oder (gefallen + zweite Quelle + gute Tage folgen) oder Travel-Sprung ≥ 20; außerdem Anomalie ≥ Schwelle in Nicht-Kerngebiet |
| Bestätigung | nach gemeldeter Frühwarnung/Gelegenheit (10 Tage): gefallen über Schwelle und belegt (Station oder ≥ 2 Modellanalysen) |
| Änderung | gemeldete Gelegenheit: Travel < Schwelle − 15 oder Prognose < 50 % der gemeldeten Menge |

Dublettenschutz: je Gebiet und Typ eine Meldung in `sperrTage` (5), außer die Menge ändert sich um ≥ 50 %. Je Lauf **eine** Nachricht (max. 3 Gebiete), je Tag max. 2 Nachrichten (Telegram-Diät). **Seit 22.12.2026 (Owner): Telegram nur bei außergewöhnlicher Anomalie** (`alarm.ts` `aussergewoehnlich`: Reisegelegenheit/Bestätigt, Anomalie ≥ 95, Schnee gefallen und zweifach belegt, ≥ 1,5 × Alarmschwelle, Datenqualität ≥ 60) und höchstens 1 Nachricht je Tag; alle anderen Kandidaten stehen ungesendet mit Grund „nur Dashboard“ im Reiter. Testalarme (`--test-alarm`) sind als TEST markiert und zählen nicht für den Dublettenschutz. Alle geprüften Alarme stehen mit Grund im Dashboard.

## 6. Snow Briefing

Montag und Donnerstag (einstellbar) im Morgenlauf 05:15. Inhalt A–G laut Auftrag (`briefing.ts`). Reiseoptionen nur ab Travel ≥ Schwelle − 5 und mit frischen Daten; sonst ausdrücklich „keine besonders attraktive Gelegenheit". Zustellung (Einstellung `zustellung`):

| Wert | Wirkung |
|---|---|
| `briefing` (Vorgabe) | seit 22.12.2026 nur noch im Dashboard (Owner: „Ich wollte nur eine Schnee-Seite“); bis dahin eine Zeile „❄️ Snow: …" im nächsten Morgenbriefing von Hans Dampf (innerhalb 24 h, genau einmal, Vermerk erst nach Zustellung), voller Bericht im Dashboard. Begründung: Projektregel 15.11.2026 und Telegram-Diät – Übersichten ins Dashboard |
| `telegram` | eigene Telegram-Nachricht (≤ 3.600 Zeichen) |
| `beide` / `aus` | beides / nur Dashboard |

## 7. Konfiguration

`artifacts/personal/snow/einstellungen.json` – im Dashboard unter „Einstellungen" änderbar (CSRF, Audit `snow/einstellungen.aendern`). Ungültige Werte fallen auf die Vorgaben zurück. Gebiete: `src/modules/snow/stammdaten.json` – **ein Eintrag genügt**; Station und Lawinenregion werden automatisch zugeordnet, die Klimatologie beim nächsten `--klima`. Südhalbkugel: Region `suedhalbkugel` ist im Schema vorgesehen; Saisonlogik (Saisonbeginn 1. Juli) und Klimatologie müssten dafür je Halbkugel erweitert werden.

## 8. Betrieb

| Aufgabe | Befehl |
|---|---|
| Status | Dashboard → Snow Monitor → Datenstatus; `journalctl --user -u snow-lauf -n 50`; Statusseite „Snow Monitor" (Lebenszeichen, Grenze 1 Tag, Störung → dev) |
| Lauf von Hand | `bun scripts/snow-lauf.ts` (mit `set -a; . ~/.config/openclaw/env; set +a`) |
| Probe ohne Versand | `bun scripts/snow-lauf.ts --probe --ohne-versand [--nur zermatt,niseko] [--ausfall slf,eaws]` |
| Briefing jetzt | `bun scripts/snow-lauf.ts --briefing [--test]` |
| Testalarm | `bun scripts/snow-lauf.ts --test-alarm [gebiet]` |
| Klimatologie | `bun scripts/snow-lauf.ts --klima [--max 25] [--neu] [--nur id]` |
| Neuzuordnung | `bun scripts/snow-lauf.ts --probe --zuordnung-neu --ohne-versand` |
| Timer | `systemctl --user list-timers snow-lauf.timer` |

Sperre: Advisory Lock 49 (kein Doppellauf). Fehler einer Quelle stoppen den Lauf nicht; sie stehen in `snow_fehler`, im Lauf und im Dashboard. Ohne Modelldaten bleibt die alte Bewertung stehen und wird nach 18 h als „veraltet" markiert; Alarme entfallen dann.

**Rückweg:** Timer stoppen `systemctl --user disable --now snow-lauf.timer`; Code per `git revert`; Tabellen bleiben (nur DDL, keine fremden Daten berührt).

## 9. Einschränkungen (bekannt)

- Öffnungsgrad, Lift- und Pistenstatus: keine maschinenlesbare Quelle → nicht im Score, Link zum Betreiber.
- Schneehöhe ohne Messstation nur modelliert (Gitterzelle, im Hochgebirge oft zu niedrig) – gekennzeichnet (*).
- Messstationen nur USA (SNOTEL), Schweiz und grenznahe Gebiete (SLF), Japan (JMA, meist Talstationen). Europa außerhalb CH, Kanada und Hidden Gems: nur Modelle.
- ERA5 ist grob (~28 km); Anomalie ist im Vergleich mit dem eigenen Mittel belastbar, zwischen Gebieten nur grob.
- Keine flächigen Schneekarten: es wird bewusst nicht zwischen Gebieten interpoliert.
- Stammdaten (Höhen, Pisten, Lifte, Reisezeiten) sind gerundete Richtwerte, nicht je Gebiet gegen Betreiberseiten geprüft. Einreise- und Sicherheitslage nicht automatisch geprüft (Hinweis bei Hidden Gems).
- Dynamische Erkennung „neuer" Destinationen: über die beobachteten Kandidaten (Kategorie ergänzend/hidden_gem, Anomalie-Score); weltweite Suche nach unbekannten Gebieten ist nicht automatisiert – Erweiterung über `stammdaten.json`.
- Weltkarte (`vendor/leaflet/welt-50m.json`, 670 KB) wird von nginx derzeit unkomprimiert ausgeliefert (gzip nur für HTML aktiv); einmal je Sitzung geladen.
