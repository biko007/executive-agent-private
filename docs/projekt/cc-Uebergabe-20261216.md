# cc-Übergabe — Stand 16.12.2026

**Ersetzt** die Übergabe vom 13.12.2026 (und damit die vom 22.10., 19.10. und 16.10.2026); alle bleiben nur als Archiv im Ordner.
Lesereihenfolge nach `/clear` (CLAUDE.md §0): erst `docs/SYSTEMHANDBUCH.md` Kapitel 1–4 (Sekretariat
zusätzlich 4.2/4.2a), dann dieses Dokument, `docs/ARCHITECTURE.md` nur bei Bedarf.

Hier steht nur, was **nicht** schon im Handbuch steht: aktueller Betriebsstand, Fallen, Ablageorte,
stehende Regeln aus den alten Übergaben, soweit sie noch gelten. Zeiten deutsch, wo nicht „UTC“ steht.

---

## 1. Betriebsstand 16.12.2026

**Dauerdienste (systemd `--user`, laufend):** `openclaw-gateway`, `openclaw-dashboard`,
`openclaw-banking-fints`, `openclaw-pdf-worker`. `openclaw-trading` und `ibgateway` sind seit 29.11.2026
**pausiert** (gestoppt, deaktiviert; Wiederanlauf nur auf Owner-Auftrag, Handbuch Kapitel 6).

**Timer (aktiv):** `prompt-inbox`, `dropbox-inbox`, `mail-eingang`, `mail-register`, `neuheiten-stunde`,
`neuheiten-vorbriefing`, `reise-import`, `banking-wochencheck`, `snow-lauf`, `docs-mirror`,
`openclaw-backup-daily|weekly|monthly`, `openclaw-sharepoint-sync`, `openclaw-nk-obligations-daily`,
dazu `hdcc-prompt-inbox`, `hdcc-dropbox-inbox` (HDCC). Zusätzlich Docker-Container `hd-ollama` (Embeddings für
Hans Dampf, Handbuch „Wissensspeicher und Hybridsuche“). Elf davon starten seit 10./11.12.2026 aus dem
ausgerollten Stand (`scripts/aus-deploy.sh`, Arbeitsbaum `~/.openclaw/deployed/executive-agent`):
Änderungen in der Arbeitskopie wirken dort erst nach `scripts/deploy.sh`.

**Stundenlauf sofort starten** (wie der Knopf „Aktualisieren“ im Dashboard):
`aktualisieren()` aus `src/modules/sekretariat/aktualisieren.ts` bzw. `systemctl --user start --no-block
neuheiten-stunde.service`. Sinnvoll, wenn der Owner viele Dateien nach `/Austausch/` gelegt hat: Erst den
Lauf die Elemente erfassen lassen, dann die entstandenen Vorgänge prüfen und korrigieren — sonst entstehen
neben den eigenen Änderungen Doppelvorgänge.

**Offene Punkte:** `docs/TODO.md` (technisch). Owner-Vorgänge stehen in der Sekretariat-Akte
(`sek_vorgaenge`, Dashboard `?tab=sekretariat`), nicht in dieser Datei.

**Laufende Aufträge:** keine Datei in `~/inbox/` (16.12.2026 06:00). Eingegangene Aufträge stehen in
`~/inbox/done/`, Ergebnisse in `~/bikosoc-spec/report-*.md`.

**Neu seit 13.12.2026** (Einzelheiten `docs/CHANGELOG.md`, Abläufe Handbuch 4.2/4.2a):

- **Umbau Sekretariat, Stufen 2–7 (14./15.12.):** Übergangstabelle verbindlich (`uebergaenge.ts`), Zustände
  „ruht“ und „fehlgeschlagen“ (Migration sekretariat/003), eine Terminüberwachung, Zahlungsabgleich mit harten
  Sperren, Variante A für Belegautomatik und Schlussregel. Bereinigungsskript verbindlich.
- **Wiedervorlage = ruhen bis zum Datum (15.12., Agent c18793a, Dashboard 5a87610):** Owner-Wiedervorlage
  (Dashboard/Telegram) stellt auf `ruhend` mit `ruhen.art = 'wiedervorlage'`; ein neuer Fakt (relevante Post,
  zugeordnete Zahlung, Owner-Kommentar) weckt sofort mit „Wiedervorlage beendet durch neuen Fakt: …“.
  Das Briefing zeigt nur Fristen vor dem Datum („ruht, aber Frist …“). **Die 24-h-Owner-Sperre gibt es nicht
  mehr** (Vorrang in der Übergangstabelle, Belegautomatik Bedingung (e), automatische Abschlüsse).
  Bestand: Rotary v-efe74f08 ruht bis 19.12.2026, ELSTER v-db47696d bis 20.01.2027 (am 16.12. vereinheitlicht).
- **Hans Dampf, Paket 1 und 2 (15.12., Report `report-hans-dampf-bau-20261215-1720.md`):** Opus 5.5 über lokalen
  Vermittler, 19 Fachwerkzeuge, live lesend auf alle Quellen, Wissensspeicher `hd_wissen` mit pgvector (Leserolle
  `hd_lesen`), Umschalten `bun run scripts/hans-dampf-konfig.ts an|abo|aus|zeigen`. `QUELLE: Telegram-Owner` (C9).
  Stand 16.12.: 8.838 Abschnitte, 8.782 mit Vektor; den Rest holt der stündliche Taktgeber nach.
- **Liquidität, Überwachung der Postfächer, Objekt GP9, Konten umbenannt (14./15.12.):** siehe CHANGELOG.
- **Sicherung vor Prod-Änderung (16.12., Commits f080b26, 75f6477, 0611225, d9bd10e):** siehe erste Falle unten.

## 2. Fallen (gelten weiter, ergänzt 16.12.2026)

**Umgebung und Datenbank**

- **Sicherung vor jeder Prod-Änderung nur über `bash scripts/cc-pre-backup.sh [zusatz]`, als eigener Schritt;
  ändern erst bei Exit 0** (C2). Das Skript prüft Größe und Lesbarkeit und schreibt erst dann den Merker
  `~/backups/.letzte-sicherung`. Alle Änderungs-, Migrations- und Rückweg-Skripte in `scripts/` rufen am Kopf
  `sicherungFuerSchalter()` auf und brechen mit Schreibschalter ohne Sicherung ≤ 60 min ab; ein statischer Test
  verlangt das auch für neue Skripte. Eigene Einmalskripte im Scratchpad rufen `verlangeSicherung()` aus
  `src/shared/sicherung.ts`. Die DB-Adresse heißt **`POSTGRES_URL`**, nicht `DATABASE_URL`: `pg_dump
  "$DATABASE_URL"` scheiterte am 16.12., und die mit `;` verkettete Änderung lief trotzdem.
- **`pgrep -f <muster>` in einer Warteschleife findet sich selbst** (das Muster steht in der eigenen
  Befehlszeile) und endet nie. Stattdessen auf die PID warten (`while kill -0 <pid>`).
- `set -a; . ~/.config/openclaw/env; set +a` **vor jedem** Skript. Ohne das fehlen alle Zugänge; der Fehler
  sieht nach einem Berechtigungsproblem aus. `scripts/eigene-ablage.ts` lädt die Datei selbst.
- **`psql … openclaw_core` ist roter Befehl.** DB **lesen** mit einem Bun-Einzeiler über
  `src/shared/db/index.ts` (`query()`); **schreiben** nur über App-Funktionen bzw. Skripte mit Audit und
  Sicherung (Sekretariat: `sekretariat/speicher.ts`, `scripts/sekretariat-korrektur.ts`). Hilfsskripte im
  Scratchpad überleben `/clear` nicht.
- Graph-Schlüssel heißen **`M365_TENANT_ID` / `M365_CLIENT_ID` / `M365_CLIENT_SECRET`**, nicht `EA_MS_*`
  (falsche Namen → `InvalidAuthenticationToken`, sieht aus wie abgelaufener Token).
- Spaltennamen: **`banking_transactions`** (nicht `bank_transactions`), **`amount`** `numeric`,
  **`counterparty_name`**, `reference` statt `purpose`, `expected_amount` statt `amount_due`,
  `last_modified_at` statt `last_modified`, `vehicle_code` statt `code`; `bank_name` gibt es nicht.
  In Joins `id` und `status` immer qualifizieren.
- `LIKE` scheitert an eingebetteten Wagenrückläufen aus Importen (`'(belegt\r)'`).
- Im Banking stehen manche Umsätze **doppelt** mit unterschiedlichem Leerraum im Verwendungszweck
  (z. B. SWT-Erstattungen 27.08.2026 auf …9268). Bei Summen über `reference` nicht blind addieren.

**Microsoft Graph**

- `$filter=contains(subject,…)` → `InefficientFilter`. `$search` ist unscharf und liefert höchstens 50
  Treffer; für Vollständigkeit `$filter` auf `receivedDateTime` mit Seitenwechsel, für Absender
  `$search="from:domain.tld"`.
- `itemAttachments` brauchen `$expand=microsoft.graph.itemAttachment/item`.
- Vollinventare in Dropbox sind oft die bessere Quelle: `transfer/postfach/postfach-inventar-vollstaendig.csv`
  (M365) und `transfer/postfach/yahoo/yahoo-inventar-vollstaendig.csv` (Yahoo, mit Anhangsnamen).

**Yahoo / IMAP**

- `ImapFlow` mit `getMailboxLock(box, { readOnly: true })` und `BODY.PEEK` — kein Lesevermerk. `imapflow`
  ist installiert, `mailparser` nicht.
- `tail` auf Ordnerlisten kann Zeilen abschneiden; Gegenprobe mit `STATUS`.

**Dropbox**

- Zwei Zugänge: `dropboxZugang()` = App-Ordner (Präfix `/bikosoc-reports`), **`dropboxVollzugang()`** =
  Kontowurzel ohne Präfix (nur damit `/Austausch`). Adapter `src/adapters/dropbox.ts`: `uploadFile`,
  `downloadFile`, `listFolder`, `createFolder`, `moveFile`; **keine `search`-Methode**, `listFolder` ist
  **nicht rekursiv** (selbst absteigen). Einträge tragen `tag`, nicht `['.tag']`.
- **Behoben 13.12.2026 (Stundenlauf 8 → ~1–2 min):** Die Dateinamensuche in `sekretariat/eigene-artefakte.ts` sprang bei
  langen Report-Zeilen quadratisch zurück (379 von 469 s Rechenzeit je Lauf, gemessen mit `bun --cpu-prof-md`). Jetzt
  linear (Endung suchen, rückwärts sammeln); Test „Laufzeit“ hält es. Bei langsamen Läufen zuerst profilieren.
- **Behoben 13.12.2026:** `downloadFile` (und Upload) scheiterten an Pfaden mit Umlauten oder `€` („Header
  'Dropbox-API-Arg' has invalid value“). Seit 13.12. maskiert `apiArgKopf` (adapters/dropbox.ts) alle Zeichen
  > 0x7E als `\uXXXX`; die 19 SWT-Dateien in `/Austausch/` werden seitdem gelesen statt jede Stunde neu versucht.
- Zwei parallele `transfer`-Bäume: `/Apps/bikosoc-reports/transfer/` und
  `/Apps/bikosoc-reports/bikosoc-reports/transfer/` — gleiche Namen, verschiedener Inhalt.
  `transfer/mail-inbox` liegt im Report-Baum.
- Die Doku-Spiegelung (`docs-mirror`) ist **nicht rekursiv**: `docs/projekt/` — also auch diese Übergabe —
  kommt nicht automatisch nach Dropbox.

**Befehle, die der Deny-Hook sperrt** (hart, nicht armbar): `rm -r` (auch im Scratchpad), `curl … | grep`
(gilt als `curl|sh`, Ausgabe erst in eine Datei), `sleep` vor Befehlen in einer Kette. Auch **Text** in einem Befehl
löst die Muster aus (z. B. ein Heredoc, der „curl … | grep“ enthält): solche Texte erst mit dem Write-Werkzeug in
eine Datei schreiben.

**Push und rote Zone:** `git push` nur als `git -C <absoluter Pfad> push` in einem **eigenen** Aufruf (in einer
Kette nach `cd` meldet der Hook „Repo-Pfad nicht auflösbar“). Der Hook prüft **alle** noch nicht übertragenen
Commits, auch bei `push origin <sha>:master`: Liegt ein roter Commit (z. B. `scripts/migrate-*.ts`,
`scripts/rollback-*.ts`) vor einem grünen, den roten erst auf einen Zweig legen, den grünen übertragen, den roten
nach `/arm`. Ein Argument mit dem Wort „Push“ (etwa für `arm-vormerken.ts`) löst die Push-Prüfung ebenfalls
aus, deshalb anders formulieren.

**NK-Engine**

- `computeNk(propertyId, year, isFinalizeMode=false)` rechnet ohne zu schreiben; `nkPreCheck` davor.
- `allocateBySqm()` nutzt **`living_area_qm`**, nie `allocation_area_qm`.
- `calculateAdvances()` fällt nur auf Lease-Felder zurück, wenn **keine** `lease_charges`-Zeile existiert.
- `loadEngineInput` lädt `meters.*`/`units.*` inkl. `notes` und `updated_at` — eine Textänderung ändert den
  `input_hash`.
- Der Kommentar „Simplified: for other key types, use unit count fallback“ in `src/modules/nk/engine.ts`
  ist irreführend; ein solcher Rückfall existiert nicht.

**Belegautomatik:** bucht Jahres-, End- und Schlussabrechnungen, Gutschriften und Abschläge **nicht**
selbst (Leistungszeitraum/Umlage nicht aus dem Beleg allein bestimmbar). Solche Belege bleiben als
buchbarer Schritt im Vorgang.

## 3. Arbeitsweise, die nicht im Handbuch steht

- **Mailentwürfe immer gegenlesen:** `isDraft=true`, Empfänger, Betreff, Klartext/UTF-8, keine
  ungewollten Anhänge, Zitattext; Gesendete Elemente vorher/nachher. Kein Skript enthält einen Sendeaufruf.
- **„weiter mit <Datei>“ = Nachprüfung:** Auftrag aus `~/inbox/done/` lesen, Report prüfen, Ist-Stand live
  prüfen, neuer Report `…-nachpruefung-<datum>`. Kommt dieselbe Datei doppelt (Telegram-Doppelzustellung),
  kurz bestätigen, **kein** zweiter Report.
- **Korrekturen gehören in einen neuen Report**, nie in einen bereits zugestellten.
- **Fremde Originalnamen bleiben** (z. B. „Badhaus“ in Betreffzeilen Dritter); intern nur Kürzel.
- **Keine vollständigen Konto-, Depot- oder Steuernummern in Reports**, höchstens die letzten vier Stellen;
  in Mailentwürfen an das jeweilige Haus sind volle Nummern erlaubt.
- **Recherchereihenfolge** vollständig: bikosoc-DB → SharePoint-Index → Postfach M365 → Dropbox; Zeile
  „durchsuchte Quellen“ mit Datenstand im Reportkopf (Projekt-Overlay).

## 4. Ablageorte (soweit nicht im Handbuch 5.1)

| Ort | Inhalt |
|---|---|
| `~/bikosoc-spec/` | alle Reports; `.report-sent.json` = Zustell-Merkliste, `.aktionen-erledigt.json` |
| Dropbox `/Austausch/` | Arbeitsordner von Owner und Assistent (Postfach, kein Archiv) |
| Dropbox `/Austausch/privat/Bank/` | Bank-Exporte und Bankunterlagen vom Owner (Kreditkarte …3125 CSV-Import, Deutsche Bank, comdirect) |
| Dropbox `/Austausch/SWT Rechnungen 2026/` | SWT-Rechnungen als PDF vom Owner (13.12.2026) |
| Dropbox `/Austausch/reisen/` | Reisedateien, `dokumente/`, `done/`, `vorlage/`, README (Import liest hier) |
| Dropbox `/Austausch/docs/projekt/` | Übergaben, von Hand gespiegelt (docs-mirror ist nicht rekursiv) |
| Dropbox `transfer/postfach/` | Postfach-Vollinventare und Register |
| SharePoint `8_Jürgen Bickel privat/2-Finanzen/Steuerdokumente/<Jahr>/` | Steuerordner des Owners |
| SharePoint `<Objektordner>/2-Rechnungen/` | Objektrechnungen nach Aktenplan v1 (`docs/aktenplan-v1.md`) |
| `artifacts/personal/sekretariat/` | Lese-Abbild der Akte (`vorgaenge.json`, `elemente.json`), `korrekturen.jsonl`, Sicherungen `*.vor-korrektur-*` |
| `~/backups/` | JSON-Sicherungen und Dumps vor C2-Änderungen; `cc-pre-backup.sh` behält die 10 jüngsten `openclaw-*.dump`, Merker `.letzte-sicherung` |

## 5. Archiv

`cc-Uebergabe-20261213.md` (Stand vor Umbau Stufe 2–7, Wiedervorlage und Hans Dampf), `cc-Uebergabe-20261016.md` (V043, Dropbox-Umstieg, Agenten-Backend), `-20261019.md` (Fachstand ads-tec,
Canopy, Steuer 2025, Kreditkarten — Stand Oktober; der laufende Fachstand steht heute in der
Sekretariat-Akte), `-20261022.md` (Termine und Owner-Punkte Oktober). Alles, was daraus noch als Regel,
Falle oder Ablageort gilt, steht oben oder im Handbuch.
