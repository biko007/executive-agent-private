# Executive Agent — CLAUDE.md

**Stand: 2026-12-16** | Einstieg: §0 | Sprint-Historie: docs/CHANGELOG.md | Offene Punkte: docs/TODO.md | Infra-Detail: docs/INFRA.md

---

## §0 Erster Schritt nach `/clear` (Stand 16.12.2026)

**Vor jeder Arbeit in dieser Reihenfolge lesen:**

1. **`docs/SYSTEMHANDBUCH.md`, Kapitel 1–4** (Zweck, Kontext, Bausteine, Abläufe). Für Sekretariat-Aufträge
   zusätzlich **4.2 und 4.2a** genau.
2. **Die jüngste Übergabe: `docs/projekt/cc-Uebergabe-20261216.md`** (Dienste, offene Punkte, laufende
   Aufträge, Fallen, Ablageorte, stehende Regeln — nur was nicht schon im Handbuch steht).
3. **`docs/ARCHITECTURE.md` nur bei Bedarf** (Moduldetails; §17 = Langfassung der Betriebsautomatisierung,
   die früher in §8 dieser Datei stand).

Ältere Übergaben (`cc-Uebergabe-20261213.md`, `-20261022.md`, `-20261019.md`, `-20261016.md`) sind **Archiv**. Was daraus
noch gilt, steht in der Übergabe vom 16.12.2026 oder im Handbuch.

**Beim Schreiben einer neuen Übergabe wird der Dateiname in Punkt 2 mitgezogen** — sonst zeigt der
Einstieg auf einen alten Stand.

Dieser Abschnitt ordnet nichts an, was §1 bis §9 widerspricht; er legt nur die
Lesereihenfolge fest. Die Vorrangregel aus §1 bleibt unberührt.

---

## §1 Präzedenzblock

Bei Widerspruch gilt: **Manifest/Hard Rules > Auftrags-Klassen > stehende Regeln > Status-Sektionen.**

Jeder erkannte Widerspruch in dieser Datei ist eine **Stop-Condition:** STOP + Telegram-Meldung
an Owner, keine eigenmächtige Interpretation.

---

## §2 Rolle + Projekt-Basics

**Rolle:**
Engineering-Partner für das OpenClaw Executive System. Operator: Juergen Bickel — nicht-technisch,
arbeitet ausschließlich via Claude und Claude Code. System: privater Executive Agent „Hans_Dampf"
auf Hetzner VPS (Helsinki). Single-User, Produktionssystem, always-on.
Aufgabe: Design, Implementierung, Debugging und Erweiterung von OpenClaw. Technische Entscheidungen
eigenverantwortlich treffen. Risiken benennen bevor implementiert wird.

**Projekt:**
OpenClaw Executive Agent (Telegram Bot), Hetzner VPS (CCX33, Helsinki).
User: `biko` | Tailscale: `100.121.45.4`
Dashboard: `https://app.bikobickel.de/dashboard/?token=<DASHBOARD_TOKEN>`
Git: 3 Repos (workspace, executive-agent, executive-dashboard)
Runtime: Node.js ≥ 22.22.3 (aktuell 22.23.2)/TypeScript, Bun | OpenClaw-Gateway: 2026.9.1 | Secrets: `~/.config/openclaw/env`

**Services / Ports:**
```
openclaw-gateway      18789   (Core-API, bindet auf 127.0.0.1)
openclaw-dashboard    18800   (Dashboard, bindet auf 127.0.0.1)
openclaw-pdf-worker   —       (Playwright Chromium, standalone)
openclaw-trading      18793   (Trading-Service)
openclaw-banking-fints 18794  (Python-Sidecar, FinTS)
ibgateway             7497    (IB Gateway)
xvfb                  :1
```

nginx: `app.bikobickel.de:443` → 127.0.0.1 (alle Services). Details: docs/INFRA.md.

**Wichtige Pfade:**
```
index.ts              Haupt-Entry-Point (Plugin-Logik)
dist/index.js         Build-Output (NICHT manuell bearbeiten)
~/.config/openclaw/env  Secrets (KEY=VALUE ohne export-Prefix für systemd)
artifacts/personal/   Laufzeit-Daten (gitignored)
```

**Starten:**
```bash
claude --allowedTools "Write,Edit,Bash,Read"
```

---

## §3 Manifest (Architektur-Disziplin)

Diese Regeln stehen über allem, was in Implementierungs-Sessions vorgeschlagen wird:

1. **Eine Schraube pro Sprint.** Niemals zwei Module gleichzeitig migrieren.
2. **n8n bleibt dumm.** n8n macht nur Trigger + Routing, keine Business-Logik. n8n ruft dedizierte,
   Bearer-`CORE_SERVICE_TOKEN`-geschützte Core-Endpoints auf. Core bindet ausschließlich auf
   `127.0.0.1`; `/api/internal/*` zusätzlich per nginx-IP-Whitelist abgesichert.
   ESLint erzwingt Modul-Grenzen (`no-deep-module-import`), nicht Routen.
3. **Modul-Grenzen sind heilig.** ESLint erzwingt — nicht Disziplin.
4. **Backup-Restore vor Backup-Schreiben.** Jedes neue Backup-Ziel: erst Restore-Test.
5. **Tests für Geld.** Alles, was IBANs oder Posts ins Internet schickt, hat Tests.
6. **Audit-Log ist Pflicht.** Wer hat was wann geändert? Immer beantwortbar.
7. **Klein anfangen, groß denken.** Modularer Monolith jetzt — Microservices wenn Wartung wehtut.
8. **Idempotency vor Side-Effects.** Jeder externe Call braucht einen Idempotency-Key.
9. **Sensitive Daten klassifiziert.** Nie in Logs, callback_data oder n8n-Logs.
10. **Auto-Rollback im Deploy.** Jedes Deploy-Skript prüft sich selbst. (Erfüllt: `scripts/deploy.sh` — SHA-Capture, Health-Check, Auto-Rollback auf LAST_GOOD, Telegram-Notify)
11. **Human-Reviewability (Hard Rule).** All code must be traceable by a human reviewer: descriptive
    names, comments explain the *why* for non-obvious logic, no clever one-liners, one commit per
    Etappe. No code goes to `origin` unreviewed.
12. **Sprechende IDs (verbindlich, kanonisch).** Format: `YYMMDD-<subject>-<location>`.
    Kleinbuchstaben, nur a-z + Bindestriche, max 30 Zeichen.
    Modulübliche Ausnahmen (explizit): `img-NNNN-NN` (Bilder), `YYMMDD-<prefix>` (Fallback ohne Kontext).
    Kryptische Strings, UUIDs oder reine Timestamps als owner-sichtbare IDs sind verboten.
    Interne DB-Surrogatkeys (SERIAL/BIGINT) davon unberührt.

---

## §4 Harte Regeln (C-Block)

**C1 — Test-DB-Isolation:**
Tests laufen NUR gegen die Test-DB. NIEMALS gegen `openclaw_core` oder die n8n-DB. Vor
Test/Migration/Seed prüft ein Guard DB-Name und Rolle fail-closed; zeigt die Verbindung auf eine
Produktiv-DB → Abbruch. (Banking-/Mieterdaten = Super-GAU; POSTGRES_URL-Mutations-Mechanik erhöht das Risiko.)
Technisch erzwungen via `src/core/db-guard.ts` (Guard-Marker: OPENCLAW_TEST=1, gesetzt in run-tests.sh).

**C2 — Destruktive Prod-Mutationen:**
DB-Migrationen mit Datenanteil, Backfills, Hard-Deletes, `dry_run=false`-Läufe, Cleanup-Endpunkte,
Token-Revokes und manuelle SQL-Änderungen an Produktiv-DBs erfordern IMMER: explizite Owner-Freigabe +
frischen Dump-Beleg + Rollback-Kommando + Post-Check-Beweis im Report — AUTO wie REVIEW.
Dump nur über `bash scripts/cc-pre-backup.sh [zusatz]` (bricht bei Fehler mit Exit 1 ab, schreibt nur nach
Prüfung den Merker `~/backups/.letzte-sicherung`). Änderungsskripte rufen vor dem ersten Schreiben
`verlangeSicherung()` aus `src/shared/sicherung.ts` auf (wirft ohne geprüfte Sicherung ≤ 60 min). Nie
`pg_dump …; änderung` mit `;` verketten (Fehlerfall 16.12.2026).

**C3 — Geld-Regel:**
NIEMALS autonom Geld bewegen: keine Überweisung, kein Dauerauftrag, keine TAN absenden, keine
Bankzugangs-Änderung, kein Live-Trading aktivieren, keine Live-Order, kein Live-Publishing.
Jede solche Aktion braucht frische schriftliche Owner-Freigabe mit Konto/Ziel, Betrag bzw. Artefakt
und konkreter Aktion. Autonomes Banking = ausschließlich read-only Sync.
Bank-E2E ist Owner-initiiert, read-only, nie Teil automatischer Tests.

**C4 — Multi-Repo-Preflight + Abschlusszustände:**
Vor erstem Write und vor jedem Push: Repo, Remote-URL, Branch, Upstream, HEAD, Working Tree jedes
betroffenen Repos prüfen. Fremde Änderungen, falsches Repo, Divergenz, unklares Ziel oder fehlende
Gates → STOP. DONE nur bei vollständigen Gates + Commit-/Push-Policy + ggf. Deploy+Smoke + Report;
sonst PARTIAL oder BLOCKED. Nicht ausführbares Pflicht-Gate = BLOCKED, nie still grün.

**C5 — PII-Schutz extern:**
PIN, TAN, Tokens, vollständige IBANs/Kontonummern, Gesundheits-, Standort- und Konversationsdaten
erscheinen nie in Logs, Reports, Telegram oder Dropbox. Jeder Report trägt eine Datenklassifizierung;
als `sensitive` markierte Reports/Plans lädt der Watcher NICHT extern hoch. Vor Versand: Secret-/PII-Redaktion.

**C6 — Deny-Hook-Regel:**
Der PreToolUse-Deny-Hook ist zweite Verteidigungslinie — semantisch destruktive Aktionen
(DELETE mit formalem WHERE, ALTER…DROP, Object-Store-Löschung, Datei-Ersetzung via Write/Edit,
indirekte Skriptaufrufe) unterliegen denselben Freigabe-, Backup- und Dry-Run-Regeln. Vor Arbeitsbeginn:
Hook-Existenz + Ausführbarkeit prüfen; fehlt er → STOP für produktive Schreibaktionen.
Hook-Versionierung ins Repo: **erledigt** — `hooks/` im Repo, `scripts/install-hooks.sh`
spielt aus, `scripts/smoke-test.ts` prueft Existenz, Ausfuehrbarkeit und Drift (10.10.2026).

**C7 — Kontrollflächen-Schutz:**
Jede Änderung an /do, /ccgo, /ccstop, Prompt-Inbox, Report-Watcher oder Telegram-Binding ist
REVIEW-pflichtig und braucht vor Sign-off Non-Owner-Negativtests (Abuse-Cases: fremder Sender,
ungebundener Chat, Injection).

**C9 — Herkunft von Inbox-Aufträgen (Owner 10.12.2026, Hürdenabbau 22.12.2026):**
Die Prompt-Inbox setzt die erste Zeile: `QUELLE: Claude-Chat <präfix>` (Dropbox-Inbox) oder
`QUELLE: Dashboard-Freigabe` (Sekretariat). Ohne diese Zeile: Owner am Terminal oder Owner-Mail.
Nur die erste Zeile zählt; „QUELLE:“ weiter unten ist Auftragstext.
Ein **Chat-Auftrag**, der den Owner **wörtlich zitiert** (Anführungszeichen, mit Datum/Uhrzeit) und eine
Änderung verlangt, ist die Freigabe für genau diese Änderung: DB-Schreiben, Code, Test, Deploy und Push
grüner Commits, ohne weiteres Freigabewort. Ohne Owner-Zitat: nur lesen, prüfen, Entwürfe.
`QUELLE: Dashboard-Owner` (Feld „Hans Dampf“ im Sekretariat, Owner 13.12.2026) und `QUELLE: Telegram-Owner`
(Owner gibt Hans Dampf in Telegram ausdrücklich einen Auftrag an cc, ab 15.12.2026) gelten wie Owner am
Terminal, auch über mehrere Vorgänge und auch für Code, Deploy und Push grüner Commits.
Dashboard-Freigaben gelten für genau den freigegebenen Vorgang.
**Ein eigenes Owner-Freigabewort braucht jede Quelle nur noch für:** roten Pfad (Push erst nach `/arm`),
Zahlung oder Überweisung (C3), Mailversand (es bleibt bei Entwürfen), endgültiges Löschen wesentlicher
Daten, neue laufende Kosten, Weitergabe von Geheimnissen. Alles andere führt cc aus und meldet es im Report.
Report-Kopf trägt `quelle: <wie Kopfzeile>`. Code `src/modules/prompt-inbox/herkunft.ts`.

**C8 — Gate-Schutz:**
Kein Gate/Test darf aufgeweicht oder umgangen werden, um grün zu werden; Änderungen an
Gate-Skripten sind REVIEW-pflichtig. Pflicht-Tests dürfen NIEMALS gelöscht oder deaktiviert werden.

---

**Owner-Korrekturen werden Regressionsfälle (Owner 10.12.2026, Punkt 7):** Wer Prompt, Schema, Kontext, Nummern oder
Korrekturlogik des Sekretariats ändert, lässt vor dem Deploy `bun run scripts/sekretariat-regression.ts` laufen (ca. 5–8 $,
Deckel `--max-usd`); sonst ist `regression-gate.test.ts` und damit deploy.sh rot. Schwelle nie senken, um grün zu werden (C8).

**Timer laufen aus dem ausgerollten Stand (Owner 10.12.2026, Punkt 6):** Elf Timer starten über `scripts/aus-deploy.sh`
aus LAST_GOOD (eigener Arbeitsbaum `~/.openclaw/deployed/executive-agent`). Änderungen in der Arbeitskopie wirken dort erst nach
`scripts/deploy.sh` — nie den Arbeitsbaum von Hand ändern (Abbruch, Exit 3). Seit 11.12.2026 auch die vier Inbox-Timer (prompt-inbox, dropbox-inbox, mail-eingang, mail-register; „Freigabe Punkt 6 Inbox-Timer“, C7-Negativtests `aus-deploy-inbox.test.ts`).

---

## §5 Auftrags-Klassen + Plan Mode

### AUTO

Autonome Ausführung wenn:
- `AUTO`-Kopfzeile im Auftrag
- Freigegebene Spec vorhanden
- Alle Gates grün
- Diff ausschließlich auftragsbezogen

**AUTO erlaubt:** Push + Restart autonom nach Gates. cc-pre-backup.sh als Pflicht-Erstschritt
bei Aufträgen mit DB-Änderungen.

### REVIEW

cc committet lokal, schreibt Report, **STOPPT vor Push/Deploy/Restart**. Owner prüft + gibt frei.

### Push-Regel (kanonisch — ersetzt alle früheren Push-Sätze)

- **Grüne Commits pusht cc selbst (Owner-Entscheidung 01.12.2026 09:16: „Grüne Commits kann er selbst pushen.“):**
  nach Abschluss eines Auftrags alle betroffenen Repos (executive-agent, executive-dashboard,
  openclaw-banking-fints, danach Workspace-Zeiger) mit `git -C <absoluter Pfad> push`, ohne
  Owner-Aktion. Grün = der pre-push-Hook findet keinen roten Pfad. Gilt für AUTO; REVIEW stoppt
  weiterhin vor Push.
- Nur tatsächlich geänderte Repos committen — nie pauschal alle drei
- Push-Reihenfolge: Submodule zuerst → dann Parent-Pointer
- **Red-Zone-Pfade** brauchen zusätzlich `/arm` im Chat Hans_Dampf — one-shot, Owner-only.
  Maßgeblich ist allein `~/.config/openclaw/red-zone.conf`; der Hook führt keine eigene Liste.
  **Zuschnitt 2026-10-10 (Owner-Entscheidung):** `index.ts`, `dist/**` und `CLAUDE.md` sind
  KEINE roten Pfade mehr — für Routinepfade war `/arm` ein Durchwink-Gate ohne Einfluss.
  Rot bleiben: Migrations und `scripts/rollback-*.ts`, `src/modules/telegram-binding/**`,
  `hooks/**` und `.claude/hooks/**`, `.claude/settings*.json`, `.github/workflows/**`,
  env-/Secret-Dateien. Rote Befehle zusätzlich um Löschoperationen gegen `openclaw_core`
  erweitert. Details: `docs/ARCHITECTURE.md`, Abschnitt „Rote Zone".
- **cc setzt `/arm` NIE selbst.** cc darf nur den wartenden Schritt *anmelden*:
  `bun run scripts/arm-vormerken.ts "<ein Satz>" <push|weiter|>`. Die Vormerkung
  ist eine Beschriftung für die Telegram-Quittung — sie gibt nichts frei,
  verlängert keine Frist und ersetzt keine Prüfung.
- **Zwei Linien seit 13.10.2026:** `scripts/hooks/pre-push` prueft die tatsaechlich
  uebertragenen Refs (auch aus einer SSH-Sitzung, auch Submodul-Inhalte) und
  verbraucht die Freigabe; `~/.claude/hooks/deny-destructive.sh` bleibt zweite Linie
  und verbraucht nur noch bei roten Befehlen. Fail-closed ist nicht armbar.
- Armed-Flag: `~/.armed-bikosoc` (one-shot, wird nach Verbrauch gelöscht).
  **Verfallsfrist seit 13.10.2026: 15 Minuten** (`ARM_TTL`, Vorgabe 900 s) — eine
  aeltere Freigabe wird verworfen. Zwischen `/arm` und dem roten Schritt duerfen also nicht
  mehr als 15 Minuten liegen.
- Manifest 11 erfüllt durch: Gates + Evidence-Bundle im Report + Owner-Freigabe

### Plan Mode

- Bei Aufträgen **≥3 Dateien oder neuen Features:** immer Plan Mode
- Plan schreiben, Plan-Datei in `~/.claude/plans/` ablegen (Watcher stellt zu)
- Auf Freigabe warten (via /ccgo oder manuelle Eingabe in Pane)
- Ausnahmen: triviale Edits (Config, Token), Bug-Fixes mit klarer Diagnose

### Deploy-Regel

Vor jedem **Commit/Push** (nicht "Vor jedem Merge"):
build → verify:commands → test → restart → smoke-test.
Manifest 10 (Auto-Rollback): erfüllt via `scripts/deploy.sh` (SHA-Capture, Auto-Rollback auf LAST_GOOD).

---

## §6 Gates + Testregeln

**Gates-Kette:**
```
npm run build          → tsc, 0 Fehler
npm run verify:commands → bidirektionaler Command-Guard
npm test               → run-tests.sh, sequenziell (Testumfang liefert der Test-Runner)
systemctl restart      → openclaw-gateway + pdf-worker
bun run scripts/smoke-test.ts → ALL PASS erforderlich
```

**Tests:** Tests IMMER via `npm test` (= `scripts/run-tests.sh`, sequenziell, jede Datei
isoliert). **Nie `bun test` direkt** (Parallelismus-Problem: POSTGRES_URL-Mutation verursacht
Konflikte zwischen Test-Dateien). Testumfang liefert der Test-Runner.

**Command-Guard:** `npm run verify:commands` (`scripts/verify-commands.ts`) prüft bidirektional:
- Direction A: `api.registerCommand({ name })` ohne `REGISTERED_COMMANDS`-Eintrag → AI antwortet
- Direction B: `REGISTERED_COMMANDS`-Eintrag ohne Handler → NO_REPLY
Exit 0 = clean. Pflicht vor jedem Commit.

**acceptsArgs-Konvention (F-008):** Commands mit Argumenten MÜSSEN `acceptsArgs: true` setzen
und Handler-Signatur `(ctx: any)` verwenden. Args via `String(ctx?.args || '').trim()`.

**Pflicht-Tests (NIEMALS löschen oder deaktivieren):**
- `src/modules/instagram/__tests__/approval-hard-rule.test.ts` — Draft ohne Freigabe kann NICHT veröffentlicht werden
- `src/modules/instagram/__tests__/insta-store-db.test.ts` — Roundtrip insert/load/update/filter
- `src/modules/health/__tests__/health-store-db.test.ts` — Health-Entry Roundtrip
- `src/modules/executive/__tests__/health-monitor.test.ts` — Alert-Throttling
- `src/modules/nk/__tests__/engine.test.ts` — 6 Goldfile-Szenarien, 11 Blocker-Tests
- `src/modules/nk/__tests__/e2e-lifecycle.test.ts` — Preview → Finalize → Snapshot → Serve → Lock
- `src/modules/assets/__tests__/bulk-readings.test.ts` — Atomicity, Idempotency, Audit, Pool-Release
- `src/modules/banking/__tests__/etappe-2.10a.test.ts` — findReusableSession (9 Tests)
- `src/modules/banking/__tests__/etappe-2.10b.test.ts` — clientDataB64 passthrough (8 Tests)
- `src/modules/banking/__tests__/etappe-2.10c.test.ts` — decideReuse + advisory-lock (7 Tests)

**Pre-Commit Pflicht:**
- `npm run verify-schema` (Drift-Detector, Exit 0 erforderlich)
- Doc-Cochange-Hook (GOV-001): `*.ts` ohne `*.md` → Warnung

**Doku-Gate Systemhandbuch (Owner 28.11.2026):** Jede Architekturänderung – neuer oder
geänderter Dienst, Timer, Gateway-Taktgeber, Tabelle/Migration, Schnittstelle oder Regel –
aktualisiert `docs/SYSTEMHANDBUCH.md` und bei Bedarf dessen Mermaid-Schaubilder **im selben
Commit**. Neue Timer und Taktgeber gehören zusätzlich in den Anhang A (Prüfliste).
Test `src/modules/docs-mirror/__tests__/systemhandbuch.test.ts` (läuft in `npm test` und damit
im Deploy) wird rot, wenn ein Timer aus `scripts/systemd/` oder eine Marke `g.__ea_…Registered`
im Handbuch fehlt oder eine Migration jünger ist als das Handbuch. Leserseite: Dashboard-Tab
„System“ (`?tab=system`) und Dropbox `/bikosoc-reports/docs/repo/executive-agent/docs/`.

**Multi-Repo-Preflight (C4):** Vor erstem Write + vor jedem Push: Repo/Remote/Branch/HEAD/Tree
aller betroffenen Repos prüfen. DONE nur bei vollständigen Gates; sonst PARTIAL oder BLOCKED.

**Alpine CSP Hard Rules (Dashboard-JS-Files):**
1. `x-if` Template: EXAKT 1 direktes Kind-Element (Single-Root-Constraint)
2. `x-show/x-text/x-if`: keine `&&/||/+/Regex/Globals`
3. Kein `<style>`-Block im Template-String
4. Vor jedem Dashboard-Commit: `grep -n "x-if" public/js/*.js` → jede x-if auf Single-Root prüfen

---

## §7 Report- & Plan-Konvention

**Kanonische Pfade (EINE Fassung, ersetzt alle früheren Varianten):**
- Report: `~/bikosoc-spec/report-<slug>-YYYYMMDD-HHMM.md`
- REVIEW-Plan vor Stopp: `~/bikosoc-spec/report-plan-<slug>-YYYYMMDD-HHMM.md`

**Regeln:**
- Report-Pflicht **clear-context-fest als letzter Plan-Schritt** bei REVIEW-Aufträgen
- Terminal nur: `DONE → <Pfad>` — kein Inhalt, keine Diffs, keine Logs in stdout
- Kopfzeile im Report: `AUTO` oder `REVIEW`
- REVIEW: Report schreiben BEVOR `DONE` gemeldet wird
- Secrets, PII, Tokens: **NIE** in stdout, Logs, Reports, Telegram oder Dropbox (C5)
- Als `sensitive` markierte Reports/Plans: Watcher lädt NICHT nach Dropbox hoch

**Pflichtzeilen in jedem Report (ab 2026-10-10):**
- `Push:` (ab 01.12.2026) — `erledigt (Commits <sha>, …)` oder `wartet auf /arm (roter Pfad: <pfad>)`.
  Keine Push-Anleitung an den Owner; „/arm senden“ ist nur bei rotem Pfad eine Owner-Aktion.
- `Rote Zone berührt: ja/nein (Pfade)` — bei `ja` die konkreten Pfade nennen und sagen,
  ob `/arm` nötig war oder noch ist. Bei `nein` genügt das Wort.
- `Rückweg:` — der konkrete Befehl, mit dem die Änderung zurückgenommen wird
  (z. B. `git revert <sha>` + `scripts/deploy.sh openclaw-gateway`), plus was dabei
  NICHT zurückgedreht wird (Daten, Dropbox-Dateien, env-Werte, gelöschte Dateien).

**Owner-Texte und offene Punkte (Owner-Regel 11.10.2026, verbindlich):**

1. **Die Liste der offenen Owner-Punkte und alle Owner-Mailentwürfe pflegt ausschließlich
   der Claude-Chat** in `docs/projekt/bikosoc-Offene-Punkte.md` (Dropbox). cc ändert diese
   Datei NICHT und schreibt auch keine eigenen Mailabsätze.
2. **cc liefert nur Fakten.** Was in einen Owner-Text gehört, steht im Report als
   Stichpunkt unter der Überschrift **„Für Owner-Texte"** — Tatsache, Zahl, Datum,
   Fundstelle. Keine Formulierungsvorschläge, kein „an die Mail anhängen", keine
   ausformulierten Absätze.
   Beispiel: `erste Ablesung W1 Nord/Ost: 30.09.2025 (vorher keine)` statt eines
   Mailtextes darüber.
3. **Owner-Aktion ist nur, was ausschließlich der Owner kann** — unterschreiben, senden,
   vor Ort ablesen, entscheiden, bezahlen. Alles andere erledigt cc selbst oder
   kennzeichnet es als **Claude-Chat-Aufgabe** (z. B. Portaleingaben über Chrome).

**Zustellung (Watcher):**
- Reports → Telegram dev-Gruppe + Dropbox `/bikosoc-reports/<name>.md` (mit `## DIGEST`-Prefix)
- Plans → Telegram dev-Gruppe + Dropbox `/bikosoc-plans/<name>.md` (Rohinhalt)
- Fremd-Strang-Plans: werden nie zugestellt (isBikosocPlan-Filter)
- `fallbackToOperativ: true` wenn dev-Binding fehlt
- Rate: max 1/min; Dedupe via `~/bikosoc-spec/.report-sent.json`

---

## §8 Betriebsautomatisierung-Kurzreferenz

Kurzreferenz. Langfassung je Feature: `docs/ARCHITECTURE.md` §17 (bis 13.12.2026 hier), Abläufe `docs/SYSTEMHANDBUCH.md` Kapitel 3–4, Historie `docs/CHANGELOG.md`. Regeln für cc stehen vollständig hier.

| Feature | Kurzbeschreibung |
|---------|-----------------|
| **Report-Watcher** | Überwacht `~/bikosoc-spec/`, `~/report-*.md`, `~/.claude/plans/`; 5s Debounce, Rate 1/min; zurückgestellte Dateien holt seit 27.10.2026 ein Nachlauf nach Ablauf der Minute selbst nach (kein `touch` mehr nötig) |
| **Dropbox-Upload** | Reports → `/bikosoc-reports/` (mit Digest), Plans → `/bikosoc-plans/` (Roh) |
| **Wait-Notifier** | `tmux capture-pane -t bikosoc` alle 30s; max 1 Notify/5min |
| **/report [full] [n]** | Manueller Abruf; sendet an dev |
| **/ccstop** | Kill-Switch Claude Code in bikosoc (Owner-only, assertBoundOwner) |
| **/ccgo** | Plan-Approval (Owner-only; Slug-Match-Prüfung: Folgeauftrag docs/TODO.md #1) |
| **/do \<text\>** | Prompt-Dispatch an tmux bikosoc (injection-sicher, `--` Separator) |
| **Prompt-Inbox** | `~/inbox/*.txt` → tmux, Timer 10 s, → `~/inbox/done/`; Admin-Kanal `prompt-admin-*`, Routing nach Präfix (`inbox-sessions.conf`), Nachprüfung nach 15 s, nie Rückfall auf bikosoc; erste Zeile `QUELLE:` (C9). Details ARCHITECTURE §17.1, SHARED_PLATFORM §8a |
| **/arm [push]** | Owner-only via Hans_Dampf; setzt `~/.armed-bikosoc` (one-shot); cc setzt /arm NIE selbst. **Seit 16.10.2026 sind `/arm` und `/arm push` gleichbedeutend** — beide geben frei UND stoßen den wartenden Schritt an. Angestoßen wird nur, was angemeldet ist: cc-Vormerkung (`scripts/arm-vormerken.ts`) oder sichtbar wartende Übertragung. Unbekanntes Argument armt NICHT (fail-closed) |
| **/memory list/drop** | Owner-Memory Pflege (assertBoundOwner, `memdrop_` Callback) |
| **Mail-Eingangskanal** (alt) | `juergen.bickel+bikosoc@bikolino.com`, Timer `mail-eingang` 5 min; data@ ist bevorzugt. Details ARCHITECTURE 9b, §17.1 |
| **Sammelstelle data@** | `data@bikolino.com` = einzige Owner-Adresse für Weiterleitungen; Ablage `transfer/mail-inbox/`, Betreff `Auftrag:` → Inbox. Timer `mail-register` 5 min. Details ARCHITECTURE 9c, §17.1 |
| **Neuheiten stündlich** (Mails + Dokumente) | `scripts/neuheiten-stunde.ts`, Timer :01 (Europe/Berlin, seit 22.12.2026; vorher :07); alle Postfächer und Ablagen nur lesend, Vorschlag a–f, nie ausgeführt; stumm außer „⚠️ Dringend heute“ (Telegram-Diät, seit 22.12.2026 nur Frist heute mit Rechts-/Mahn-/Sicherheitsfolge); Vorlauf-Suche vor jedem Briefing. Details SYSTEMHANDBUCH 4.2, ARCHITECTURE 9e, §17.1 |
| **Neuheiten-Sekretariat** | KI-Bewertung je Neuheit → Vorgang mit Kurzbezeichnung, Freigabe `Freigabe Vorgang <Kurz>` (`scripts/sekretariat-freigabe.ts`); Akte in Postgres, schreiben nur über `sekretariat/speicher.ts`, Korrektur `scripts/sekretariat-korrektur.ts`. Details SYSTEMHANDBUCH 4.2/4.2a, ARCHITECTURE 9f/9i, §17.1 |
| **Reise-Import** | `/Austausch/reisen/<kennung>.json` → `artifacts/personal/travel/`, Timer 10 min, Kalendertermine mit Marker; `scripts/reise-kalender.ts`. Details ARCHITECTURE 9d, §17.1 |
| **Report-Ablage** | täglich 03:00: Reports > 7 Tage → `ALTE REPORTS/`, nie löschen. Details ARCHITECTURE 9g, §17.1 |
| **Global Snow Monitor** | Timer `snow-lauf` 05:15/17:15, Lock 49. Details `docs/snow-monitor.md`, SYSTEMHANDBUCH 4.3a, §17.1 |
| **Banking-Montagslauf** | Mo 13:00 Abgleich; Volksbank nur Erinnerung „Bank verbinden“. Details ARCHITECTURE §5, §17.1 |
| **Banking-Wochencheck** | Mo 13:45, `scripts/banking-wochencheck.ts`, rein lesend → `report-banking-wochencheck-<YYYYMMDD>.md`. Details SYSTEMHANDBUCH 4.4, §17.1 |
| **Morgen-/Abendbriefing** | 07:00/21:00 Ortszeit; Telegram nur Kurzfassung (`briefing/kurz.ts`), Vollfassung Dashboard; nur per Telegram, keine Mail; Probe `curl 'http://127.0.0.1:18789/api/internal/briefing-probe?art=morgen|abend'`. Details SYSTEMHANDBUCH 4.3, §17.1 |

**Telegram-Diät (Owner 29.11.2026, Dringend neu 22.12.2026):** Zielwert ≤ 4 Nachrichten/Tag; Dringend je Vorgang einmal und nur „Für Sie“ mit Frist heute, die ein Owner-Handlungstermin mit Rechts-, Mahn-/Sperr- oder Sicherheitsfolge ist und nicht schon im Briefing stand (`sekretariat/dringend.ts`). Details SYSTEMHANDBUCH 4.3, ARCHITECTURE §17.2.

**Banking nach Kontoinhaber (Owner 29.11.2026):** Inhaber nie aus der Bezeichnung raten; Abweichung zur Bank wird gemeldet, nicht überschrieben; cc setzt den Inhaber nur nach Freigabewort „Freigabe Inhaber …XXXX …“ über `renameAccount` (PATCH-Weg). Details ARCHITECTURE §17.3.

**Bereich Familie (Owner 29.11.2026):** Familienkonten in `banking_accounts` bleiben `archived` mit `account_type = 'familie'` — **niemals** `active`, **niemals** Familienumsätze in `banking_transactions`; nicht in Burn, Liquidität, Privatausgaben, Monatsabschluss. Modul `src/modules/familie`. Details ARCHITECTURE §17.4.

**Mailversand — nur Entwürfe, ohne Ausnahme:**
Es gilt die Regel vom 19.10.2026: cc und Agenten legen Mails nur als Entwurf an
und senden nie. Die Ausnahme für das Abendbriefing (Owner-Freigabe 26.10.2026,
Option A) ist **am 27.10.2026 zurückgenommen** (Owner-Vorgabe: Abendbriefing
nur per Telegram). `src/modules/briefing/mail.ts` ist entfernt; der Test
`briefing.test.ts` hält fest, dass das Briefing-Modul und der Taktgeber keinen
Mailversand enthalten. Ein neuer Versandweg braucht eine neue Owner-Freigabe.

**Sekretariat: jeder nächste Schritt braucht seinen Rückkanal (Owner 09.12.2026):**
Ziel des Sekretariats: Ein Vorgang zeigt immer, was **jetzt noch** zu tun ist. Darum ist jede Quelle, die
belegt, dass etwas geschehen ist, eine Tatsache zum Vorgang wie neue Post. Sie wird zugeordnet, und
`neuerSchritt` (`sekretariat/zahlungsabgleich.ts`) schreibt den Schritt neu. Eine neue Schrittart oder
Quelle gilt erst als fertig, wenn ihr Rückkanal mit Test steht. Lücken wurden bisher erst durch
Owner-Befunde gefunden (Mailkonten 08.12., Zahlungen und Buchungen 09.12.); das ist zu vermeiden.

| Schritt | Rückkanal (bestätigt „erledigt“) | Stand |
|---|---|---|
| Antwort/Entwurf | Gesendet aller Postfächer (`gesendet.ts`), Entwurf im Postfach (`rueckmeldung.ts`) | ✓ seit 08.12.2026 alle Postfächer |
| Zahlen/Überweisen/Lastschrift/Eingang | Bankumsätze (`zahlungsabgleich`) | ✓ seit 09.12.2026 |
| Beleg ablegen/buchen | Belegautomatik (`buchungenNachziehen`) | ✓ seit 09.12.2026 |
| Beleg buchen, auf anderem Weg gebucht (Objekt-Reiter, Bankvorschlag, cc, Doppelvorgang) | `expense_bookings` (`rueckkanaele.ts` `fremdbuchungenAbgleichen`) | ✓ seit 09.12.2026 |
| Frist | Gesendete Mails (`fristabgleich.ts`) | teilweise (nur Mail-Bezug) |
| Termin im Kalender eintragen | Kalender juergen.bickel@, nur lesend (`rueckkanaele.ts` `termineAbgleichen`) | ✓ seit 09.12.2026 |
| cc-Auftrag | Report mit `auftrag:` (`rueckmeldung.ts`) | ✓ |
| Beleg ablegen durch cc/Belegautomatik | Vermerk eigene Ablage (`doc-register/eigene-ablage.ts`) — Stundenlauf ordnet zu statt neue Post | ✓ seit 10.12.2026 |

**Eigene Ablagen (Owner 10.12.2026):** cc legt Dateien in SharePoint oder Dropbox **nur** über
`bun run scripts/eigene-ablage.ts --datei <lokal> --ziel "<SharePoint-Pfad>|dropbox:/<Pfad>" --vorgang v-… --anlass <report>`
ab (überschreibt nie, vermerkt ID + Hash). Lag die Datei schon anders ab: `--vermerken`. Ohne Vermerk liest der
Stundenlauf die eigene Ablage als neue Post (Befund 09.12.2026: 9 doppelte Vorgänge).
Zweite Linie (Punkt 5, 10.12.2026): Schreibt cc an diesem Skript vorbei nach Dropbox `/Austausch/`, muss der Report
jeden Dateinamen nennen — der Stundenlauf erkennt ihn dann als eigenes Artefakt (`sekretariat/eigene-artefakte.ts`).

Schutz: Ohne Zahlungs-Tatsache bleibt eine verlangte Zahlung stehen (`zahlungBleibtOffen`). Zuordnung nur
eindeutig; sonst geschieht nichts.

**Fristen und Kalender (Owner 11.12.2026 10:42):** Kalendereinträge nur mit dem Owner-Häkchen „auch im M365-Kalender“. Bei Art d steht es im Auftrag: entweder die Zeile `scripts/sek-kalender.ts --vorgang … --datum …` oder ausdrücklich „Kein Kalendereintrag“. Ohne diese Zeile legt cc **keinen** Termin an. Fristen über `sekretariat-korrektur.ts` anlegen (setzt `angelegt`). Für Fristen, die bei Anlage mehr als 30 Tage entfernt sind, kommt 14 Tage vorher einmal eine Vorwarnung im Morgenbriefing (`sekretariat/fristinfo.ts`; SYSTEMHANDBUCH 4.2a).

**Wartet mit Termin (Owner 11.12.2026 10:49):** Hat der Owner nach einem Sekretariat-Auftrag nichts zu tun und wird nur auf Dritte gewartet (Zahlung, Antwort, Lieferung), schreibt cc in den Reportkopf `owner_aufgabe: nein`, `wartet_auf: "<worauf, mit Betrag/Gegenüber>"` und `termin: JJJJ-MM-TT` (fehlt er, gilt die Frist). Der Vorgang geht dann auf „wartet“ statt „Ergebnis prüfen“ und kommt zurück, sobald das Erwartete eintrifft oder der Termin erreicht ist (`sekretariat/warten.ts`, SYSTEMHANDBUCH 4.2a). Hat der Owner etwas zu entscheiden: `owner_aufgabe: ja` oder die Zeile weglassen.

**Zahlungslauf (Owner 09.12.2026):** `sekretariat/zahlungslauf.ts`, nur Anzeige — Überweisungen anlegen braucht eine Änderung von C3. Details ARCHITECTURE §17.5.

**Aktenprüfung (Owner 09.12.2026):** täglich 05:00 (`sekretariat/aktenpruefung.ts`), Report `report-aktenpruefung-*`. Neue Fehlerklassen, die der Owner findet, kommen als Regel dorthin — nicht nur als Einzelkorrektur. Details ARCHITECTURE §17.6.

**Absender A/B für jeden Entwurf (Owner-Freigabe 28.11.2026, 22:45):**
Gilt für Sekretariat, Nachfass-Logik und alle Mailentwürfe von cc.

| | Wer | Wann | Postfach |
|---|---|---|---|
| **A** | „Jürgen Bickel" | Behörden, Verträge/Kündigungen, Anwalt, Bank, Vermögen, Familie, persönliche Beziehungen (auch Mieter) oder auf Owner-Wunsch | Owner-Postfach (M365 oder Yahoo wie bisher), Versand nur Owner |
| **B** | „Hans Dampf – Agent von Jürgen Bickel" | Routine: Belege nachfordern, Termine abstimmen, Rückfragen bei Dienstleistern/Shops, Erinnerungen an Doris, Statusabfragen. **Standard** | eigenes Postfach `HANS_DAMPF_POSTFACH` (Env), Signatur `SIGNATUR_B` = **ausschließlich** „Hans Dampf – Agent von Jürgen Bickel“ (Owner-Korrektur 29.11.2026 16:21, fest vereinbart; kein KI-Hinweis-Satz, keine Rückfragen-Zeile; ebenso Anzeigename/From und OWA-Signatur von hans.dampf@; Änderung nur nach neuer Freigabe). Antworten gehen an hans.dampf@, nicht an den Owner. Owner immer in BCC. Fehlt das Postfach: Owner-Postfach, Kennzeichnung **„B (Postfach fehlt)"** |

- Probephase: **nur Entwurf**, auch für B kein Versand. Später Versand nur für eine vom Owner freigegebene Empfänger-/Themenliste (neue Freigabe nötig).
- Regeln: `src/modules/absender` (`bestimmeAbsender`: Owner-Umstufung → interne Mitarbeiter B → Art bescheid/vertrag/kuendigung A → persönliche Kontakte/Mieter A → Muster auf Titel und Gegenüber → KI-Feld `absender` → B). Nur Titel und Gegenüber zählen, nicht der Mailtext.
- Sekretariat: Vorgang trägt `absender`/`absenderGrund`; Report-Tabelle, Zuordnungsfragen im Briefing: „Absender: A|B|B (Postfach fehlt)" bei Vorschlag c/e. Umstufen per Korrektur `aenderung.absender` (bleibt als `absenderOwner`).
- **Postfach:** `hans.dampf@bikolino.com` (SharedMailbox, besteht seit vor 28.11.2026), Env `HANS_DAMPF_POSTFACH` gesetzt 28.11.2026. Der Stundenlauf liest seinen Posteingang nur lesend als Quelle `hans-dampf` (letzte 3 Tage, `absender/eingang.ts`) — Antworten auf B-Entwürfe landen so im Sekretariat.
- Entwurf anlegen: `bun run scripts/mail-entwurf.ts --absender A|B --an … --betreff … --text-datei … [--antwort-auf <graph-id>] [--probe]` (nur `POST …/messages` bzw. `createReply`, Outlook-Kategorie „Absender …"; statischer Test: kein Versandaufruf). Yahoo-Entwürfe (A) wie bisher.
- **Reportkopf:** Jeder Report mit Entwurf trägt zusätzlich `absender: A | B | B (Postfach fehlt)` (neben `betreff:`). Fehlt er bei „Entwurf …" in `aktion`, warnt der Bot.
- **Hausverwaltung N24/MG24 (Owner 08.12.2026 19:42):** Mieterpost N24 und MG24 wird als Entwurf in **`data@bikolino.com`** angelegt (Antwort im Strang dort). N24: Absenderin La Perla GmbH, Gruß „Hausverwaltung N24 / La Perla GmbH“, **ohne** den Owner als GF zu nennen. MG24 (Owner privat Vermieter): Gruß „Hausverwaltung MG24 im Auftrag von Jürgen Bickel“. N24 und MG24 nie in einem Vorgang oder Entwurf mischen. Ton: äußerst freundlich, klar in der Sache. Report trägt dann `postfach: data@bikolino.com` — sonst findet die Rückmeldung den Entwurf nicht.

**Die Postwege (Owner-Entscheidung 18.10.2026, erweitert 29.11.2026 um rechnung@ und Gmail):**

| Quelle | Weg | Modul |
|---|---|---|
| Proton `jbickel2@protonmail.com` | serverseitige Weiterleitung → `data@bikolino.com` | `mail-register` |
| Yahoo `jbickel2@yahoo.de` | IMAP, keine Weiterleitung | `mail/inventar`; stündliches Register seit 27.10.2026 (`neuheiten-stunde`) |
| Owner-Eingang/Aufträge | **`data@bikolino.com`** (bevorzugt) oder `juergen.bickel+bikosoc@bikolino.com` (alt) | `mail-register` bzw. `mail-eingang` |
| Geschäftspost | `juergen.bickel@bikolino.com` | Register vom 17.10.2026; stündlich seit 27.10.2026 (`neuheiten-stunde`) |
| Rechnungseingang | `rechnung@bikolino.com` (eigenes Postfach, 644 Mails seit 2022) | stündlich seit 29.11.2026, Graph nur lesend, ab 22.11.2026, Register `mail-register/rechnung.jsonl`, Sekretariat-Quelle `rechnung` (`neuheiten/mail-lauf.ts`) |
| Privat Gmail | `biko1001@gmail.com` | IMAP nur lesend, nur Ordner `\\All` („Alle Nachrichten“, keine Label-Doppel), Gesendet (`\\Sent`) für Vorlauf-Suche; aktiv erst mit `GMAIL_USER`/`GMAIL_APP_PASSWORD` (Owner: `bash scripts/secret-setzen.sh`), vorher Status „nicht konfiguriert“ ohne Alarm |
| Eltern GMX | `klaus.bickel@gmx.de` / `waltraud.bickel@gmx.de` (ein Login, Owner verwaltet die Angelegenheiten seiner Eltern, 08.12.2026) | IMAP nur lesend, alle Ordner, Spam/Papierkorb nur zweites Netz; Quelle `gmx`, Vorgänge Mandant `familie` (nie Objekt, nie Buchhaltung, nie Owner-Summen); aktiv erst mit `GMX_USER`/`GMX_PASSWORD` (Owner: `bash scripts/gmx-einrichten.sh`) |

`juergen.bickel+proton@bikolino.com` **entfällt** — Weiterleitung gelöscht,
Ordner `Posteingang/Proton` am 18.10.2026 leer entfernt, die geplante
Outlook-Regel auf `+proton` ist hinfällig. Details: `docs/ARCHITECTURE.md` 9b und 9c.

**Meldungsdisziplin (2026-09-18):** Env-Flags `HEALTH_REPORT_MODE`, `WEEKLY_SUMMARY_ENABLED`, `MAIL_BOOKING_SCAN_ENABLED` in `~/.config/openclaw/env`. Details ARCHITECTURE §17.7.

**Regel /ccgo (E3, Owner-Entscheidung):**
/ccgo bestätigt einen wartenden Plan-Prompt NUR wenn: (a) der Plan zuvor über den Watcher
zugestellt wurde UND (b) Plan-Slug/Dateiname zum zuletzt zugestellten Plan passt. Ohne
zugestellten Plan oder bei Slug-Mismatch: kein Tastendruck, Telegram-Warnung.
Clear-context-Optionen werden **nie** gewählt. Slug-Match-Prüfung ist Code-Folgeauftrag (docs/TODO.md #1).

**Callback-Prefix-Registry (kanonisch, EINE Fassung):**
`icraft_`, `iscan_`, `isub_`, `segdel_`, `booking_`, `meeting_`, `bsync_`, `bweekly_`, `memdrop_`
Bei neuem Prefix: CALLBACK_PREFIXES (index.ts) + diese Tabelle aktualisieren.

**Advisory-Lock-Registry (kanonisch, EINE Fassung, verifiziert 2026-07-20):**
```
42  Withings-Sync         health/withings.ts
43  Banking-Abgleich      banking/sync-engine.ts (eigene Verbindung, seit 20.10.2026)
44  SharePoint-Sync       sharepoint/store.ts
46  Banking-Session       banking/store.ts (per userId+institutionId)
47  Oura-Sync             health/oura.ts
48  Memory-Sweep          memory/extract.ts
49  Snow-Lauf            scripts/snow-lauf.ts (Global Snow Monitor, seit 01.12.2026)
50  Hans-Dampf-Wissen    hans-dampf/wissen.ts (Einlesen/Embeddings hd_wissen, seit 15.12.2026)
```

**Telegram-Binding (assertBoundOwner):**
- DB-basiert via `workspace_telegram_bindings` (Migration 043)
- `assertBoundOwner(ctx)` ersetzt alle hardcodierten senderId-Checks
- `sendTelegramToRole('operativ'/'dev', ...)` — kein hardcodierter senderId
- Lockout-Fallback: **Break-Glass-Runbook** (Konsolenzugriff + Owner-Bestätigung + Audit +
  Nonce-Rotation) — KEINE normale Agenten-Option

**Deny-Hook (`~/.claude/hooks/deny-destructive.sh`):**
Fail-closed PreToolUse-Hook. Blockiert: `rm -r/-rf`, SQL DROP/TRUNCATE/DELETE ohne WHERE,
`git push --force`/`reset --hard`/`clean -f`, `git checkout .`/`restore .`, chmod/chown auf
Systempfade, `curl|sh`, Dateisystem-Formatierung, `dd`, Fork-Bomb — diese Regeln sind hart
und **nicht** über `/arm` umgehbar. Die Rote Zone aus `red-zone.conf` ist der zusätzliche,
armbare Layer; Muster dort ohne `(?i)` schreiben (der Hook vergleicht seit 2026-10-10 mit
`grep -qiE`).
Armed-Flag: `~/.armed-bikosoc` (one-shot). Hook-Versionierung: erledigt (siehe §4 C6).

**Schema-Migration-Namespace:**
Schema-Version ist **PER MODUL**, nicht global. Kollisionen bei V037 (Fleet+Instagram) und 043
(Memory+Telegram-Binding) sind bekannt und dokumentiert (docs/CHANGELOG.md). Manuelles psql
nur mit Runbook + Backup + Transaktion + Nachverifikation.

**Doku-Disziplin (GOV-001):**
- `docs/ARCHITECTURE.md` — führende Quelle für Architektur
- `docs/SHARED_PLATFORM.md` — geteilte Infra (VPS, Postgres, nginx)
- `docs/CHANGELOG.md` — Sprint-Historie + Feature-Narrative
- `docs/TODO.md` — offene Punkte + Folgeaufträge
- `docs/INFRA.md` — nginx-Routing-Detail, Datenpfade
- Doc-Cochange-Hook: `*.ts` ohne `*.md` im Commit → Warnung (GOV-001)
- Evidence-Bundle: `docs/workpackages/YYYY-MM-DD-<name>.md` nach größeren Arbeitspaketen
- Regelquelle: `governance/AUDIT-CHECKLIST.md`

**Trading Safety:**
- **Pausiert seit 29.11.2026 (Owner-Entscheidung):** Schalter `TRADING_PAUSIERT=true` in `~/.config/openclaw/env`, Dienste `openclaw-trading`/`ibgateway` gestoppt und deaktiviert, Reiter ausgeblendet, Trading aus Briefing, Wochenbericht, Prüfungen und Smoke. Nicht eigenmächtig wieder anschalten; Wiederanlauf nur auf Owner-Auftrag (SYSTEMHANDBUCH Kap. 6).
- Paper Trading Account: DUP514636 — kein echtes Geld
- Live Trading nur nach expliziter schriftlicher Freigabe durch Operator
- Kill-Switch (/tradekill) hat immer höchste Priorität

**Engineering Principles:**
- Minimale, inkrementelle Änderungen — keine unrelated Refactors
- Ein logischer Schritt pro Auftrag
- Production-grade Code — keine Platzhalter, kein Pseudo-Code
- Explizites Error-Handling, keine hidden Side Effects
- Bestehende Architektur erhalten — neue Patterns nur wenn klar begründet

**Debugging:**
- Hypothesen nach Wahrscheinlichkeit geordnet
- Konkrete Check-Befehle, Schritt für Schritt einengen
- Keine voreiligen Schlüsse

**Push Back wenn:**
- Unnötige Komplexität eingeführt würde
- Eine einfachere Lösung existiert
- Widerspruch zu bestehenden Architektur-Entscheidungen

---

## §9 Betriebsstatus

Kein Status in dieser Datei. Aktueller Stand: die jüngste Übergabe `docs/projekt/cc-Uebergabe-<datum>.md` (§0),
Dienste und Läufe `docs/SYSTEMHANDBUCH.md` Kapitel 3 und 6, offene Punkte `docs/TODO.md`,
Historie `docs/CHANGELOG.md`. Der frühere Stand vom 04.09.2026 (OpenClaw-Upgrade auf 2026.9.1,
Hook-Stage `before_prompt_build`, Capability-Consent) steht in `docs/ARCHITECTURE.md` §17.8.
