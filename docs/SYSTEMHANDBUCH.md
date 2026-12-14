# Systemhandbuch bikosoc / OpenClaw – v1 (Stand 13.12.2026)

**Für wen:** Owner (Herr Bickel) und jeden Dritten, der das System verstehen, betreiben oder weiterentwickeln soll – ohne Vorkenntnis des Codes.
**Grundlage:** Faktenreport `report-systemhandbuch-fakten-20261128.md` (cc, nur lesend aus dem laufenden System erhoben), Projektdokumente, Owner-Entscheidungen bis 28.11.2026.
**Aufbau:** nach C4-Modell (Kontext → Bausteine) und arc42 in acht Kapiteln. Was nur in Dokumenten steht, aber im Betrieb nicht geprüft wurde, ist mit *(nicht verifiziert)* markiert.
**Pflegeregel:** Jede Architekturänderung durch cc aktualisiert dieses Handbuch und die Schaubilder im selben Commit (Doku-Gate neben dem Test-Gate C7). Schaubilder sind Mermaid-Text, damit sie versioniert werden.

---

## 1. Zweck und Grenzen

bikosoc ist das persönliche Management- und Vorbereitungssystem des Owners: Es liest Postfächer, Ablagen, Banken und Kalender, erkennt daraus Vorgänge und Fristen, bereitet Entscheidungen vor und meldet sie knapp per Telegram und im Dashboard. Ausführende Arbeit (Code, Auswertungen, Ablage, Entwürfe) erledigt **cc** (Claude Code auf dem VPS) auf Auftrag; Konzept, Bewertung und Owner-Texte liefert der **Claude-Chat**; der **Owner** entscheidet mit Freigabewörtern.

Was bikosoc **nicht** ist: keine Buchführung (die bleibt in DATEV bei Doris/Steuerberater), kein Mailversender (Mails sendet nur der Owner), kein Löschwerkzeug.

Zwei Stränge laufen auf demselben Server, aber getrennt: **bikosoc/OpenClaw** (dieses Handbuch) und **HDCC** (Instagram-Content, eigene Datenbank, eigene Bots; hier nur am Rand).

---

## 2. Kontext – wer spricht mit wem (C4 Ebene 1)

```mermaid
flowchart TB
  owner(["Owner – Herr Bickel"])
  steuer(["Doris / Steuerberater<br/>DATEV (nur indirekt)"])
  subgraph vps["Hetzner-VPS app.bikobickel.de"]
    bikosoc["bikosoc / OpenClaw<br/>Gateway, Stundenläufe, Dashboard"]
    hdcc["HDCC (getrennt)"]
  end
  cc["cc – Claude Code<br/>tmux-Sitzungen auf dem VPS"]
  chat["Claude-Chat (bikosoc, NK, Design, ADMIN)"]
  tg["Telegram-Bot Hans_Dampf<br/>Rollen operativ + dev"]
  dash["Dashboard"]
  dbx["Dropbox<br/>/Apps/bikosoc-reports, /Austausch"]
  m365["Microsoft 365<br/>Postfächer, Kalender, SharePoint, OneDrive"]
  yahoo["Yahoo (IMAP, lesen)"]
  gmail["Gmail biko1001@ (IMAP, lesen; aktiv nach Einrichtung)"]
  gmx["GMX Eltern klaus./waltraud.bickel@ (IMAP, lesen; aktiv nach Einrichtung)"]
  proton["Proton → Weiterleitung an data@"]
  banken["Banken: KSK, Volksbank (FinTS)"]
  ki["KI: OpenAI/Codex, Anthropic"]
  imac["iMac: iCloud-rsync stündlich"]
  storage["Hetzner Storage Box (Borg)"]
  gh["GitHub (private Repos)"]
  owner <-->|Befehle, Freigaben, Briefing| tg
  owner -->|Vollfassung| dash
  owner -->|Aufträge, Freigabewörter| chat
  chat -->|Auftrag *.txt| dbx
  dbx -->|Inbox, Reisen, Dokumente| bikosoc
  bikosoc -->|Reports, Register| dbx
  bikosoc <--> tg
  bikosoc --> dash
  bikosoc -->|lesen; Kalender schreiben; Mail verschieben| m365
  bikosoc -->|lesen| yahoo
  bikosoc -.->|lesen| gmail
  bikosoc -.->|lesen| gmx
  proton -.-> m365
  bikosoc -->|Umsätze lesen| banken
  bikosoc --> ki
  bikosoc -->|tmux send-keys| cc
  cc -->|Reports| bikosoc
  imac --> bikosoc
  bikosoc -->|Sicherung| storage
  cc -->|Commits; grüne Pushes selbst, rote nach /arm| gh
  steuer -.->|Mail / Austausch| m365
```

**Rollen.** Owner = Entscheider (Freigabewörter, `/arm`, Push). Claude-Chat = Konzept, Bewertung der Reports, Owner-Texte; vier Chats mit festen Zuständigkeiten (bikosoc, NK, Design, ADMIN). cc = Bau, Betrieb, Reports; läuft dauerhaft in tmux; pusht grüne Commits nach Auftragsende selbst, rote erst nach `/arm` (ab 01.12.2026). Hans_Dampf = Telegram-Gesicht des Systems (Briefing, Dringend, Knöpfe). Ab 28.11. zusätzlich Absender „Hans Dampf – Agent von Jürgen Bickel“ (bis 29.11. „Assistenz“) für Routine-Mails (Kapitel 7).

---

## 3. Bausteine auf dem VPS (C4 Ebene 2)

```mermaid
flowchart LR
  subgraph vps["Hetzner-VPS (Ubuntu, Systemzeit UTC)"]
    nginx["nginx :443"]
    subgraph gw["openclaw-gateway (Node) :18789"]
      ea["executive-agent – Telegram-Befehle, interne API"]
      takt["Taktgeber: Briefing (Ortszeit), Montagsabgleich Mo 13:00,<br/>Report-Ablage 03:00, Tagesprüfung 08:00, Health-Sync, Mail-Scanner"]
      rw["Report-Watcher – beobachtet ~/bikosoc-spec"]
    end
    dashc["openclaw-dashboard (Node) :18800"]
    fints["openclaw-banking-fints (Python) :18794"]
    pdf["openclaw-pdf-worker"]
    trade["openclaw-trading :18793 + ibgateway :7497<br/>(pausiert seit 29.11.2026)"]
    subgraph timer["systemd-Timer (Bun, direkt aus der Arbeitskopie)"]
      pin["prompt-inbox / dropbox-inbox alle 10 s"]
      neu["neuheiten-stunde :07 – Sekretariat, Register"]
      vor["neuheiten-vorbriefing (15 min vor Briefing)"]
      sonst["mail-eingang, mail-register 5 min · reise-import 10 min<br/>sharepoint-sync 02:40 UTC · docs-mirror 04:30 · banking-wochencheck Mo 13:45 · nk-obligations<br/>snow-lauf 05:15/17:15 (Global Snow Monitor)"]
      bak["openclaw-backup daily/weekly/monthly"]
    end
    subgraph docker["Docker (n8n-docker)"]
      pg[("Postgres 16 :5432<br/>openclaw_core = bikosoc-DB, n8n, hdcc_core")]
      n8n["n8n (0 aktive Workflows)"]
    end
    files[("Dateien: artifacts/personal (JSON),<br/>~/bikosoc-spec, ~/inbox, ~/icloud-spiegel")]
    tmux["tmux: bikosoc, admin, design, HDCC – cc dauerhaft"]
  end
  nginx --> dashc
  nginx --> ea
  dashc --> pg
  ea --> pg
  takt --> fints
  pdf --> pg
  pin --> tmux
  tmux --> files
  rw --> files
  neu --> files
  neu --> pg
  neu -->|/api/internal/notify| ea
  bak --> pg
  bak --> files
```

### 3.1 Dauerdienste (systemd-User-Units von `biko`)

| Dienst | Zweck | Technik | Port |
|---|---|---|---|
| `openclaw-gateway` | Kern: Telegram-Bot, alle internen Taktgeber, interne API, Report-Watcher | OpenClaw v2026.9.1 + Erweiterung `executive-agent` (Node) | 18789, 18790 |
| `openclaw-dashboard` | Web-Dashboard (Vollfassung Briefing, Status, Freigaben, Uploads) | `executive-dashboard` (Node) | 18800 |
| `openclaw-banking-fints` | FinTS-Sidecar für KSK/Volksbank (Salden, Umsätze, TAN) | Python/uvicorn | 18794 |
| `openclaw-pdf-worker` | NK-Abrechnungen HTML→PDF | Node/Playwright | – |
| `openclaw-trading` + `ibgateway` | Trading-Agent (Paper) mit Interactive Brokers – **pausiert seit 29.11.2026**, Dienste gestoppt und deaktiviert (Kapitel 6, „Trading pausiert“) | Node, Java/IBC | 18793, 7497 |
| Postgres (Docker `n8n-docker-postgres-1`) | bikosoc-DB `openclaw_core` (72 Tabellen) – **im Container des n8n-Stacks** | postgres:16 | 5432 |
| nginx | TLS, `app.bikobickel.de` → Dashboard, API, n8n | – | 443 |

Befehle: `systemctl --user status|restart <dienst>`, Logs `journalctl --user -u <dienst> -n 100`.

### 3.2 Zeitgesteuerte Läufe (Auswahl, vollständig im Faktenreport §3)

| Lauf | Wann | Was |
|---|---|---|
| prompt-inbox, dropbox-inbox | alle 10 s | Aufträge aus Dropbox-Inbox holen und an cc in tmux zustellen, Quittung schreiben |
| neuheiten-stunde | stündlich :07 | Postfächer (juergen.bickel@, data@, hans.dampf@, rechnung@, Yahoo, Gmail, GMX Eltern) + Ablagen lesen, KI-Bewertung (Sekretariat), Vorgänge, Fristenabgleich; stumm außer „Dringend“ |
| neuheiten-vorbriefing | 15 min vor jedem Briefing (Ortszeit) | Vorlauf-Suche inkl. Gesendet (juergen.bickel@, data@, Yahoo, Gmail, GMX Eltern) und aller Yahoo-Ordner → Zuordnungsfragen |
| Morgen-/Abendbriefing (Gateway) | 07:00 / 21:00 **Ortszeit des Aufenthaltsorts** (aus Reiseflügen) | Kurzfassung Telegram, Vollfassung Dashboard |
| Montagsabgleich (Gateway) | Mo 13:00 Berlin | FinTS KSK; Volksbank nur Erinnerung „Bank verbinden“ |
| banking-wochencheck | Mo 13:45 Berlin | lesender Wochenreport |
| snow-lauf | 05:15 und 17:15 Berlin | Global Snow Monitor: Wetter-/Schneedaten weltweit (Open-Meteo, SNOTEL, SLF, JMA, Lawinendienste, NOAA ENSO), Bewertung, Powder Alerts (eigene Nachricht, max. 2/Tag), Snow Briefing Mo/Do → Zeile im Morgenbriefing; Tabellen `snow_*`, Doku `docs/snow-monitor.md` |
| Report-Ablage (Gateway) | täglich 03:00 Berlin | Dropbox-Reports > 7 Tage → `ALTE REPORTS/` |
| sharepoint-sync | 02:40 UTC | SharePoint/OneDrive-Index aktualisieren |
| openclaw-backup | 03:00 UTC tägl. / So 03:30 / 1. 04:00 | Borg → Storage Box |
| docs-mirror | 04:30 Berlin | Repo-Doku nach Dropbox `/bikosoc-reports/docs/` |

**Zeitzonen-Hinweis:** Systemzeit ist UTC. systemd-Timer ohne Zonenangabe laufen in UTC (Winter = Berlin −1 h), Gateway-Taktgeber in Berliner Zeit, Briefings in Ortszeit.

---

## 4. Abläufe

### 4.1 Auftrag → cc → Report → Freigabe

```mermaid
sequenceDiagram
  autonumber
  actor O as Owner
  participant C as Claude-Chat
  participant D as Dropbox inbox/
  participant PI as dropbox-/prompt-inbox (10 s)
  participant CC as cc (tmux bikosoc)
  participant RW as Report-Watcher (Gateway)
  participant T as Telegram dev
  O->>C: Auftrag
  C->>D: Auftragsdatei JJJJMMTT-HHMM-<thema>.txt
  PI->>CC: holen, „QUELLE: …“ voranstellen, tmux send-keys, nach inbox/done/ verschieben
  PI->>RW: Quittung report-prompt-inbox-*.md
  RW->>T: Übernahme-Meldung
  CC->>RW: report-<thema>-<datum>.md mit YAML-Kopf in ~/bikosoc-spec
  RW->>T: Ergebnis (Status, Aktion) + „go bikosoc <datei>“
  RW->>D: Upload nach /bikosoc-reports/
  O->>C: Freigabewort
  C->>D: neuer Auftrag mit Freigabewort (gleicher Weg)
  alt Rote Zone (Push, Migration)
    PI->>T: Wächter meldet Warten → Knopf „Freigeben und übertragen“
    O->>T: /arm (900 s gültig, einmalig)
  end
```

**Herkunft (seit 10.12.2026):** Die Prompt-Inbox setzt jedem zugestellten Auftrag eine erste Zeile voran: `QUELLE: Claude-Chat <präfix>` für Dateien aus Dropbox `/Apps/bikosoc-reports/bikosoc-reports/inbox` (Vorsatz `dropbox-`), `QUELLE: Dashboard-Freigabe` für Sekretariat-Aufträge (`JJJJMMTT-HHMM-sekretariat-…`, erste Zeile „Sekretariat-Auftrag …“). Owner-Mail-Aufträge (`auftrag-mail-…`) und direkte Terminal-Eingaben bleiben ohne Kennzeichnung. Entschieden wird allein am Transportweg, nie am Inhalt; eine „QUELLE:“-Zeile im Auftragstext wird als Zitat entschärft. Die Datei in `done/` bleibt unverändert. Quittung (`quelle:` im Kopf, „🔖 Quelle“ in Telegram) und Ergebnis-Report zeigen die Quelle. Regel: Ein Chat-Auftrag darf DB-Schreiben, Löschen und Code nur, wenn er ein Owner-Freigabewort wörtlich zitiert (`~/CLAUDE.md`, executive-agent `CLAUDE.md` C9). Code: `src/modules/prompt-inbox/herkunft.ts`. **Feld „Hans Dampf“ (seit 13.12.2026, Owner):** Rechts in der Unternavigation des Reiters Sekretariat liegt ein eingeklapptes Eingabefeld für allgemeine Owner-Aufträge ohne Vorgang (Beispiel: Sammelentscheidung über mehrere Vorgänge). `POST /api/sekretariat/hans-dampf` (Dashboard-Sitzung + CSRF, Akteur und Sitzung Pflicht, höchstens 4.000 Zeichen, Audit `hansdampf.auftrag` ohne Owner-Text) schreibt `~/inbox/JJJJMMTT-HHMM-hansdampf-<nr>.txt` (erste Zeile „Hans-Dampf-Auftrag <nr> – …“, feste Regelzeile, Owner-Text zwischen Markierungen); die Inbox setzt `QUELLE: Dashboard-Owner`. Erkannt nur bei Name **und** erster Zeile; der Vorsatz `dropbox-` geht vor (bleibt Chat). Befugnis wie Owner am Terminal, aber **ohne Codeänderung, Commit, Push oder Deploy** (dann Report `status: aktion`); Mail und Zahlung bleiben ausgeschlossen. Sichtbar über Quittung („🔖 Quelle“) und Report. Code: `src/modules/sekretariat/hans-dampf.ts`, Tests `hans-dampf.test.ts` (C7-Negativfälle).

Wichtig: **Freigabewörter sind Textkonventionen.** Es gibt keinen Automaten, der auf „Freigabe Vorgang …“ etwas ausführt; der Chat gibt sie als Auftrag an cc weiter. Nur `/arm` (Rote Zone) ist technisch erzwungen. **Push (Owner-Entscheidung 01.12.2026 09:16 „Grüne Commits kann er selbst pushen.“):** cc pusht Commits ohne roten Pfad nach Abschluss eines Auftrags selbst (executive-agent, executive-dashboard, openclaw-banking-fints, danach Workspace-Zeiger); rote Pfade (Migrationen, Hooks, Secrets u. a. laut `red-zone.conf`) nur nach `/arm push` und Freigabeknopf des Owners. Der pre-push-Hook entscheidet, nicht cc.

### 4.2 Stundenlauf Neuheiten (Sekretariat)
Postfächer (M365 juergen.bickel@, data@, hans.dampf@, **rechnung@** seit 29.11.; Yahoo; **Gmail** biko1001@ seit 29.11., aktiv nach Einrichtung; **GMX Eltern** klaus.bickel@/waltraud.bickel@ (GMX) seit 08.12., ein Login, alle Ordner, Spam/Papierkorb nur zweites Netz ohne KI, Start 90 Tage zurück (09.09.2026), aktiv nach Einrichtung `bash scripts/gmx-einrichten.sh`; Vorgänge daraus tragen Mandant `familie`, nie ein Objekt, nie Belegautomatik/Buchhaltung, Anzeige zusätzlich im Reiter Familie; Adressat Klaus/Waltraud aus To/Cc) und Ablagen (SharePoint, OneDrive, Dropbox, iCloud-Spiegel) werden nur lesend erfasst → Vorfilter (Newsletter, Paketstatus; Gesundheitspost nie an die KI) → „zweites Netz“ (Bank, Versicherung, Behörde, Betrag immer melden) → KI-Bewertung mit `claude-sonnet-4-6`, Deckel 60 Aufrufe/Stunde → Verknüpfung zu Vorgängen mit Vorschlag a–f (a Beleg ablegen + Buchung, b Fakten, c Antwortentwurf, d Frist, e Reklamation, f Kenntnis — Reihenfolge wie `schema.ts` `VORSCHLAG_TEXT`; bis 14.12.2026 stand hier b/c/d vertauscht) → Akte in Postgres (`sek_vorgaenge`, `sek_elemente`, seit 03.12.2026; `sekretariat/speicher.ts`, die JSON-Dateien unter `artifacts/personal/sekretariat/` sind nur noch Lese-Abbild, nach jedem Schreiben neu erzeugt; vor der Übernahme oder mit `SEKRETARIAT_SPEICHER=json` gilt der Dateispeicher; Änderungen aus dem Dashboard werden beim Sichern feldweise zusammengeführt, nicht überschrieben) → Report nach Dropbox; Telegram nur „⚠️ Dringend“ — seit der Telegram-Diät (29.11.2026) nur bei Frist ≤ 3 Tage oder Betrag ≥ 5.000 € **mit** Frist, je Vorgang **genau einmal** (Merker `sekretariat/dringend-gemeldet.json`; erneut nur bei neuer, näherer Frist); Beträge > 100.000 € aus der Extraktion gelten als unplausibel (kein Dringend, Zuordnungsfrage „Betrag prüfen“). Die Vorschläge erscheinen gesammelt als „Zuordnungsfragen“ im Briefing.

**Modell und Nummernabgleich (seit 09.12.2026, Owner „ja, umstellen und erledigte Vorgänge mit gleicher Nummer einbauen“):** Das Sekretariat nutzt `SEK_MODELL` = `claude-sonnet-5-5` (`sekretariat/ki.ts`, 8000 Tokens, Preise 2/10 $ je Mio., Cache 0,10/2,50 $); Vergleichstest an 61 Mails: Zuordnung gleich, Objekt besser, 20 % billiger, halbe Antwortzeit (Report `report-sekretariat-modelltest-sonnet55-20261209-2000.md`). Reise-Anreicherung und Trading behalten `ANTHROPIC_MODEL`. Vor jeder Bewertung sucht `kandidatenNachNummer` (`sekretariat/nummern.ts`) erledigte/ruhende Vorgänge der letzten 365 Tage, deren Belege eine Nummer der neuen Post tragen (KI-Nummern und Titel der alten Belege, ≥ 5 Ziffern), und gibt bis zu 5 davon in der Nutzernachricht mit; wählt die KI einen, öffnet er sich wieder.

**Firmennamen und Nebenkosten-Themen (seit 09.12.2026):** Firmen, die der Absender-Abgleich (`bezug.ts` `erkenne`) unter der Domain anlegt, benennt `sekretariat/firmennamen.ts` im Stundenlauf direkt danach (KI, höchstens 20 je Lauf): Name der Firma oder Zusammenführen mit einer bestehenden (die Domain bleibt Kennung und Merkmal). Stammdaten nie; ein echter Name ist nie ein Domain-Titel und wird darum nicht überschrieben. Erstlauf: 106 benannt, 11 zusammengeführt. Je Objekt gibt es ein Thema „Nebenkosten <Objekt>“ über alle Jahre (`NK_MUSTER`, `nebenkostenThema`); NK-Jahresthemen der KI entfallen, bestehende wurden zusammengeführt.

**Zahlungslauf (seit 09.12.2026, Owner „Zahlungslauf bauen“, Plan `~/.claude/plans/plan-zahlungslauf-20261209.md`):** `sekretariat/zahlungslauf.ts`. Im Stundenlauf nach dem Zahlungsabgleich liest `zahlungsplaeneAktualisieren` je offenem Vorgang ohne zugeordnete Zahlung die Zahlungsangabe aus dem nächsten Schritt (Feld `zahlungsplan`: Art überweisen/lastschrift/karte/erstattung/keine, Betrag, Empfänger, Fälligkeit, Konto-Endziffern, Zweck, `sicher`, `hash` = Stand des Schritts) — nur bei Zahlwort, nur bei geändertem Schritt, höchstens 30 KI-Aufrufe je Lauf (`SEK_MODELL`). Ein Betrag gilt nur, wenn er wörtlich in Schritt oder Belegbeträgen steht; Gesundheitsvorgänge gehen nie an das Modell (`gesundheitsVorgang`, strenger als `gesundheitImText`) und erscheinen als „unklar“. Liste `GET /api/sekretariat/zahlungen` (Blöcke überweisen, unklar, abgebucht, Eingang; Summe je Konto gegen `banking_accounts.current_balance`), Dashboard Sekretariat → „Zahlungen“ (`&ansicht=zahlungen`), Morgenbriefing-Zeile „💶 Zahlungen …“ montags (Woche = fällig ≤ heute + 7) und sonst nur bei fälligen/überfälligen Überweisungen. Nur lesend: legt keine Zahlung an (C3). „keine“ des Modells fällt aus der Liste; offene, aber unklare Zahlungen meldet das Modell als „überweisen“ mit `sicher=false` (Block „unklar“). `ANWEISUNG_FASSUNG` steckt im Hash — Erhöhen liest alle Vorgänge neu. **Reiter „Liquidität“ (seit 13.12.2026, Owner):** `?tab=liquiditaet` (`executive-dashboard/public/js/liquiditaet.js`), dieselbe Liste: Überweisungen, Abbuchungen und unklare Überweisungen mit Betrag, Zeitraum „fällig + 14 Tage“ oder „alle“, Spalten sortierbar, je Konto gruppiert mit Summe gegen Kontostand. Fehlt das Konto im Schritt, setzt `bildeListe` das Konto der letzten Zahlung an denselben Empfänger (`vermuteKonto`, 18 Monate, ohne Karten/Darlehen) — **nur von einem Konto des Inhabers, dem das Objekt gehört** (`properties.legal_owner`/`owner`, „privat“ = Owner; N24 = La Perla GmbH), Kennzeichen `kontoVermutet`; ohne Treffer „Konto offen“.

**Jeder Zustand hat einen Ausgang (seit 10.12.2026, Owner-Freigabe Punkt 1; Befund SWISS YV6ZJL ruhte „bis die Kartenabrechnung da ist“, der Import wurde nicht bemerkt):** „Ruhen lassen“ nur mit Bedingung (Freitext) und Wiedervorlagedatum (`sekretariat/ruhen.ts`, Pflicht in `akte.ereignis` und `vorgaenge-bereinigen.ts`; Dashboard fragt beides ab). Aus der Bedingung werden Betrag und Stichworte fest gelesen (keine KI). Der Stundenlauf prüft nach Belegautomatik und Zahlungsabgleich jeden ruhenden Vorgang mit Bedingung (`ruhendePruefen`): neuer Umsatz (alle Konten inkl. Karte, Betrag ±2 % und Stichwort) oder neue Post (Stichwort, ggf. Betrag) → wieder offen mit Hinweis (`geweckt`, Verlauf Akteur `zustandsregel`); am Wiedervorlagedatum spätestens offen. „Freigegeben“: neue Post zum Vorgang (`lauf.ts`, außer eigene Ablage) oder neue Zahlung/Buchung (`zahlungsabgleich.anwenden`) → wieder offen; der laufende cc-Auftrag sperrt eine zweite Freigabe weiter. Ruhende Vorgänge ohne Bedingung (Altbestand) bleiben unverändert und werden gezählt.

**Jede Geldbewegung gehört zu einem Vorgang (seit 10.12.2026, Owner-Freigabe Punkt 2; Anlass ESt Q4 52.578 €, it business 1.961,12 €):** `sekretariat/bewegungen.ts` listet Bewegungen über 100 € der letzten 30 Tage (aktive Konten, ohne Dubletten, ohne Familie), die keinem Vorgang (`zahlung.umsatz`), keinem bestätigten Buchungsvorschlag und keiner Miete (`rent_payment_links`) zugeordnet sind. Feste Regeln „ohne Vorgang“, gezählt statt still weggelassen: Kartenausgleich (`transaction_code` KARTENABRECHNUNG/UEBERTRAG, Kartenkonto …3125; seit 14.12.2026 auch die Volksbank-Kartenlastschriften je Karte über ihre Ende-zu-Ende-Referenz, `KARTEN_LASTSCHRIFT`: Visa …6047 und Mastercard …7303 von Volksbank …0001, Visa …6411 von VR-Giro …0028, samt Gegenbuchung „Abrechnung vom … Visa/MC Hauptkarte“ auf dem Kartenkonto — Owner 14.12.2026 11:50, aus den Bankumsätzen belegt; die Abrechnung einer nicht importierten Karte bleibt offen) und Umbuchungen zwischen eigenen Konten — beides keine Ausgabe. Dashboard Sekretariat → Zahlungen → „Bewegungen ohne Vorgang“ (`GET /api/sekretariat/bewegungen`): je Zeile „Vorgang…“ (setzt `zahlung` am Vorgang) oder „Ohne Vorgang…“ mit Grund (`POST /api/sekretariat/bewegungen/:id/zuordnen`, Datei `artifacts/personal/sekretariat/ohne-vorgang.json`, Audit). Kein Telegram (Diät); Zahl in den Wochenkennzahlen.

**Zahlungsquellen: angebunden oder als Lücke sichtbar (seit 10.12.2026, Owner-Freigabe Punkt 3 mit Vertiefung):** Register `banking/quellen.ts`: Volksbank und Kreissparkasse automatisch (FinTS), Mastercard …3125 dauerhaft manuell, PayPal, Revolut, Amazon manuell — je Quelle letzter Import, abgedeckt bis, Status (aktuell, fällig, Lücke, veraltet, Format offen). Dashboard Sekretariat → Zahlungen → „Zahlungsquellen“ mit Anleitung (`GET /api/banking/quellen`). **Bankordner-Lauf** im Stundenlauf (vor dem Zahlungsabgleich): neue CSV in Dropbox `/Austausch/privat/Bank/` → Quelle am Dateikopf (Karte …3125 `kreditkarte-import.ts`, PayPal-Aktivitätenbericht und Revolut-Kontoauszug `fremd-csv.ts` → `konto-import.ts`, Konten `PAYPAL-1`/`REVOLUT-GIRO-1` ohne FinTS, Inhaber offen) → duplikatsicher je Umsatz (Karte: Schlüssel mit laufender Nummer — 4× FIVE HOTEL Dubai bleiben 4 Umsätze; PayPal: Transaktionscode; Revolut: Beginn+Text+Betrag+laufende Nummer). Original wird nie gelöscht/verschoben; Journal `artifacts/personal/banking-quellen/importe.json` (Datei, Größe, Änderungsdatum, SHA-256, Status). Ausgleich ist keine Ausgabe (Code UEBERTRAG): PayPal-Bankgutschrift/Abbuchung, Revolut-Einzahlung; die Bankseite „Revolut …“ zählt im abgedeckten Zeitraum als Wallet-Ausgleich. **PayPal-Kernregel (Owner 10.12.2026):** PayPal hat kein Guthaben – gezählt wird die Bank-/Kartenlastschrift „PayPal Europe …“, die PayPal-Zeilen nie (`SPIEGEL_KONTEN`). `banking/paypal-abgleich.ts` verknüpft stündlich (nach dem Bankordner) jede PayPal-Gutschrift/Abbuchung mit der Lastschrift (gleicher Betrag, Bank 0–6 Tage später, eindeutig) in `raw_payload.bank_umsatz` der PayPal-Zeile; die Bewegungsliste zeigt die Bankzeile dann als „PayPal: <Händler>“ mit Rechnungsnummer und PayPal-Code (Fremdwährung über die EUR-Umrechnungszeile). PayPal-Fremdwährung nur über die EUR-Seite der Umrechnung (Name der Zahlung übernommen). Unbekanntes Format: Vermerk, kein Raten; Summenbericht (Saldenabgleich) „kein Umsatz“. **14-Tage-Aufforderung:** manuelle Quelle fällig 14 Tage nach letzter Lieferung (nie geliefert: ab 11.12.2026) → Zeile „🏦 Umsätze liefern …“ im Morgenbriefing am Fälligkeitstag, dann montags; kein eigenes Telegram. PayPal und Revolut sind Privatkonten und dauerhaft manuelle Quellen (Owner-Entscheidung 10.12.2026 „PayPal: Privatkonto behalten“; PayPal-API-Vorbereitung gestrichen, Revolut ohne Aggregator).

**Privatausgaben und Burn Rate (seit 11.12.2026, Owner-Freigabe 10.12.2026 23:20, Entscheidung „Runde-3-Kategorien behalten“):** `sekretariat/privatausgaben.ts` ordnet die Umsätze eines Jahres fest nach Händler ein — Regelwerk Runde 3 (20.10.2026, 83 Regeln + 1 Gesundheitsregel als C5-Schutz) in `artifacts/personal/privatausgaben/regelwerk.json`, erste passende Regel gewinnt, keine KI. Basis `konten` in derselben Datei: Runde-3-Konten (Mietkonto, La Perla Giro, VR-Giro …0028, Visa …6047, Mastercard …7303) + Mastercard …3125 + Revolut. Zählregeln: Kartenausgleich/Übertrag (Code KARTENABRECHNUNG/UEBERTRAG) und Gegen-IBAN eines eigenen Kontos zählen nicht; Revolut-Aufladung = Kapitalbewegung; PayPal zählt auf der Bankseite, die verknüpfte PayPal-Zeile reichert nur den Händler an; Gutschrift mit Händlerregel mindert die Kategorie (Erstattung), ohne Regel ist sie Zufluss. Burn Rate = Art „privat“, Investitionen getrennt. Owner-Korrektur im Dashboard (Sekretariat → Privatausgaben → Unbekannte Händler, nur bestehende Kategorien) schreibt `korrekturen.json` und geht jeder Regel vor (Audit `privatausgaben.regel`). `GET /api/sekretariat/privatausgaben?jahr=`, `POST /api/sekretariat/privatausgaben/regel`. Montags eine Zeile „💶 Privat: Vormonat · Monat bisher · Jahr (unklar %)“ im Morgenbriefing, keine eigene Meldung. Gesundheit nur als Summe.

**Pflichtdaten vor „Freigeben“ (seit 10.12.2026, Owner-Freigabe Punkt 4):** Für Vorgänge mit Geldbezug (Vorschlag a oder Zahlungsplan mit Zahlungsart) prüft `sekretariat/pflichtdaten.ts` Betrag (Zahlungsplan, Bankumsatz oder Betrag in der Post), Gegenkonto/Quelle (zugeordneter Umsatz, genanntes Konto, bei Überweisung der Empfänger) und Beleg (Dokument oder Mail mit Betrag). Fehlt etwas, nennt die Vorschau den Grund und der Body trägt `pflicht_fehlt` (vom Freigabe-Token gebunden); das Dashboard gibt „Trotzdem freigeben“ erst nach dem Häkchen „Ich gebe trotz fehlender Angaben frei“ frei. `akte.freigeben` prüft erneut (409 `PFLICHTDATEN_FEHLEN`) und vermerkt die Bestätigung in Verlauf und Audit. Warnen statt hart sperren, damit Belege ohne gelesenen Betrag nicht liegen bleiben.

**Eigene Artefakte ohne Vermerk (seit 10.12.2026, Owner-Freigabe Punkt 5; Anlass: 13 Vorgänge aus den NK-Versanddateien vom 29./30.11.):** Neben dem Vermerk (`eigene-ablage.ts`) erkennt der Stundenlauf vor Vorfilter und KI fest (`sekretariat/eigene-artefakte.ts`): (1) Dokument in Dropbox `/Austausch/`, dessen Dateiname wörtlich in einem cc-Report der letzten 14 Tage steht (Name mit Ziffer oder ab 20 Zeichen); (2) Mail oder Dokument mit erster Zeile `QUELLE: …` (Auftrag, C9). Treffer: Element „abgelegt“, Vorfilter „eigenes Artefakt“, Grund in `nicht-relevant.jsonl`, kein Vorgang. Reports, Auftragsdateien und Bankexporte (`.md`, `.txt`, `.csv`) liest der Dokumentenlauf ohnehin nicht; der App-Ordner `/Apps/bikosoc-reports/` ist ausgeschlossen.

**Eigene Ablagen sind keine neue Post (seit 10.12.2026, Owner-Auftrag; Befund 09.12.2026: 49 Belege, die cc selbst in den Monatsstapel gelegt hatte, las der Stundenlauf als neu – 9 neue Vorgänge, 4 erledigte wieder geöffnet):** Wer ablegt, vermerkt die Datei in `artifacts/personal/doc-register/eigene-ablagen.jsonl` (nur anhängen) mit Datei-ID und Inhalts-Hash in der Form des Dokumenten-Registers (SharePoint/OneDrive quickXorHash, Dropbox content_hash; `doc-register/eigene-ablage.ts`). Schreiber: Belegautomatik (`ablegen`) und `scripts/eigene-ablage.ts` (cc: hochladen ohne Überschreiben + vermerken, `--vermerken` für schon abgelegte Dateien, `--probe`). Der Stundenlauf prüft jedes Dokument vor Vorfilter und KI (`findeEigeneAblage`, nur ID oder Hash, nie Name – SharePoint benennt im Monatsstapel um): Treffer → Element `abgelegt` (Vorfilter „eigene Ablage“), dem vermerkten Vorgang zugeordnet, ohne Statuswechsel, ohne KI. Vermerke gelten dauerhaft (seit 14.12.2026, Umbau Stufe 4; bis dahin 60 Tage). Regel: cc legt nur über das Skript ab (`CLAUDE.md`, `PROJECT_OVERLAY.md`); eine Ablage daran vorbei bleibt unerkannt.

**Sortierung der Vorgangsliste (seit 09.12.2026):** `sortierung=alt|neu` nach Anlagedatum (Auswahl im Reiter, gemerkt im Browser), ohne Angabe Dringlichkeit.

**„Ergebnis prüfen“ mit Folgeschritt (seit 09.12.2026):** Ein Schritt im Zustand `pruefen` sperrt nur denselben nächsten Schritt. Schreibt cc einen neuen nächsten Schritt in die Akte, legt `stelleSchritteSicher` dafür eine Freigabe an; deren Freigabe setzt das vorige Prüfen auf `erledigt` (Vermerk „Ergebnis geprüft“). Eine Anweisung im Dashboard legt auch bei „Ergebnis prüfen“ einen Freigabeschritt an (`akte.ts` `ereignis`). Das cc-Ergebnis (`rueckmeldung.ts`) setzt den Vorgang von `freigegeben` zurück auf `offen`; vorher blieb er „freigegeben“ und bekam nie einen Folgeschritt.

**Aktenprüfung (seit 09.12.2026, Owner: „ja wir können eine tägliche Aktenprüfung machen“, `sekretariat/aktenpruefung.ts`):** Im Stundenlauf einmal täglich ab 05:00 Berlin (Marke `artifacts/personal/sekretariat/aktenpruefung-letzte.txt`), nach Zahlungs- und Terminabgleich. Prüft alle offenen Vorgänge auf Fehlerklassen: Doppel (gleiche Rechnungsnummer, dieselbe Datei, gleicher Betrag vom selben Mailabsender ≤ 10 Tage), Objektkürzel im Titel ≠ Objektfeld, nächster Schritt widerspricht Tatsache (gebucht, bezahlt, im Kalender), liegengeblieben (Frist > 7 Tage vorbei, 14 Tage ohne Bewegung). Dazu liest `claude-opus-5-5` (Client `sekretariat/ki.ts`, 8000 Tokens) die Belege jedes Vorgangs mit neuen Belegen seit der letzten Prüfung (`daten.pruefung`): Titel falsch/zu eng → neuer Titel, nur bei gleichem Objektkürzel und ohne neue Nummern, sonst Befund; fremde Belege → nur Befund, nie verschoben. Überholte Schritte schreibt `neuerSchritt` neu (wie die Rückkanäle). **Ist danach nichts mehr zu tun, schlägt sie den Abschluss vor** (seit 14.12.2026, Umbau Stufe 2: Schritt „Abschluss vorgeschlagen – bitte „Erledigt“ bestätigen“; bis dahin schloss sie selbst, 10 Abschlüsse vom 01.–14.12.2026). Die Übergangstabelle erlaubt ihr keinen Abschluss: Sie prüft, sie schließt nicht. Je Befund ein Vermerk am Vorgang (einmal), Report `~/bikosoc-spec/report-aktenpruefung-<JJJJMMTT>-0500.md` nur bei Befunden (Mieternamen/Zugangsdaten entfernt). Kosten ≈ 0,7 $ beim ersten Lauf über alle Vorgänge, danach nur geänderte.

**Leistungsort statt Postanschrift (seit 14.12.2026, Owner „a und b“, Befund Telekom Festnetz …0708):** Das Objekt ist die Anschluss-, Liefer- oder Verbrauchsstelle; die Rechnungs- oder Postanschrift (z. B. Zelterweg 5) bestimmt nie das Objekt (Regel in `schema.ts`/`ki.ts`; die frühere Sonderregel „Festnetz am Zelterweg 5 gehört zu ZZ5“ ist gestrichen). Versorgerverträge stehen als Bezug `vertrag` mit **ungekürzten** Merkmalen (Vertrags-, Kunden-, Buchungskontonummer) und dem Objekt als Oberbezug in `sek_bezuege` (`sekretariat/vertrag-objekt.ts`, einmalig angelegt mit `scripts/vertraege-objekt-anlegen.ts [--probe]`: Telekom Festnetz → abc-raum, Vodafone Kabel → ZZ5 bzw. L19, SWT-Zählpunkte → ZZ5, N24, abc-raum, S28, MG22, MG24). **Vertrag vor KI:** Trifft ein Merkmal in Betreff, Pfad, Nummern oder Text, setzt der Stundenlauf Objekt, Titelkürzel und Kurzname auf das Vertragsobjekt (Straße der KI-Adresse aus dem Titel entfernt) und wählt statt eines KI-Vorgangs mit anderem Objekt den offenen Vorgang dieses Vertrags (sonst neu); Vermerk „Objekt laut Vertrag … (…0708): abc-raum statt ZZ5 (KI)“. Treffen Verträge verschiedener Objekte, entscheidet wie bisher die KI. Bankbewegungen ohne Vorgang: „↪ passt wohl zu …“ zuerst über das Vertragsmerkmal im Verwendungszweck (`vermutungenZu`, Art `vertrag`). In Reports und Vermerken stehen Merkmale nur gekürzt. Die Aktenprüfung meldet zusätzlich **Doppel gegen erledigte Vorgänge** (400 Tage): gleiche Rechnungsnummer oder derselbe Vertrag bei anderem Objekt → Befund „Zusammenführen prüfen mit erledigtem …“ (nur Befund, nie automatisch), und prüft Titelkürzel und Objektfeld auch gegen den Objektbezug.

**Owner-Objektwechsel zieht alles mit (seit 14.12.2026, Owner „a und b“):** Ändert der Owner im Vorgang den Objektbezug (Zuordnen/Entfernen, `routes.ts` → `einzelpruefung.ts` `objektNachziehen`), folgen Objektfeld, Titel (Objekt vorn, alte Straße raus) und Kurzname (z. B. `ZZ5-…` → `ABC-…`); der alte Kurzname bleibt Suchalias (`kurzFrueher`: Akte, Freigabewort, Korrektur, Bewegung zuordnen) und wird im nächsten Schritt mitersetzt. Offene Freigaben erlöschen. Der Vorgang bekommt den Merker `einzelpruefung`, der Stundenlauf wird angestoßen (Sperre 2 Minuten, `aktualisieren.ts`). Ein **Owner-Kommentar** setzt denselben Merker — er ist Kontext für die Prüfung, **nie** ein cc-Auftrag. Der Stundenlauf arbeitet die Merker am Anfang und am Ende ab (`einzelpruefungenAusfuehren`): bei Kommentar Titel-KI mit dem Kommentar (ein Titel mit anderem Objekt wird nur Vorschlag im Vermerk, der Owner ordnet selbst zu), immer `neuerSchritt` mit dem Anlass als Tatsache; neuer Schritt → neue Freigabe über `stelleSchritteSicher`. Keine Buchung, kein Zusammenführen, keine Mail. Messlatte `objekt-leistungsort.test.ts` (Fälle A Lauf, B Objektwechsel, C Kommentar).

### 4.2a Reiter „Sekretariat“ und Freigabe (seit 03.12.2026, Pilot)
„↻ Aktualisieren“ im Reiter startet den Stundenlauf sofort (alle Postfächer und Ablagen); „Konten abrufen →“ führt zum Banking-Abgleich. Owner öffnet `?tab=sekretariat` → Liste „Für Sie“ (Dringlichkeit: Frist, Betrag, Wartezeit) → Detail mit Verlauf → „Freigeben“ zeigt genau den gebundenen Inhalt und den Auftrag → „Freigabe bestätigen“ (einmalig, an Stand gebunden, `approval.ts`) → Auftragsdatei in `~/inbox` → Prompt-Eingang → cc legt den Entwurf an (nie senden) und schreibt den Report mit `vorgang:`/`auftrag:`/`betreff:` → Rückmeldung setzt „Ergebnis prüfen“ → liegt der Entwurf im Postfach, schließt der Vorgang mit Nachweis. Antwortet der Owner direkt aus dem Postfach (juergen.bickel@/hans.dampf@), ordnet der Stundenlauf die gesendete Mail über den Mailverlauf zu; der Vorgang wartet dann auf die Gegenseite, die Freigabe erlischt. Yahoo-Antworten ohne Verlauf (kein In-Reply-To) ordnet er über den exakten Betreff eines offenen cc-Entwurfs zu oder, seit 14.12.2026, über den Betreff ohne Re/AW-Präfixe einer eingegangenen Mail, deren Absender Empfänger ist – nur bei genau einem offenen Vorgang (`gesendet.ts`). Kommentar, Anweisung (geht in den Auftrag), Wiedervorlage (wird Frist), Erledigt (auch direkt in der Übersicht), Ruhen lassen, Wieder öffnen stehen im Verlauf (`sek_ereignisse`, nur anhängbar) und im Audit-Log. Details `docs/ARCHITECTURE.md` 9i.

**Übergangstabelle Vorgangsstatus (seit 14.12.2026, Umbauplan Stufe 1, Owner-Freigabe „go Umbauplan Stufe 0–2“; `sekretariat/uebergaenge.ts`):** Eine Tabelle legt fest, welcher Statuswechsel vorkommen darf und wer ihn auslösen darf (Owner, cc, Stundenlauf, Terminüberwachung, Zahlungsabgleich, Schlussregel, Kalender; Korrektur immer). Pflichtangaben: „wartet“ nur mit Termin, „ruhend“ nur mit Bedingung und Wiedervorlage — jeder Zustand hat einen Ausgang. Vorrang: Ein Owner-Ereignis der letzten 24 Stunden sperrt automatische Rückwechsel (außer eine echte Zahlung).
- **Beobachtungsmodus (Stufe 1):** Alle Statusschreiber (`speicher.ts` `aendereVorgang`/`sichereStand` mit Akteur, `akte.ts` Ereignis und Freigabe, `rueckmeldung.ts`) melden jeden Wechsel an `beobachteUebergang`. Der prüft gegen die Tabelle und schreibt einen Vermerk mit Akteur `uebergaenge` in `sek_ereignisse` (im Verlauf des Owners ausgeblendet). Er **ändert nichts** und wirft nie (eigener SAVEPOINT). Auswertung: `bun run scripts/uebergaenge-bericht.ts [--tage 7]`.
- **Gate:** `uebergaenge-gate.test.ts` — kein direktes `UPDATE sek_vorgaenge SET status` ohne Beobachtung, jeder Speicheraufruf nennt seinen Akteur, und das Schaubild unten ist das aus der Tabelle erzeugte (`--schaubild`).
- **Stufe 2 – verbindlich, Schreiber für Schreiber (seit 14.12.2026, Owner-Freigabe 17:40 „1. wird programmiert und wir programmieren bis zum Ziel ohne Unterbrechung!“):** Steht die Quelle eines Schreibers in `VERBINDLICH` (`uebergaenge.ts`), prüft die Speicherschicht **vor** dem Schreiben (`pruefeVorSchreiben`); ein Wechsel gegen die Tabelle wird **abgewiesen**: Status und Begleitfelder (`wartetAuf`, `warten`, `ruhen`, `geweckt`, `eigeneAntwort`) bleiben, alle übrigen Änderungen des Schreibers gelten; Protokoll `modus: abgewiesen`. Kann das Owner-Ereignis für den Vorrang nicht gelesen werden, gilt die reine Tabelle. Verbindlich sind:
  - **14 `zahlungsabgleich.anwenden`** (Zahlungsabgleich, Buchung nachziehen, Schlussregel, Bewegung zuordnen, Aktenprüfung, Kalender): Ein abgewiesener Abschluss (z. B. durch die Aktenprüfung, oder Automatik innerhalb von 24 h nach einer Owner-Entscheidung) wird zum Schritt „Abschluss vorgeschlagen – bitte „Erledigt“ bestätigen“; der Vermerk nennt den Grund.
  - **9 `rueckmeldung`** (cc-Report: Ergebnis da, wartet laut Kopf, Entwurf gefunden, Report ok): Weist die Tabelle den Wechsel ab (z. B. Report ok bei einem ruhenden Vorgang), bleibt der Status; der Schritt wird trotzdem erledigt bzw. „Ergebnis prüfen“, und ein Vermerk „cc-Report wollte … nicht übernommen“ nennt den Grund.
  - **1–6 `lauf`** (Stundenlauf: anlegen, ruhend/wartet/erledigt durch neue Post wieder offen): Neue Post während eines laufenden cc-Auftrags öffnet den Vorgang **nicht** mehr, sie steht als neue Tatsache in `waehrendAuftrag`; der Auftrag läuft weiter. Sperrt der Vorrang ein Wecken (Owner hat < 24 h vorher entschieden), bleibt der Status, und der Vorgang trägt `zurueckgestellt`. **`zurueckgestellt.ts` `zurueckgestellteNachholen`** (Stundenlauf, nach den Wartenden) holt das Wecken nach Ablauf der Sperre nach (Quelle `lauf.nachholen`); hat der Owner danach selbst gehandelt, entfällt es mit Vermerk. So geht keine Post verloren.
  - **10 `gesendet`** (eigene Antwort erkannt → wartet): setzt jetzt `warten` mit Termin (`antwortTermin`: künftige Frist, sonst Mail + 14 Tage, frühestens morgen) — der Vorgang steht damit unter „Wartet“ und kommt mit der Antwort der Gegenseite oder am Termin zurück.
  - **11 `warten.wecken`, 12 `warten.lastschrift`, 13 `ruhen.wecken`**: verbindlich; unter Vorrang wird nicht geweckt (11, 13: zurückgestellt und nachgeholt) bzw. nicht auf „wartet“ gesetzt (12: nächster Lauf); Statusvermerk und Audit nur bei tatsächlichem Wechsel.
  - **7 `akte.ereignis`, 8 `akte.freigeben`** (Owner/cc im Dashboard): Ein unzulässiger Wechsel (z. B. erledigt → ruhend, Freigabe eines ruhenden Vorgangs) wird mit **409 `UEBERGANG_UNZULAESSIG`** abgewiesen, nichts geschrieben, das Protokoll bleibt. **Knöpfe nur bei erlaubtem Übergang:** Liste und Detail liefern `aktionen` (`erlaubteOwnerAktionen`, aus der Tabelle); das Dashboard (`sekDarf`, `sekretariat.js`) zeigt „Wartet…“, „Ruhen lassen“, „Erledigt“, „Wieder öffnen“ nur, wenn die Tabelle es erlaubt (die bisherige Statusliste bleibt Obergrenze).
  - **15 `sekretariat-korrektur`**: Die Tabelle gilt auch für Korrekturen. „wartet“ ohne Termin bekommt einen abgeleiteten Termin (`ergaenzeKorrekturStatus`: künftige Frist, sonst + 14 Tage); was dennoch abgewiesen wird, nennt die Ausgabe unter `abgewiesen`.
  - **Damit sind alle 15 Schreiber verbindlich** (seit 14.12.2026). Neue Schreiber kommen in `VERBINDLICH`; das Gate `uebergaenge-gate.test.ts` lässt kein direktes Status-Update ohne Prüfung zu.

**Owner-Entscheidungen zum Umbau (14.12.2026 11:50 und 12:11, wörtlich 11:50: „Kalendereinträge dürfen vorgang schließen, Variante A für Belegautomatik (vorläufig) …“):**
- **Kalendertermin schließt Vorgang:** bestätigt, die Tabellenzeile mit Akteur `kalender` bleibt erlaubt.
- **Belegautomatik: Variante A (vorläufig)** — sie bucht weiter selbst, künftig nur unter den harten Bedingungen aus Umbauplan Abschnitt 6 (Betrag maschinell belegt, Mandant aus Stammdaten, Kostenart aus Regel, Betrag < 10.000 €, kein Owner-Ereignis in 24 h, Tagesliste mit „Rückgängig“). Umsetzung ist Stufe 7 und noch **nicht freigegeben**; bis dahin bucht sie wie bisher.
- **Schlussregel: Variante A (vorläufig, Test)** — Owner 14.12.2026 12:11 (wörtlich: „bei der Schlussregel bin ich mir unsicher was es bedeutet, aber wir nehmen auch hier mal vorläufig A und testen damit“). Gleiche harten Bedingungen wie bei der Belegautomatik; Umsetzung Stufe 7, **nicht freigegeben**, bis dahin unverändert.
- **cc setzt Status über Kanal „agent“: erlaubt** — Owner 14.12.2026 12:11 („Cc darf über agent selbst status setzen“). Tabellenzeilen mit Akteur `cc`, kein Regelverstoß.
- **Test von Variante A:** `scripts/uebergaenge-bericht.ts` zeigt je eine Zeile für Belegautomatik (Buchungen `auto-sek:…`) und Schlussregel (Abschlüsse „nach fester Regel“) seit Teststart 14.12.2026 — Anzahl, Beispiele, Fehlgriffe (zurückgenommen bzw. vom Owner wieder geöffnet).

**Abnahmekriterium „System läuft“, Punkt 5 (Owner 14.12.2026 12:13/12:14, wörtlich: „Es ist ja auch richtig, dass am schluss kein Vorgang verloren geht und zur Not immer wieder darauf zurückgreifen kann.“ – „Ja“):** Kein Vorgang geht verloren: Jeder Vorgang – auch erledigt, ruhend, abgelegt oder automatisch geschlossen – bleibt mit Akte und Ereignisverlauf erhalten, ist im Dashboard auffindbar und kann vom Owner wieder geöffnet werden. Messlatte (Stufe 0): `sekretariat/__tests__/kein-vorgang-verloren.test.ts` — erhalten (Verlauf nur anhängbar, Vorgang mit Verlauf nicht löschbar, kein Löschcode), auffindbar (Ansicht „Alle“, Suche, „Erledigt“ enthält abgelegt), wieder zu öffnen (Server für alle Status). Dashboard-Knopf „Wieder öffnen“ bei ruhend, erledigt, abgelegt und wartet (mit oder ohne Termin) — die beiden Lücken vom 14.12.2026 (abgelegt, wartet ohne Termin) sind am selben Tag geschlossen (Owner 12:28 „Ja“).

**Abweichungen Handbuch ↔ Code, richtiggestellt am 14.12.2026 (Umbauplan Abschnitt 4):**
- **„Ergebnis prüfen“ ist kein Vorgangsstatus**, sondern der Schrittzustand `pruefen` (`sek_schritte`); der Vorgang steht dabei auf „offen“ oder „wartet“.
- **„Altbestand > 30 Tage → ruhend“ gibt es im Betrieb nicht.** Es lief einmal bei der Übernahme in die Datenbank (`scripts/migrate-sekretariat-json.ts`, 03.12.2026). Daher stammen die ruhenden Vorgänge ohne Bedingung; die Tabelle zählt sie als „kein Ausgang“.
- **Kalendertermin schließt:** Steht der verlangte Termin im Kalender (`rueckkanaele.ts` `termineAbgleichen`), schließt `anwenden` den Vorgang, wenn sonst nichts offen ist. Tabellenzeile: Akteur `kalender` darf offen/freigegeben/wartet → erledigt.
- **cc setzt Status auch direkt:** über `akte.ts` `ereignis` mit Kanal „agent“ (Akteur cc), z. B. „erledigt“ oder „wartet“. Tabellenzeilen mit Akteur `cc` (vom Owner am 14.12.2026 bestätigt).
- **Zahlungsabgleich weckt auch „wartet“ ohne Termin**, wenn `wartetAuf` ein Zahlungswort enthält oder leer ist (Altregel `ZAHLUNG_WORT` in `anwenden`). Tabellenzeile wartet → offen (Akteur `zahlungsabgleich`); „wartet ohne Termin“ selbst ist ein Verstoß (kein Ausgang).
- **Abschluss durch die Aktenprüfung:** siehe deren Absatz oben; keine Tabellenzeile.
- **Entwurf im Postfach und eigene gesendete Antwort (angeglichen seit 14.12.2026, Umbau Stufe 3):** Der gefundene Entwurf schließt nur den Schritt; der Vorgang bleibt offen mit der Owner-Aufgabe „Entwurf erstellt – bitte senden“ (Schritt `aufgabe`, `typ: senden`, in „Für Sie“, keine neue Freigabe). Der Versand (`gesendet.ts`) erledigt die Aufgabe und setzt „wartet auf Antwort“ mit Termin.
- **Vorgang ↔ Schritt (Umbau Stufe 3, Plan 2c):** Die Anzeige („Wartet auf Ihre Freigabe“, „Ergebnis prüfen“, „Entwurf erstellt – bitte senden“, „Was stattdessen?“, „cc arbeitet“) leitet `anzeigeVon` (`akte.ts`) aus Vorgang und offenem Schritt ab; Liste und Detail liefern sie als `anzeige`. **Ablehnen** setzt sofort die Rückfrage „Was stattdessen?“ (Schritt `rueckfrage`) und gibt die Begründung an die Einzelprüfung; ein neuer Vorschlag oder eine Anweisung erledigt die Rückfrage. **Delegieren** legt einen Nachfragetermin an (Standard 7 Tage, `delegationTermin`), der als Frist „Nachfragen bei …“ im Briefing erscheint; Aufheben erledigt sie. Die Schrittzustände „ruht“ und „fehlgeschlagen“ brauchen eine Migration (rote Zone) und folgen gebündelt mit Stufe 4.
- **Jeder Zustand hat einen Ausgang (Umbau Stufe 4):** `sekretariat/altbestand.ts` `ohneAusgang()` zählt „ruhend“ ohne Bedingung und „wartet“ ohne Termin (Abnahmekriterium 3, Zielwert 0). Die Aktenprüfung schreibt die Zahl täglich ins Log; **scharf** (eigener Abschnitt bzw. Report „… ohne Ausgang“) erst mit der Marke `ausgang-scharf`, die `scripts/altbestand-anwenden.ts --anwenden` nach der Owner-Entscheidung setzt (Owner 14.12.2026: Sperre erst nach Entscheidung). Entscheidungsliste: Report `report-altbestand-entscheidung-20261214T1736Z.md`, Vorschlagsdatei `~/bikosoc-spec/.altbestand-vorschlag-20261214.json`. Ablauf eines cc-Auftrags ohne Report (24 h → fehlgeschlagen) folgt mit der Migration.

<!-- uebergaenge:anfang -->
```mermaid
stateDiagram-v2
  [*] --> offen: stundenlauf
  [*] --> abgelegt: stundenlauf
  offen --> freigegeben: owner
  offen --> wartet: owner, cc, stundenlauf
  offen --> ruhend: owner
  offen --> erledigt: owner, cc, schlussregel, zahlungsabgleich, kalender
  offen --> abgelegt: owner
  freigegeben --> offen: cc, owner
  freigegeben --> wartet: cc, owner, stundenlauf
  freigegeben --> erledigt: cc, owner, schlussregel, zahlungsabgleich, kalender
  freigegeben --> ruhend: owner
  wartet --> offen: owner, stundenlauf, terminueberwachung, zahlungsabgleich
  wartet --> freigegeben: owner
  wartet --> ruhend: owner
  wartet --> erledigt: owner, cc, schlussregel, zahlungsabgleich, kalender
  ruhend --> offen: owner, stundenlauf, terminueberwachung
  ruhend --> wartet: owner
  ruhend --> erledigt: owner
  erledigt --> offen: owner, stundenlauf, zahlungsabgleich
  abgelegt --> offen: owner, stundenlauf
```
<!-- uebergaenge:ende -->

**Frist, Wiedervorlage, Ruhen lassen, Kalender, Erinnerungen (seit 11.12.2026, Owner 11.12.2026 10:42; `sekretariat/fristinfo.ts`, `sekretariat/kalender.ts`):** Fünf getrennte Dinge.
- **Frist:** Ein Datum mit Text in `fristen[]` am Vorgang. cc legt sie nach der Freigabe „Frist/Termin anlegen“ (Vorschlag d) über `sekretariat-korrektur.ts` an; dabei wird `angelegt` gesetzt. Bis dahin ist `frist` nur das Datum laut Akte (KI). Daran erinnert allein der Zähler „📋 Entscheidungen“, und zwar ab 2 Tagen vorher.
- **Wiedervorlage:** Das ist eine Frist mit dem Text „Wiedervorlage“, angelegt über das Datum und „Setzen“ in der Vorgangsakte. Der Status ändert sich nicht.
- **Ruhen lassen:** Der Status wechselt auf „ruhend“. Dafür braucht es eine Bedingung und ein Datum. Der Vorgang ist wieder offen, sobald die Bedingung erfüllt ist (Stundenlauf), spätestens aber am Datum; er steht dann unter „Für Sie“. Fristen erinnern auch während des Ruhens.
- **Wartet (seit 11.12.2026, Owner: „Genau, wir brauchen eine Kategorie wartet mit Termin“; `sekretariat/warten.ts`):** Es kommt etwas von außen: eine Zahlung, die Antwort der Gegenseite, eine Lieferung oder eine Frist. Der Owner hat bis dahin nichts zu tun.
  - **Abgrenzung zu „Ruhen lassen“:** Ruhen heißt, der Owner stellt den Vorgang bewusst zurück. Wartet heißt, der Vorgang hängt an Dritten.
  - **Pflichtangaben** sind *worauf* (Text) und *Termin*, also bis wann spätestens nachgesehen wird. Aus dem Text werden Betrag und Stichworte fest gelesen, wie beim Ruhen (keine KI).
  - **Im Dashboard:** Der Vorgang steht in der Liste **„Wartet“** (nach Termin sortiert), nicht unter „Für Sie“. In der Vorgangsakte setzt der Knopf „Wartet…“ den Status: Notizfeld = worauf, Datum = Termin, Kalender nur mit Häkchen. Offene Freigaben erlöschen, ein „Ergebnis prüfen“ bleibt stehen.
  - **Von cc:** Eine Rückmeldung mit `owner_aufgabe: nein` und `wartet_auf: "…"` (optional `termin: JJJJ-MM-TT`, sonst die Frist des Vorgangs) setzt „wartet“ statt „Ergebnis prüfen“ (`rueckmeldung.ts`). Ohne gültigen Termin nach heute bleibt es bei „Ergebnis prüfen“, mit Vermerk. Ein Report mit `status: ok` und Warten schließt nicht ab. Den Auftragstext dazu erzeugt `auftrag.ts` `wartenZeilen`.
  - **Wecken (Stundenlauf `wartendePruefen`, nach `ruhendePruefen`):** Der Vorgang wird wieder offen und steht mit Hinweis unter „Für Sie“ (Ergebnis prüfen), sobald eines davon eintrifft:
    - ein passender Umsatz (Betrag ±2 % und Stichwort, alle Konten; manuelle Quellen wie Karte …3125 erst nach dem CSV-Import);
    - neue Post mit Stichwort im Betreff (der Absender zählt nicht; Allerweltswörter wie „GmbH“, „Rückerstattung“ oder „Bestätigung“ zählen nicht; wer auf eine Erstattung oder einen Eingang wartet, dem zählen nur Gutschriften);
    - Post, die dem Vorgang zugeordnet wird (`lauf.ts`);
    - eine Zahlung oder Buchung aus dem Zahlungsabgleich.
  - **Vorgemerkte Buchungen (Owner 13.12.2026):** Der Zahlungsabgleich zählt Umsätze mit Buchungstag bis 5 Tage nach heute (`bisVorlauf`) — am Wochenende überwiesen, Buchungstag Montag: der Vorgang fällt sofort aus Liste und „Zahlen“. Zusätzlich sucht er mit dem geprüften Zahlungsplan (`planMerkmale`: Empfänger-Wörter ab 4 Zeichen, belegter Betrag) — sonst fanden ista 256,53 € und ein Mieter-Guthaben ohne Betrag im Beleg keine Zahlung. Steht eine Rechnungsnummer des Vorgangs (eigene Buchung, Verwendungszweck des Plans, „Rechnung/RE …“ im Schritt; ≥ 4 Ziffern) im Verwendungszweck, genügt ein Betrag in ±2 % — die Automatik hatte bei Holzmanufaktur R26.0234 1.876,08 statt 1.875,98 € gelesen (`rechnungsNummern`, Owner 13.12.2026).
  - **Am Termin ohne Eingang** wird der Vorgang wieder offen, mit dem Text „Überfällig: … ist nicht eingetroffen“ und einer Frist am Termintag → „⚡ Jetzt handeln“.
  - **Briefing:** montags eine Zeile „⏳ wartet: n (davon m Termin diese Woche)“.
  - **Nie „wartet“: eigene Zahlung (Owner 13.12.2026):** Eine Überweisung, die der Owner selbst leisten muss, ist seine Aufgabe und steht unter „Zahlungen“; `wartenBedingung` weist sie ab (`EIGENE_ZAHLUNG`). Lastschrift, Erstattung, Eingang von Dritten bleiben erlaubt. Ein wiederholtes „wartet“ mit gleichem worauf und Termin schreibt keinen neuen Verlaufseintrag. Die Anzeige (`sichtbareEreignisse`) blendet Statuswechsel ohne Änderung und per Vermerk `daten.widerruft` zurückgenommene Einträge aus; `sek_ereignisse` bleibt vollständig (nur anhängbar).
  - **Angekündigte Lastschrift/Zahlung (seit 14.12.2026, Owner-Freigabe „go Lastschrift-Wartelogik“; `warten.ts` `lastschriftenWarten`, Stundenlauf nach dem Zahlungslauf):** Ein offener Vorgang mit Zahlungsplan Lastschrift (Gläubiger zieht ein) oder Erstattung (Eingang, Termin höchstens 45 Tage voraus), Datum nach heute und ohne Umsatz am Vorgang → „wartet“ mit worauf „Lastschrift <Gläubiger> <TT.MM.JJJJ>“ bzw. „Zahlung fällig <Datum> (<Gegenüber>)“, Termin = Fälligkeit; offene Freigaben erlöschen, nicht in „Wartet auf Ihre Freigabe“ und nicht im Entscheidungen-Zähler. Geweckt wird nur durch den Zahlungsabgleich (Umsatz + Gegenkonto am Vorgang → wieder offen, Freigabe ohne Pflichtdaten-Warnung). Ohne Umsatz bis Termin + 3 Tage → offen mit „Lastschrift nicht eingegangen“ bzw. „Zahlung nicht erfolgt“ und Frist (⚡ Jetzt handeln); erst dann gilt die Pflichtdaten-Warnung. Nie: eigene Überweisung (siehe oben), Schritt mit Owner-Handlung (entscheiden, einreichen, beantragen, zurückfordern …), Antragsfristen Jahre voraus. Je Zahlungsplan einmal (`lastschriftWarten.hash`): Holt der Owner den Vorgang zurück, bleibt er offen.
  - **Knopf „Wartet…“ (seit 14.12.2026, Owner-Freigabe „go Wartet-Knopf“, Dashboard `sekretariat.js` `sekWartenBox`/`sekWartenSetzen`):** öffnet einen eigenen Kasten direkt unter den Statusknöpfen: „Worauf“ (Pflicht, ≥ 5 Zeichen), „Termin“ (ab morgen), Häkchen M365-Kalender, „Auf wartet setzen“. Ein Klick setzt den Status (`ereignis` art `wartet`, dieselbe Funktion `setzeWarten` wie die Lastschrift-Regel); offene Freigaben erlöschen, die Statusmarke zeigt „Wartet: <worauf> bis <Termin>“. Bei angekündigter Lastschrift/Erstattung vorbelegt mit Gläubiger und Fälligkeit. Vorher (Befund 14.12.) lief „Wartet…“ über Notizfeld + Wiedervorlagedatum und setzte ohne zweiten Klick keinen Status.
  - **Alter Bestand:** „wartet“ ohne Termin (wartet auf Owner bzw. eigene Antwort, `gesendet.ts`) bleibt wie bisher.
- **Kalender:** Ein Eintrag entsteht **nur mit Häkchen** „auch im M365-Kalender“, Standard ist aus.
  - Im Freigabefenster bei Art d gibt es dieses Häkchen. Es steht im Freigabe-Body und ist damit an die Freigabe-Kennung gebunden. Wird es nachträglich in den Body geschoben, lehnt der Server die Freigabe ab (`BODY_CHANGED`). Mit Häkchen steht im Auftrag `scripts/sek-kalender.ts --vorgang … --datum …`; das Skript arbeitet nur mit dem Datum einer offenen, angelegten Frist. Ohne Häkchen steht im Auftrag ausdrücklich „Kein Kalendereintrag“.
  - Neben „Wiedervorlage“ und „Ruhen lassen“ gibt es dasselbe Häkchen. Dann legt der Core den Eintrag sofort an, nachdem er das Ereignis festgeschrieben hat; schlägt der Kalender fehl, bleibt die Wiedervorlage trotzdem bestehen. Kalender ist juergen.bickel@, ganztägig oder mit Uhrzeit, mit Outlook-Erinnerung einen Tag vorher. Je Vorgang und Tag entsteht genau ein Eintrag (Marker `bikosoc:sek:<vorgang>:<datum>`), vermerkt an der Frist bzw. an `ruhen` und im Verlauf.
- **Erinnerungen** an eine angelegte Frist:
  1. Dashboard und Briefing-Vollfassung zeigen sie ab dem Vorlauf (`vorlaufTage`, sonst 14 Tage).
  2. **Vorwarnung:** War die Frist bei Anlage mehr als 30 Tage entfernt, kommt 14 Tage vorher **einmal** eine Zeile „⏳ Vorwarnung …“ im Morgenbriefing. Es gibt keine eigene Nachricht. Höchstens 3 Zeilen, der Rest erscheint als Zähler. Das Gedächtnis liegt in `artifacts/personal/briefing/vorwarnung-gemeldet.json` und wird erst nach der Zustellung geschrieben. Ein verpasster Tag wird am nächsten Morgen nachgeholt. Die Regel gilt rückwirkend: Fehlt `angelegt`, zählt die Anlage des Vorgangs.
  3. „⚡ Jetzt handeln“ in Telegram ab 2 Tagen vorher und solange die Frist überfällig ist; nach 3 Briefings ohne Änderung ruht der Punkt — seit 14.12.2026 mit Staffel (montags wieder einzeln, danach Wochenzähler; nie stumm).
  4. Mit Kalender: Outlook-Erinnerung einen Tag vorher.
- Vorgangsakte und Freigabefenster zeigen dazu den Kasten **„Frist & Erinnerungen“**: Datum, wo die Frist angelegt ist (bikosoc, Kalender ja/nein), die Erinnerungen mit Datum und was danach passiert. Bei einer Frist laut Akte, die noch nicht angelegt ist, zeigt der Kasten zusätzlich „Nach der Freigabe: …“.

**Gedächtnis (seit 03.12.2026, Migration `sekretariat/002`):** Jeder Vorgang hängt an beliebig vielen Bezügen (`sek_bezuege`, `sek_vorgang_bezuege`): Objekt, Einheit, Fahrzeug, Vertrag, Firma, Person, Thema. Sie entstehen automatisch im Stundenlauf — aus den Stammdaten (Objekte, Einheiten, Fahrzeuge, Kfz-Versicherungen), der Absender-Domain, Kennzeichen und Vertragsnummern und aus dem KI-Feld `bezuege` der Bewertung; der Owner kann im Vorgang ergänzen und entfernen (bleibt entfernt) und unter „📁 Akten“ umbenennen und zusammenführen. Erledigte Vorgänge erhalten einen Abschlussvermerk (KI, höchstens 15 je Lauf; Owner-Text bleibt). „📁 Akten“ zeigt je Bezug die Geschichte aller Vorgänge mit Vermerk, dazu HU/Service bzw. Kosten je Jahr und Fristen, als Textmappe herunterladbar; dieselbe Vorgeschichte geht in jeden Sekretariat-Auftrag an cc. Fahrzeuge und Kfz-Verträge ordnet die KI nur zu, wenn Kennzeichen, FIN oder Police (bzw. ein nur diesem Fahrzeug eigenes Wort) im Vorgang stehen.

**Belegautomatik (seit 08.12.2026, Owner-Plan 07.12.2026, `sekretariat/belegautomatik.ts`):** Der Stundenlauf bucht eindeutige Objektrechnungen (MG24, N24, L19, S28, I83, D4, ZZ5) ohne Owner-Klick in `expense_bookings` (`source_key` `auto-sek:<objekt>:<nr>`, Audit `expense_booking.auto`) und bestätigt eindeutige Bankvorschläge (`entschieden_von` `belegautomatik`); nur neue Post ab 08.12.2026, der Bestand nur über `scripts/belegautomatik-nachlauf.ts` (Trockenlauf, Ausführung nach Owner-Freigabe, C2). Eindeutig heißt: Objekt aus der Bewertung; Kostenart über eine Lieferdatum-Regel mit Sicherheit „hoch“ oder ≥ 2 frühere Buchungen des Lieferanten am Objekt mit immer derselben Kostenart; genau ein Bruttobetrag, eine Rechnungsnummer, ein Rechnungsdatum; 0 < Betrag < 10.000 €; keine Gutschrift, Storno, NK-Abrechnung an Mieter, Ausgangsrechnung, Abschlag oder Jahresabrechnung; keine Buchung gleicher Nummer, gleichen Betrags (±60 Tage) oder überlappenden Zeitraums; nichts, was schon einmal gebucht und zurückgenommen wurde; kein abgeschlossenes NK-Jahr. Bankvorschläge mit Leistungszeitraum „rechnungsmonat“ (Abschläge) nie. Ablage: Belege in SharePoint bleiben, wo sie sind; Mail-/Dropbox-PDFs gehen nach `<Objektordner>/2-Rechnungen/` (Graph-Upload, nie überschreiben). Der Vorgang trägt `buchung` (gebucht/offen mit Grund/zurückgenommen) und zeigt die Karte „🧾 Beleg“; „🧾 Automatisch gebucht“ listet 60 Tage (`GET /api/sekretariat/buchungen-auto`), „Rückgängig“ archiviert (`POST /api/sekretariat/buchungen/:id/rueckgaengig`, CSRF, Audit `expense_booking.auto-undo`) und sperrt die erneute Automatik. Kein Telegram, keine Briefingzeile (Regel 15.11.2026: Zähler ins Dashboard).

**PDF-Anhänge vor der Bewertung (Owner 07.12.2026: „wir müssen immer die PDF-Anhänge lesen, das geht nie ohne“):** Im Stundenlauf liest das Sekretariat vor jeder KI-Bewertung einer Mail mit PDF-Anhang alle PDF-Anhänge (bis 5, je 6 Seiten, `pdftotext`, nur lesend über `sekretariat/original.ts` `pdfAnhaengeText`) und hängt den Inhalt an den Mailtext; die Bewertung sieht bis 12.000 Zeichen. Nicht lesbare Anhänge (Scan, Abruffehler) werden im Text benannt. Dokumente aus SharePoint/OneDrive/Dropbox/iCloud kamen schon vorher mit den ersten zwei Seiten. Anlass: Hilliger-Heizöl S28 — Lieferort, Betrag und Lieferant standen nur im PDF, der Vorgang entstand ohne Objekt.

**KI-Kostenart (Owner-Freigabe 07.12.2026 „KI-Kostenart ok“):** Reichen Regel und Historie nicht (oder ist es eine Jahresabrechnung), liest die KI (`claude-sonnet`, Client `sekretariat/ki.ts`) den ganzen Rechnungstext (`pdftotext`, bei Mail Text + der eine PDF-Anhang) und liefert JSON-Positionen je Kostenart mit Betrag und Leistungszeitraum. Der Code prüft deterministisch (`kiAntwortPruefen`): bekannte aktive Kostenart, Zeitraum ≤ 400 Tage, Summe der Positionen = Brutto (±0,02 €), Brutto < 10.000 €; Instandhaltung/Modernisierung/Verwaltung u. ä. nie umlagefähig (BetrKV). Unsicher → gebucht mit der vermuteten Kostenart, aber **nicht umlagefähig** und markiert „Kostenart prüfen (KI unsicher …)“; sicher → markiert „Kostenart KI.“ (beides in `notes`). Mehrere Positionen einer Rechnung: `source_key` `…:p1`, `…:p2`, eine Transaktion; Rückgängig nimmt alle Positionen zurück. Zusätzliche Doppelprüfung: dieselbe Rechnung (Nummer + Betrag) bei einem anderen Objekt → offen „Objekt prüfen“; überlappender Zeitraum gleicher Kostenart (beide ≥ 28 Tage) mit anderem Betrag: gebucht, wenn die vorhandene Buchung eine (andere) Rechnungsnummer trägt — zweiter Zähler, Befund L19 —, sonst offen „schon von Hand gebucht?“; gleicher Betrag (±60 Tage) ist kein Doppel, wenn beide Zeiträume ≥ 28 Tage sind und sich nicht überlappen (Monatsrechnungen); gleicher Betrag unter anderer Kostenart → offen „Storno/Ersatzrechnung? prüfen“. Harte Ausschlüsse (Gutschrift, NK an Mieter, Ausgangsrechnung, Mahnung, Angebot) gehen nie an die KI; Dokumente mit mehreren Rechnungen lehnt die KI ab. Deckel `KI_JE_LAUF` = 20 Aufrufe je Stundenlauf, nur im Sekretariat-Modus `ki`; einmal von der KI geprüfte, unveränderte Vorgänge nicht erneut. Sichtbar: NK-Vorschau (umlagefähige Posten mit „(Kostenart KI)“) und „🧾 Automatisch gebucht“ (alle, mit „nicht umlagefähig“/„⚠️ Kostenart prüfen“) — nicht umlagefähige Posten liest die NK-Engine nicht. Nachlauf über den Bestand: `belegautomatik-nachlauf.ts --ki [--nur <Belege>] [--ohne-bank]` (Trockenlauf; Ausführung nur nach Owner-Freigabe, `--nur` begrenzt auf die freigegebene Liste). **Objekt ohne Bewertung** (Befund Hilliger 07.12.2026): Fehlt das Objekt in der Bewertung, gilt das Objekt des Vorgangs (Owner-Korrektur), sonst die Adresse im Beleg (`objektAusAdresse`: Liefer-/Leistungsort-Zeile zuerst, sonst genau eine Objektadresse im ganzen Text; Sperrschrift und „Str.“ normalisiert) — im Stundenlauf nur für Belege der letzten 3 Tage. Mails mit mehreren PDFs: die mit „Rechnung“ im Namen, sonst bis zu drei. Rechnung ohne Nummer (Privatverkauf): Ersatznummer `ohne Nr. <Rechnungsdatum>`.

**Zahlung, Beleg, Schluss — vier Bausteine (Owner 13.12.2026, „ja, alle vier Bausteine bauen und ausrollen“; Befund Holzmanufaktur R26.0234: Scan ohne Text, KI rechnete 1.876,08 statt 1.875,98 €, Zahlung nicht erkannt, Vorgang blieb offen):**
1. **Feste Schlussregel** (`sekretariat/schlussregel.ts`, Stundenlauf nach `buchungenNachziehen`, Log `sekretariat-schluss:`): Ein offener Rechnungsvorgang mit Zahlung, eigener Buchung (`buchung.status = gebucht`) und passendem Betrag (±2 %, mind. 0,02 €, gegen Buchung oder sicheren Zahlungsplan) wird ohne KI „erledigt“ — außer Titel/Kurz nennen mehr als eine Rechnung (Einspruch, Reklamation, Mahnung, Rate, Anzahlung, Anwalt …) oder der Schritt verlangt noch etwas (bestätigen, entscheiden, senden, Erstattung …). Eine reine Prüffrage zur Kostenart hält nicht offen: Sie steht als Prüfung 22 **`KOSTENART_KI_UNSICHER`** in der NK-Vorprüfung (`nk/precheck.ts`, Warnung), solange die Buchung mit „Kostenart prüfen (KI unsicher)“ seit der Anlage unverändert ist. Audit `vorgang.schlussregel`.
2. **Erstes Lesen mit Rechenprüfung** (`sekretariat/belegdaten.ts`, eingebunden in `belegautomatik.ts` `belegLesen`): PDF → zuerst eingebettete **ZUGFeRD/Factur-X/XRechnung** (CII-XML über `pdfdetach`; maßgeblich, keine KI), sonst Text (`pdftotext`, ab 40 Zeichen), sonst **Bildabschrift** der ersten drei Seiten (`pdftoppm` 110 dpi → Claude-Bildeingabe, wörtlich, nichts rechnen; ca. 0,04 $ je Scan). Gebucht wird nur, wenn der Bruttobetrag **wörtlich im Beleg** steht und gedruckte Netto + USt = Brutto ergeben (±0,01 €), bei ZUGFeRD wenn er GrandTotal/DuePayable gleicht; sonst bleibt der Beleg offen mit Grund („steht nicht im Beleg — berechnet statt gelesen?“, „nicht lesbar — Betrag bitte am Original prüfen“). Das gilt auch für den Festweg (Regel/Historie); ist das Original nicht abrufbar, bleibt es dort beim Betrag aus der Bewertung. Die KI liefert `netto`/`ust` nur, wenn gedruckt; ohne gedruckten Bruttobetrag `rechnung=false`. Eine eigene ZUGFeRD-Datei aus Scans wird nicht erzeugt (wäre nur so gut wie das Lesen davor). **Belegdatensatz:** Jedes PDF wird einmal gelesen und als `artifacts/personal/sekretariat/belegdaten/<element>.json` abgelegt (Lesart, Text bzw. Abschrift, ZUGFeRD-Werte, Zeit); offene Belege prüft der Stundenlauf stündlich erneut aus diesem Datensatz, ohne neue Bildabschrift. „Nicht lesbar“ wird erst festgehalten, wenn auch die Bildabschrift versucht wurde. Neu lesen: Datei löschen. Die Lesart steht zusätzlich in `buchung.lesart` und im Buchungstext.
3. **Beinahe-Treffer** (`zahlungsabgleich.ts` `beinaheTreffer`): Findet der Abgleich keine sichere Zahlung, aber genau einen Umsatz mit ≥ 3 von 4 Merkmalen (Name = Wort ≥ 6 Zeichen oder IBAN-Ende, Rechnungsnummer, Betrag ±2 %, Datum im Fenster; Betrag höchstens 10 % daneben), trägt der Vorgang `zahlungVorschlag`. Dashboard-Vorgang: Kasten „💶 Zahlung gefunden? Ja/Nein“ (`POST /api/sekretariat/vorgaenge/:k/zahlungsvorschlag` `{ja}`, CSRF). Ja = Zuordnung wie „Bewegung zuordnen“ (Schritt neu, bei Zahlung + Buchung sofort Schlussregel); Nein = Umsatz in `zahlungAbgelehnt`, nie wieder vorgeschlagen. Audit `zahlungsvorschlag.abgelehnt` bzw. `bewegung.vorgang`.
4. **Rückwärtsprüfung und Rückblick-Gate:** Die Liste „Bewegungen ohne Vorgang“ zeigt je Bewegung „↪ passt wohl zu …“ (Beinahe-Treffer oder genau ein offener Vorgang mit Namenswort ≥ 5 Zeichen, `bewegungen.ts` `vermutungenZu`); die tägliche Aktenprüfung meldet sie als Befund `zahlung` am Vorgang (einmal je Text). Zugeordnet wird nur durch den Owner. **Rückblick** `bun run scripts/zahlungsabgleich-rueckblick.ts` (ohne KI): erledigte Vorgänge der letzten 6 Monate mit Zahlung gegen die Bankumsätze nachspielen; Ergebnis `artifacts/personal/sekretariat/rueckblick/laeufe.jsonl`. Gate `rueckblick-gate.test.ts` (in `npm test`, damit im Deploy): rot, wenn `zahlungsabgleich.ts` ohne neuen Rückblick geändert wurde, > 2 % falsch zugeordnet oder < 55 % wiedergefunden (erster Lauf 13.12.2026: 25 Fälle, 15 richtig, 0 falsch; die übrigen sind von Hand zugeordnete PayPal-Spiegelzahlungen und Abos).
5. **Harte Sperren (seit 14.12.2026, Umbau Stufe 6, `sekretariat/sperren.ts`):** (a) **Mandant:** Kontoinhaber (`banking_accounts.owner_name`) = Rechtsträger des Vorgangs (`properties.owner` je Objekt, sonst `mandant`; „privat“/ohne Objekt = Owner persönlich; Konten ohne Inhaber wie Revolut/PayPal = Owner persönlich). Ein Immobilienkonto (Mietkonto, Stromkonto) passt nur zu Objektvorgängen, nie zu „privat“. Unbekannt → keine Zuordnung. Gilt für Abgleich, Beinahe-Treffer und Rückwärtsprüfung; die Owner-Zuordnung von Hand bleibt frei. (b) **Name nie allein:** Die Rückwärtsprüfung braucht zum Namen einen exakt belegten Betrag oder eine Rechnungsnummer (Fehlerbild 4: Milkau ↔ Zisch-Frisch). (c) **Eine Toleranzregel** für Abgleich, Beinahe-Treffer, Schlussregel und Wecken: exakter Betrag auf den Cent; ±2 % (mind. 2 Cent) nur mit Rechnungsnummer oder Owner-Angabe (Owner-Zuordnung, Owner-Bedingungstext „~7.561 €“). Die Zahlung trägt `zuordnung` (betrag/nummer/owner); Zahlungen vor dem 14.12.2026 ohne `zuordnung` behalten ±2 % (alter Weg parallel). (d) **Teilzahlung** (Nummer im Zweck, weniger als der eine belegte Betrag → `teilzahlungen`, Rest im Schritt; Summe erreicht → `zahlung`), **Sammelzahlung** (Nummern mehrerer Vorgänge, Betrag = Summe auf den Cent → je Anteil), **Rücklastschrift** (Gutschrift mit Rückgabe-Wort, gleiches Konto, exakt der Betrag, ≤ 60 Tage → Zahlung nach `zahlungZurueck`, Vorgang wieder offen, auch aus „erledigt“; Tabellenzeile erledigt → offen für den Zahlungsabgleich) in `zahlungsfaelle.ts`. **Geschäftsfakten** mit Beleg-Quelle je Feld (Zahlungsart, Betrag, Fälligkeit, Gegenpartei, Mandant; Buchung > Beleg > geprüfter Zahlungsplan > Stammdaten) zeigt die Aktenansicht (`fakten.ts`, Feld `fakten`). Der Rückblick-Fingerabdruck umfasst `zahlungsabgleich.ts` und `sperren.ts`.

**Original öffnen und Delegieren (seit 03.12.2026, ohne Migration):** Im Vorgang steht „Es geht um: …“ mit Knopf „Mail öffnen“/„Datei öffnen“; jedes Element im Verlauf hat denselben Knopf. Das Original wird nur lesend aus seiner Quelle geholt (Graph, IMAP readOnly, Dropbox, SharePoint/OneDrive, iCloud-Spiegel; `sekretariat/original.ts`), Anhänge öffnen im neuen Tab. „Delegieren“ an Doris, Matthias oder Thomas: Name = nur Vermerk für den Owner, ✉ = zusätzlich Mailentwurf (Absender B, Owner in BCC, Schreiben als Anhang) — gesendet wird nie automatisch. Die Liste filtert und sortiert nach „Delegiert an“ (`sekretariat/delegation.ts`).

### 4.3 Briefing
Zeitplan aus den Reiseflügen (Flughafen → Zeitzone) → Vorlauf-Suche 15 min vorher → Erzeugung Voll- und Kurzfassung (Richtwert 25 bzw. 12 Zeilen) → Telegram `operativ` erhält die Kurzfassung, Dashboard die Vollfassung. „Jetzt handeln“: Fristen ≤ 2 Tage oder überfällig, max. 5 Zeilen, nur Owner-Aktionen; NK nur als Zählerzeile. Kein Nachholen über +60 min hinaus (dann Fehlermeldung).

**Telegram-Regeln seit der Telegram-Diät (Owner-Freigabe 29.11.2026 22:05, Zielwert ≤ 4 Nachrichten/Tag):**
- **Morgen = kompakte Vollübersicht, Abend = Delta.** Abends nur Termine morgen, was seit dem Morgen neu ist („⚡ Neu seit dem Morgen“) oder erledigt wurde („✅ Seit dem Morgen erledigt“), neue Zuordnungsfragen und „cc seit dem Morgen“. Nichts zweimal am selben Tag. Ausnahme auf Owner-Wunsch: Sonne/Mond- und Wetterzeile in **beiden** Briefings (abends für morgen: Wetter morgen früh 07:00 + tagsüber, Sonne/Mond morgen).
- **Tageslicht-Karte als Foto:** Die Dashboard-Karte (Tagesbogen, gleiche Komponente `tagesuebersicht.js`, Nachtfarben, 1200 × 900) wird headless gerendert (`briefing/tageslicht-bild.ts`, Playwright) und mit dem Briefingtext als Bildunterschrift gesendet — eine Nachricht; abends die Karte des Folgetags. Rückfall auf Text ohne Owner-Alarm, wenn das Rendern scheitert oder der Text über 1024 sichtbare Zeichen hätte (Dashboard-Links werden dafür zu antippbaren „→ öffnen“).
- **Zombies ruhen:** Ein „Jetzt handeln“-Punkt erscheint höchstens in 3 zugestellten Briefings, danach „ruhend“ — Telegram nur „💤 n ruhend →“, das Dashboard (Reiter Heute) die Karte „Ruhend“. Wieder aktiv bei neuer Frist, Statusänderung oder Owner-Interaktion (Vorgang aktualisiert). Gedächtnis `artifacts/personal/briefing/telegram-diaet.json` (`briefing/diaet.ts`), geschrieben nur nach Zustellung.
- **Eskalationsstaffel (seit 14.12.2026, Umbau Stufe 5, `briefing/diaet.ts` `zombieAuswahl`):** Ungelöste Pflichten verstummen nicht. Ein ruhender Punkt kommt im **Montags-Morgenbriefing** wieder einzeln, vier Wochen lang ab Ruhebeginn (`STAFFEL_MONTAG_WOCHEN`); danach steht er nur noch im Zähler „💤 n ruhend, ältester seit W Wochen →“, bis er erledigt ist. Wochentag nach Berlin.
- **Eine Terminüberwachung (seit 14.12.2026, Umbau Stufe 5, `sekretariat/termine.ts`):** `terminliste` legt Frist laut Akte (auch KI-Frist), angelegte Fristen, Delegations-Nachfrage, Wiedervorlage, Wartet-Termin und Ruhen-Wiedervorlage mit Art und Kalenderhäkchen in eine Liste; `termineFaelligPruefen` ist der eine Prüfer im Stundenlauf (Ruhen → Warten → zurückgestellte Weckungen). **„⚠️ Dringend“ berücksichtigt Überfälliges:** über alle offenen und wartenden Vorgänge (nicht nur die des Laufs), je Vorgang/Termin einmal „bald“ (≤ 3 Tage) und einmal „überfällig“, höchstens 5 Zeilen plus Zähler, in derselben einen Meldung wie bisher; Merker `termin-dringend-gemeldet.json`. Ruhende und freigegebene Vorgänge melden nicht.
- **Zuordnungsfragen nur als Zähler** („🧩 19 Zuordnungsfragen offen (3 neu) →“), keine Einzelliste, keine Dropbox-Pfade; die Liste steht vollständig in der Vollfassung im Dashboard.
- **Banking nach „Bank verbinden“:** eine Zeile je Bank („KSK verbunden ✓ · 7 Konten · 4 neue Umsätze · Saldenprobe ok“), Familie eine Zeile; Kontozeilen nur bei Abweichung (Saldenprobe/Lieferung, neues Konto, Inhaberabweichung, Fehler, weitere Freigabe). TAN-/SecureGo-Aufforderung unverändert eine je Bank und Dialog.
- Regel vom 15.11. (Übersichten gehören ins Dashboard) und Familienzeile am 1. bleiben.

### 4.3a Global Snow Monitor (seit 01.12.2026)
Timer `snow-lauf` → `scripts/snow-lauf.ts` (Advisory Lock 49): Stammdaten `src/modules/snow/stammdaten.json` → automatische Zuordnung Messstation/Lawinenregion → Erfassung je Quelle (Ausfall einer Quelle stoppt nichts, steht in `snow_fehler`) → Prognosen unveränderlich je Lauf in `snow_prognose` → deterministische Bewertung (`snow_bewertung`) → Powder Alerts über `/api/internal/notify` (operativ) → an Berichtstagen Snow Briefing (`snow_briefings`), dessen Zeile das nächste Morgenbriefing einmal zeigt. Dashboard-Reiter „Snow Monitor“ (`?tab=snow`) liest `GET /api/snow/*`, Einstellungen per `PUT /api/snow/einstellungen` (CSRF, Audit). Lebenszeichen „Snow Monitor“ (Grenze 1 Tag). Details `docs/snow-monitor.md`.

### 4.4 Banking
Montag 13:00 FinTS-Abgleich KSK (SCA-Budget 6/30 Tage, Circuit-Breaker); Volksbank nur über „Bank verbinden“ im Dashboard (App-Freigabe je Dialog). Danach Buchungsvorschläge, 13:45 Wochencheck-Report. Kein Nachholen, wenn das Gateway genau um 13:00 neu startet.

### 4.5 Deploy
`scripts/deploy.sh openclaw-gateway`: saubere Arbeitskopie prüfen → `tsc`, `verify:commands`, `npm test` → Neustart → Port-Prüfung → Smoke-Test (15 Prüfungen + Hook-Drift, Codex, cc-Login) → Marker `LAST_GOOD` → „DEPLOY OK“. Bei rotem Smoke automatischer Rückfall auf LAST_GOOD. **Timer aus dem ausgerollten Stand (seit 10.12.2026, Owner-Freigabe Punkt 6; Anlass: Stundenlauf 21:07 führte einen ungetesteten Zwischenstand aus):** Die Timer neuheiten-stunde, neuheiten-vorbriefing, reise-import, snow-lauf, docs-mirror, banking-wochencheck und montagslauf-auswertung starten über `scripts/aus-deploy.sh`: Commit aus der Marke LAST_GOOD (nur `deploy.sh` schreibt sie nach grünem Smoke; `deploy.sh` selbst unverändert, C8) → eigener git-Arbeitsbaum `~/.openclaw/deployed/executive-agent` (detached, `flock`, `node_modules` als Verweis auf die Arbeitskopie) → Skript dort. Fail-closed: Marke fehlt/ungültig oder Arbeitsbaum von Hand verändert → Exit 3, nie Rückfall auf die Arbeitskopie. **Seit 11.12.2026 auch die vier Inbox-Timer** prompt-inbox, dropbox-inbox, mail-eingang, mail-register (Owner „Freigabe Punkt 6 Inbox-Timer“; Kontrollfläche C7, Negativtests `aus-deploy-inbox.test.ts` + Abuse-Tests der Module gegen den ausgerollten Stand). Das Autostart-Skript `cc-sitzung-start.sh` liest die Prompt-Inbox weiter über den festen Pfad der Arbeitskopie (`startSkriptPfad`). Ebenso läuft der Gateway-Prozess aus `dist/` der Arbeitskopie (Neustart nur über deploy.sh).

### 4.6 Backup
Borg auf Hetzner Storage Box: `pg_dump openclaw_core`, n8n-Dump, `artifacts/personal` (täglich ohne Medien); Aufbewahrung 7/4/12. **Nicht gesichert:** Git-Repos (nur GitHub – nicht gepushte Commits sind ungesichert), `~/bikosoc-spec`, `~/inbox`, Env/Zugangsdateien (nur Schlüsselnamen), `~/.claude` (Hooks), systemd-Units, iCloud-Spiegel (41 GB), Dropbox/SharePoint. Kein `borg check`, kein Wiederherstellungstest.

---

## 5. Daten

### 5.1 Wo heute was liegt

| Ort | Inhalt | Umfang |
|---|---|---|
| **Postgres `openclaw_core`** (bikosoc-DB) | Immobilien (Objekte, Einheiten, Mieter, Verträge, Mietsoll), Zähler/NK, Banking (16 aktive von 40 Konten, 10.777 Umsätze), Fuhrpark (9 Fahrzeuge inkl. Boot, Policen, Kosten, Dokumentlinks), Gesundheit, Briefings, Audit, Wiki, SharePoint-Index; seit 01.12.2026 Global Snow Monitor (12 Tabellen `snow_*`, Migration `snow/001`) | 84 Tabellen |
| **JSON-Dateien** `artifacts/personal/` | Sekretariat-Abbild (Akte seit 03.12.2026 in Postgres: 265 Vorgänge, 2.900 Elemente), Mail-/Dokumentregister, Briefing-Zeitplan, Reisen, Trading | 5,4 GB (davon Wiki 4,9 GB) |
| **SharePoint „bikolino GmbH / Dokumente“** | **Hauptarchiv**: 11.366 Dateien, 67 GB, gegliedert nach Nummern-Ordnern je Rechtsträger/Objekt (1-Sängerheim Holding, 2-bikolino, 3-La Perla, 4-B&S BauKult, 5-L19, 6-MG24, 7-Schloss Bronnen, N24, 8-privat, 9-Heubergweg 22, 10-TobaGrown, 11-S28, 12-I83, Scans, PRIVAT) | nur lesend indexiert |
| **OneDrive** | FoTA, ScannerPro-Scans, Anlagen, Austausch | 944 Dateien, 29 GB |
| **Dropbox `/Austausch`** | Arbeits- und Austauschordner Owner ↔ cc (NK-Belege, Reisen, Steuer, Boot, Design) | einige hundert Dateien |
| **Dropbox `/Apps/bikosoc-reports`** | Inbox (Aufträge), Reports, `ALTE REPORTS`, Doku-Spiegel, Transfer | Kanal, kein Archiv |
| `~/bikosoc-spec/` | Reports und Specs der Agenten (Quelle des Report-Watchers) | 1.125 md |
| `~/icloud-spiegel/` | Spiegel des iCloud Drive vom iMac (nur lesen) | 41 GB |
| **Kreditkarte Mastercard …3125** (Kartenkonto …1642, seit 10.12.2026) | Aussteller ohne FinTS: Owner exportiert monatlich CSV nach Dropbox `/Austausch/privat/Bank/`, `bun run scripts/kreditkarte-import.ts [--probe]` schreibt nach `banking_transactions` (`source = 'kk_csv_import'`, Konto `KARTE-MC-3125`, Institut `KK3125` ohne FinTS-Adresse). Duplikatsicher über Einkaufsdatum + Text + Betrag + Buchungsdatum + laufende Nummer gleicher Zeilen (`banking/kreditkarte-csv.ts`); vorgemerkte Zeilen werden beim gebuchten Export überschrieben. „2002 LSV-ZAHLUNG“ (Abbuchung der Kartenabrechnung) und „2007 UEBERTRAG VON KONTO“ tragen `transaction_code` KARTENABRECHNUNG/UEBERTRAG: Ausgleich, keine Ausgabe. Das abbuchende Bankkonto ist nicht in bikosoc (Stand 10.12.2026). Zahlungsabgleich mit dem Sekretariat wie bei Bankumsätzen | 84 Umsätze 12/2024–12/2026 |
| **Bereich Familie** `artifacts/personal/familie/` | Volksbank-Konten der Familie (Klaus Bickel †, Hans-Jürgen Weinhold inkl. Haushaltskonto Maria Weinhold, Claudia Link, Otto Lukas Bickel): `familie.json` (Personen, Konten mit Endziffern, Stammdatensalden, Dauerposten; Schema `familie-v1`, später Tabelle `mandanten`) und `umsaetze/<kennung>.json` (FinTS-Umsätze und -Salden). **Abgrenzungsregel (Owner 28.10. und 29.11.2026):** Familienkonten zählen nie in Burn, Liquidität, Privatausgaben, Monatsabschluss oder sonstige Auswertungen des Owners. Technisch: In `banking_accounts` bleiben sie `status = 'archived'` (überall ausgeschlossen) mit `account_type = 'familie'`; der Abruf nach „Bank verbinden“ (`banking/abruf-nach-verbinden.ts`) holt sie mit und schreibt ihre Umsätze **nur** in die Familienablage, nie in `banking_transactions` (die Mietzuordnung und Buchungsvorschläge lesen diese Tabelle ohne Kontofilter). Claudias Kreditkarte …2557 zahlt der Owner — sie bleibt sein Konto und erscheint im Bereich nur zur Ansicht. Anzeige: Dashboard-Reiter „Familie“ (`?tab=familie`, `GET /api/familie?monat=`), Abendbriefing am 1. eines Monats eine Zeile je Person (Saldo, Veränderung, Auffälligkeiten: Rückbuchung, Einzelabbuchung ≥ 1.500 €, Kreditkarte Claudia > 2.000 €/Monat) | 1 Datei + je Konto 1 Datei |
| **Reiseteilnehmer** `artifacts/personal/reiseteilnehmer/` (seit 05.12.2026) | Register der Mitreisenden: Name laut Pass, Geburtsdatum, Pass (Nummer, gültig bis, Kopie unter `pass/`), Miles & More, E-Mail, Handy; Zuordnung Reise → Teilnehmer. Seit 05.12.2026 auf der Platte verschlüsselt (AES-256-GCM, Schlüssel per HKDF aus `BANKING_ENCRYPTION_KEY`: `teilnehmer.json.enc`, `pass/*.enc`); Dateirechte 600, gitignored, Borg-Backup. Geht der Schlüssel verloren, sind die Daten neu zu erfassen. Lesen/Schreiben **nur** über das Dashboard (Reiter Reisen → „Reiseteilnehmer“, `GET/PUT/DELETE/POST /api/reiseteilnehmer*`, Sitzung + CSRF, Audit nur mit Feldnamen). **Nie extern:** kein Telegram, Briefing, Report, Dropbox, Sekretariat oder KI-Modell (Test im Modul `reiseteilnehmer`); das Reise-Format für den Chat verbietet Pass- und Kartennummern weiterhin | 1 Datei + Passkopien |
| **Beteiligungsstruktur** `artifacts/personal/private-equity/investments.json` | Owner → Sängerheim Holding → bikolino, La Perla, TobaGrown; B&S BauKult ehemalig; Forderungen und offene Punkte der Holding. Schema `beteiligungsstruktur-v1` (`mandanten`, `beteiligungen`, `dritte`, `forderungen`, `offene_punkte`), so geschnitten, dass es 1:1 in die Zieltabellen `mandanten`/`beteiligungen` (5.2) wandert. Anzeige Dashboard-Reiter „Private Equity“ (Organigramm Mermaid + Tabelle, `executive-dashboard/pe-struktur.mjs`, `GET /api/pe`), Telegram `/pe` nur Kurzfassung. **Nur lesen, Pflege per Owner-Freigabe**; Schreibwege (`/penew`, `/peedit`, `/pevalue`, `POST/PUT/DELETE /api/pe*`) lehnen ab. Fristen dazu als Sekretariat-Vorgänge ohne Objekt (`Firmen-TobaGrown-Aktionaersregister` 07.03.2027, `Firmen-Gesellschafterlisten-scannen` 31.01.2027) | 1 Datei |

### 5.2 Zielmodell (Owner-Entscheidung 28.11.2026)

Eine Datenbank für alle Rechtsträger; Dokumente bleiben Dateien, die Datenbank ist Register und Akte. Sechs Erweiterungen der bikosoc-DB:

| Tabelle | Inhalt | Zweck |
|---|---|---|
| `mandanten` | Rechtsträger: Jürgen Bickel privat, bikolino GmbH, La Perla GmbH, Sängerheim Holding GmbH (TobaGrown ist eine Inc. ohne Konto in bikosoc) | jede Zeile in dokumente/vorgaenge/vertraege/buchungen/objekte/fahrzeuge trägt `mandant_id` |
| `dokumente` | Pfad, Hash, Mandant, Projektkürzel/Objekt/Fahrzeug, Sachgruppe, Dokumentart, Datum, Betrag, Nummer, Gegenpartei, Frist, Steuerjahr, **an Steuerberater übergeben ja/nein**, Volltext | Register der Belege; Grundlage für Monatsstapel und Suche |
| `sek_vorgaenge` + `sek_elemente` + `sek_schritte` + `sek_ereignisse` | Mails, Dokumente, Fristen zu einem Thema; Schritte (was als Nächstes freizugeben ist) und Verlauf (nur anhängbar, Trigger verbietet UPDATE/DELETE; `auftrag_nr` eindeutig) | **umgesetzt 03.12.2026** (Migration `sekretariat/001`, Übernahme `scripts/migrate-sekretariat-json.ts`, Rückweg `scripts/rollback-sekretariat-001.ts`) |
| `vertraege` | Partner, Mandant, Objekt/Fahrzeug, Laufzeit, Kündigungsfrist, Preis, Verlängerungsautomatik, Beleg | Fristenregister (z. B. Pantaenius, Trockenlager, YACHT-POOL) |
| `kontakte` | Rolle (Familie, Mieter, Dienstleister, Behörde, Bank, Steuerberater), Feld „betrifft Person“ an Dokumenten/Vorgängen/Buchungen | Familie zuordenbar ohne eigenen Mandanten |
| `reisen` + `reise_etappen` | Reise, Etappen, Buchungen, Belege, Reisekosten je Mandant | ersetzt zeitplan/travel-JSON als Klammer |

**Aktenplan v1 (freigegeben 01.12.2026, `docs/aktenplan-v1.md`):** Ebene 1 = Rechtsträger/Projektkürzel (JB, MG24, L19, N24, ZZ5, S28, D4, D37, I83, YY; Fahrzeuge; Gesellschaften) · Ebene 2 = feste Sachgruppen (Verträge, Rechnungen, Versicherung, Behörden-Steuer, Bank, Korrespondenz, Technik-Wartung, Sonstiges) · Dateiname `jjjj-mm-tt_Kürzel Inhalt`, keine Sonderzeichen. Die KI wählt nur aus dem Plan, legt keine Ordner an, dedupliziert über Rechnungs-/Bestellnummer. Bestand wird nicht umbenannt.

**Leitablage (Owner-Entscheidung 28.11.2026, 23:04): SharePoint „bikolino GmbH / Dokumente“.** Die bestehende Graph-App hat das Schreibrecht bereits (`Sites.ReadWrite.All`, geprüft 28.11.; später Einschränkung auf `Sites.Selected` vorgeschlagen); Dropbox bleibt Kanal zu cc sowie Eingang/Arbeitsfläche (iCloud→Dropbox-Abgleich bleibt); nach Ablage wandert die Dropbox-Kopie nach `abgelegt/`. Die Ordner B&S BauKult, Schloss Bronnen und Heubergweg 22 sind Historie. Vorbereitung (Rechte, Probe, Aktenplan v1, Sicherungsspiegel auf die Storage Box) läuft bei cc.

---

## 6. Betrieb

| Thema | Wie |
|---|---|
| Start/Stop/Logs | `systemctl --user …`, `journalctl --user -u …` (Kapitel 3) |
| Deploy / Rückfall | `scripts/deploy.sh <dienst>`; Rückfall automatisch auf LAST_GOOD; Revert per `git revert` + Deploy |
| Push | grün: cc selbst nach Auftragsende (`git -C <repo> push`, Submodule zuerst, dann Workspace-Zeiger); rot: erst nach `/arm push` + Freigabeknopf in Telegram (`scripts/arm-vormerken.ts` meldet an). Report-Zeile `Push: erledigt (Commits …)` bzw. `Push: wartet auf /arm (roter Pfad: …)` |
| cc-Sitzungen | tmux `bikosoc`, `admin`, `design`, `HDCC`; Start `~/bin/start-all-sessions.sh`; Aufträge nur über Inbox-Dateien; eigene Zustellung nur für Präfix `design-` (Sitzung design) und `prompt-admin-` (Sitzung admin), alles andere – auch `nk-` – geht an die Sitzung bikosoc |
| Zugänge | Hauptdatei `~/.config/openclaw/env` (Telegram, M365, Dropbox, Yahoo, Gmail `GMAIL_USER`/`GMAIL_APP_PASSWORD` (App-Passwort, GMX Eltern `GMX_USER`/`GMX_PASSWORD` über `scripts/gmx-einrichten.sh` mit Verbindungstest ohne Inhalte, Owner trägt es selbst ein: `bash scripts/secret-setzen.sh <SCHLÜSSEL>` – Eingabe ohne Echo, jedes druckbare ASCII-Zeichen außer `'` (dann einfach gequotet), Rand-Leerzeichen/`\r` entfernt, Sicherung `env.bak-secret-*`, Rechte 600, Gateway-Neustart), Postgres, Borg, Banking, IBKR, Withings/Oura, Anthropic/OpenAI); 1Password-Service-Account für Timer-Token; Bank-PINs AES-256 in der DB. Inventar vollständig im Faktenreport §7. |
| Ablaufdaten | Codex-Login (Agentenkern) **alle ~10 Tage** erneuern: `ssh -t vps 'bash -lc "codex login --device-auth"'` (zuletzt 28.11., erwartet bis ~08.12.); Claude-Code-Token bis 25.10.2027; TLS automatisch (certbot); Instagram-Token ≤ 60 Tage manuell; M365-Client-Secret-Ablauf unbekannt *(nicht verifiziert)* |
| Überwachung | **Eine Quelle:** `src/shared/lebenszeichen` prüft jeden Dienst live (systemd-Unit aktiv + HTTP: Core, Dashboard, Banking FinTS, PDF-Worker, n8n, Postgres, Trading, IB Gateway) und jede Integration über ihr letztes erfolgreiches Lebenszeichen (Instagram, Withings, Oura, Dropbox, Microsoft 365, rechnung@, Yahoo, Gmail, GMX Eltern: Grenze 3 Tage; FinTS 8 Tage; GMX Eltern zeigt bei jeder Störung den Hinweis, dass GMX IMAP nach längerer Nichtnutzung abschalten kann; Gmail/GMX ohne Schlüssel „pausiert – nicht konfiguriert“, kein Alarm). Zustand nur läuft / gestört / pausiert. Nutzer: Statusseite (`/api/system-status`, auch n8n im Reiter Automatisierung), Health-Monitor alle 5 min (Wechsel auf „gestört“ → Telegram dev; Owner nur bei nötiger Owner-Aktion, mit Anleitung), Tagesprüfung 08:00 (jede Störung als Fehler), Briefing „Jetzt handeln“ (Owner-Aktion). Instagram-Insights und -Beiträge holt der Health-Monitor höchstens alle 20 h lesend (`instagram/abruf-stand.json`). Dazu Smoke-Test bei Deploy und Statusketten-Alarm des Sekretariats. |
| Trading pausiert | Owner-Entscheidung 29.11.2026: Konzept überzeugt nicht, keine Zeit; Wiederaufnahme frühestens 2027. Schalter `TRADING_PAUSIERT=true` in `~/.config/openclaw/env` (Modul `src/shared/trading-pause`): kein Trading in Briefing (Voll/Kurz), Wochenbericht, Tagesprüfung, Health-Monitor, Smoke-Test; `/trade…`-Befehle antworten „pausiert“; Dashboard-Reiter „Trading“ ausgeblendet, Statusseite zeigt Trading und IB Gateway als „pausiert“. Code und Daten bleiben; `scan-results.jsonl` liegt gepackt in `artifacts/personal/trading/archiv/`. Xvfb `:1` läuft weiter (Casameta-Login nutzt es). **Wiederanlauf:** (1) `TRADING_PAUSIERT=false` in der env-Datei; (2) `systemctl --user enable --now ibgateway.service openclaw-trading.service`; (3) `scripts/deploy.sh openclaw-gateway` und `scripts/deploy.sh openclaw-dashboard` (lädt den Schalter neu); (4) `/tradestatus` und Dashboard-Reiter „Trading“ prüfen; Paper-Konto vorher in IBKR anmelden lassen (IBC, `config-paper.ini`). |
| Einstieg nach `/clear` (13.12.) | cc liest dieses Handbuch Kapitel 1–4 (Sekretariat 4.2/4.2a), dann die jüngste Übergabe `docs/projekt/cc-Uebergabe-<datum>.md`, `docs/ARCHITECTURE.md` nur bei Bedarf (CLAUDE.md §0). Langfassung der Betriebsautomatisierung, früher CLAUDE.md §8: `docs/ARCHITECTURE.md` §17 |
| Doku im Repo | `executive-agent/CLAUDE.md`, `docs/ARCHITECTURE.md`, `CHANGELOG`; Spiegel in Dropbox `/bikosoc-reports/docs/repo/`; dieses Handbuch als `docs/SYSTEMHANDBUCH.md` und im Dashboard-Tab „System“ |

---

## 7. Regeln und Schutzmechanismen

Kennzeichnung: **[T]** technisch erzwungen · **[A]** Arbeitsregel (nur durch Disziplin von cc/Chat gesichert).

| Regel | Inhalt | Stand |
|---|---|---|
| Rote Zone / `/arm` | Push roter Pfade, Migrationen, Hooks, Secrets nur nach `/arm` durch den gebundenen Owner (900 s, einmalig); harte Sperren für `rm -rf`, `DROP`, `TRUNCATE`, `git push --force` u. a. | **[T]** Hook `deny-destructive.sh` + `red-zone.conf` |
| C2 DB-Schreiben | nur mit Freigabewort, vorher Dump, Rückweg im Report | **[A]**; im Dashboard-API zweistufiges Freigabe-Gate mit Tokens **[T]** |
| Zustandsausgang (10.12.) | „Ruhen lassen“ nur mit Bedingung + Wiedervorlage; Stundenlauf weckt bei erfüllter Bedingung/Datum; „freigegeben“ endet mit dem cc-Report; neue Post während des Auftrags steht am Auftrag (`waehrendAuftrag`, seit 14.12.2026 Umbau Stufe 2), Ablauf ohne Report folgt in Stufe 4 (Kapitel 4.2) | **[T]** (`ruhen.test.ts`, `ruhen-db.test.ts`, Dashboard-Tests) |
| Wartet mit Termin (11.12.) | „wartet“ nur mit worauf + Termin; eigene Liste statt „Für Sie“; Wecken bei Eingang oder am Termin; cc-Rückmeldung ohne Owner-Aufgabe → wartet (Kapitel 4.2a) | **[T]** (`warten.test.ts`, `warten-db.test.ts`, Dashboard `sekretariat-fristen.test.mjs`) |
| Lastschrift-Wartelogik (14.12.) | angekündigte Lastschrift/Erstattung ohne Umsatz → „wartet“ bis Fälligkeit; Zahlungsabgleich weckt mit Gegenkonto; Termin + 3 Tage → „Lastschrift nicht eingegangen“ (Kapitel 4.2a) | **[T]** (`lastschrift-warten.test.ts`) |
| Wartet-Knopf (14.12.) | „Wartet…“ = eigener Kasten Worauf/Termin/„Auf wartet setzen“, ein Klick setzt den Status, Marke „Wartet: … bis …“ (Kapitel 4.2a) | **[T]** (Dashboard `sekretariat-wartet-knopf.test.mjs`) |
| Kalender nur per Häkchen (11.12.) | Kalendereintrag nur mit Häkchen; bei Art d an die Freigabe-Kennung gebunden; Vorwarnung 14 Tage vorher einmal (Kapitel 4.2a) | **[T]** (`fristinfo.test.ts`, `akte-kalender-db.test.ts`, Dashboard `sekretariat-fristen.test.mjs`) |
| Bewegung ↔ Vorgang (10.12.) | Bewegungen > 100 € ohne Vorgang sichtbar; Kartenausgleich und eigene Umbuchungen keine Ausgabe (Kapitel 4.2) | **[T]** (`bewegungen.test.ts`) |
| Zahlungsquellen (10.12.) | Register + Bankordner-Lauf (Karte …3125, PayPal, Revolut) + 14-Tage-Aufforderung (Kapitel 4.2) | **[T]** (`quellen.test.ts`, `fremd-csv.test.ts`) |
| Pflichtdaten (10.12.) | Freigabe mit Geldbezug: fehlende Betrag/Gegenkonto/Beleg sichtbar, nur mit Bestätigung (Kapitel 4.2) | **[T]** (`pflichtdaten.test.ts`, `akte-db.test.ts`) |
| Eigene Artefakte (10.12.) | In cc-Report genannte Datei in /Austausch/ und Aufträge mit QUELLE-Kopf werden keine Vorgänge (Kapitel 4.2) | **[T]** (`eigene-artefakte.test.ts`) |
| Regression aus Owner-Korrekturen (10.12.) | Punkt 7: 61-Mail-Satz + je Owner-Korrektur (Dashboard `dashboard:*` bezug/korrektur/statuswechsel, Chat/Telegram über `korrekturen.jsonl`) erste und letzte Mail des Vorgangs als Fall; Soll = korrigierte Akte. Lauf `scripts/sekretariat-regression.ts` (nur lesend, Kostendeckel, Report `report-sekretariat-regression-*`); Fälle/Läufe in `artifacts/personal/sekretariat/regression/` (PII, nie im Repo). Gate `regression-gate.test.ts` in `npm test`/deploy.sh: rot, wenn für den aktuellen Stand von ki/schema/kontext/nummern/korrektur kein Lauf über Schwelle (Objekt 0,90, Vorgang 0,72) vorliegt | **[T]** (`regression.test.ts`, `regression-gate.test.ts`) |
| Wochenkennzahlen Montagsbriefing (10.12.) | Punkt 8: montags eine Zeile „📏 Qualität (Woche)“: ruhend ohne Bedingung, offen ohne Schritt, Bewegungen ohne Vorgang, Quellen überfällig, Owner-Korrekturen 7 Tage, Fehlklassifikationen (bezug/korrektur + Korrekturen mit Objekt/Element) mit letzter Regressionsquote (`sekretariat/qualitaet.ts`) | **[T]** (`qualitaet.test.ts`) |
| Privatausgaben/Burn Rate (11.12.) | Regelwerk Runde 3 fest nach Händler, Zählregeln (Kartenausgleich, eigene Konten, PayPal Bankseite, Erstattung mindert Kategorie), Owner-Korrektur = Händlerregel, Montagszeile „💶 Privat“ (`sekretariat/privatausgaben.ts`) | **[T]** (`privatausgaben.test.ts`) |
| Timer aus Deploy-Stand (10./11.12.) | Elf Timer über `scripts/aus-deploy.sh` aus LAST_GOOD, fail-closed; seit 11.12. auch die vier Inbox-Timer (C7) (Kapitel 4.5) | **[T]** (`aus-deploy.test.ts`, `aus-deploy-inbox.test.ts`) |
| Eigene Ablagen (10.12.) | cc legt Dateien nach SharePoint/Dropbox nur über `scripts/eigene-ablage.ts` ab; Stundenlauf überspringt vermerkte Dateien (Kapitel 4.2) | Erkennung **[T]** (ID/Hash, Tests); Nutzung des Skripts **[A]** |
| Freigabewörter | `Freigabe Vorgang <Kurz>`, `Freigabe Mail …`, `go bikosoc <report>` – Chat gibt sie als Auftrag an cc | **[A]** |
| Herkunft / Chat-Aufträge (10.12.) | Kopfzeile `QUELLE:` je Inbox-Auftrag (Kapitel 4.1); Chat-Aufträge dürfen DB-Schreiben, Löschen und Code nur mit wörtlich zitiertem Owner-Freigabewort, sonst nur lesen, prüfen, Entwürfe | Kennzeichnung **[T]** (Inbox, Tests); Freigabewort-Prüfung **[A]** – cc kann nicht prüfen, ob das Zitat echt ist |
| Feld „Hans Dampf“ (13.12.) | Allgemeiner Owner-Auftrag aus dem Sekretariat, `QUELLE: Dashboard-Owner`; wie Terminal, aber ohne Code/Commit/Deploy (Kapitel 4.1) | Kennzeichnung **[T]** (`hans-dampf.test.ts`); Code-Verbot **[A]** – Regel an cc |
| Mails nie senden (§0g) | cc und Chat erzeugen nur Entwürfe; der Owner sendet | **[A]**; Stundenlauf und Briefing lesen technisch nur **[T]**; `/draftsend` im Gateway kann technisch senden – **Abweichung** |
| Absender A/B (28.11.) | A = Jürgen Bickel (Bescheide, Verträge, Kündigungen, Behörden, Anwalt, Bank, Vermögen, Familie, Mieter); B = „Hans Dampf – Agent von Jürgen Bickel“ aus `hans.dampf@bikolino.com` (Routine, Owner in BCC; Signatur seit Owner-Korrektur 29.11.2026 nur diese eine Zeile, kein KI-Hinweis, Antworten an hans.dampf@). Jeder Entwurf gekennzeichnet (`absender:` im Reportkopf); Standard B; Probephase nur Entwurf | **[T]** Modul `absender`, 47 Tests, deployt 28.11. |
| C1 Test-DB | Tests nur gegen `openclaw_test_*`; seit 08.12.2026 verweigert der gemeinsame Pool (`shared/db`) unter jedem Testlauf (`OPENCLAW_TEST=1` oder `NODE_ENV=test`) jede andere Datenbank — auch bei direkt gestartetem `bun test` (Anlass: Testvorgänge in der Produktiv-Akte vom 04.12.2026) | **[T]** Pool-Sperre + db-guard |
| C5 Sensibles | Mieter nur als „Mieter <Objekt> <Wohnung>“, IBAN nur Endziffern, keine Gesundheitsdaten an KI | Maskierung **[T]** nur in Sekretariatsausgaben; cc-Reports ungefiltert **[A]**; `sensitive`-Filter im Watcher fehlt |
| C7 Code | nur mit Tests, Review, Smoke, Deploy | **[A]**; Deploy-Gate **[T]** für Dienste, nicht für Timer-Skripte |
| Löschen | Dropbox-Adapter ohne Löschfunktion (nur Verschieben); Postfächer nur lesen/verschieben | **[T]** im Adapter; `rm <datei>` einzeln nicht gesperrt |
| Deckel | 60 KI-Bewertungen/Stunde; 1,50 $ je Vorlauf; 1 Report/min | **[T]** |
| Briefing | Kurzfassung ≤ 25/12 Zeilen, „Jetzt handeln“ ≤ 5, NK nur Zähler, Stundenlauf stumm; seit 29.11. Telegram-Diät: Dringend je Vorgang einmal (Frist ≤ 3 Tage oder ≥ 5.000 € mit Frist, > 100.000 € unplausibel), Abend = Delta, Zombies ruhen nach 3 Briefings, Zuordnungsfragen nur Zähler, Banking eine Zeile je Bank, Tageslicht-Karte als Foto (Kapitel 4.3) | **[T]** im Code; Dringend zählt Überfälliges nicht und nimmt jeden Betrag in den Fakten der neuen Elemente, nicht nur Rechnungsbeträge |
| Zusammenarbeit (§0–§0h) | Gesamtpaket bis Checkpoint, Selbsterinnerung +10 min, jeder Mailvorschlag sofort als Entwurf, Befehle als Codeblock, Übergabe nur auf Wort, Jobs nur über Inbox, sprechende Kurzbezeichnungen | **[A]**, `Zusammenarbeit-bikosoc.md` |

---

## 8. Risiken, Schulden, Entscheidungen

### 8.1 Risiken (aus dem Faktenreport, Priorität nach Wirkung)

| # | Befund | Wirkung | Empfehlung |
|---|---|---|---|
| 1 | Codex-Login läuft alle ~10 Tage ab (zuletzt erneuert 28.11.) | Telegram-Dialog und Agentenläufe stehen | Erinnerung 2 Tage vorher; prüfen, ob der Refresh-Token automatisch greift |
| 2 | HDCC-Prompt-Inbox zielt auf tmux `HDCC:claude`, Fenster heißt `HDCC:bot` | HDCC-Aufträge bleiben liegen | Einzeiler-Fix (HDCC-/ADMIN-Chat) |
| 3 | Telegram-Bot-Token im Klartext im eingesetzten Backup-Skript; Repo-Fassung ohne `trap ERR` | Secret außerhalb der Env | bereinigte Fassung mit Fehler-Trap einspielen, Token rotieren (ADMIN) |
| 4 | `/draftsend` kann Mails senden; Regel „nie senden“ nur Arbeitsregel | Verstoß technisch möglich | Befehl entfernen oder auf `assertBoundOwner` + Owner-Bestätigung begrenzen |
| 5 | Backup ohne Repos, bikosoc-spec, inbox, Env, Hooks; kein Restore-Test | Datenverlust bei VPS-Ausfall, ungepushte Commits weg | Backup-Umfang erweitern, monatlicher Restore-Test |
| 6 | bikosoc-DB im Postgres-Container des n8n-Stacks | `docker compose down` n8n = bikosoc ohne DB | eigener Postgres-Dienst oder Compose trennen |
| 7 | Timer-Skripte umgehen Deploy-Gate | ungetesteter Code läuft stündlich | Timer auf `dist/` oder Deploy-Marker umstellen |
| 8 | Regel ≠ Code: C5-Filter, Dringend-Regel, fehlende `vorgaenge`-Tabellen, fehlende Spec-Datei im Repo | Handbuch darf diese Regeln nicht als erzwungen darstellen | mit Datenmodell-Erweiterung erledigen |
| 9 | Offene Fixes: KSK-Sperrschutz, Mieter-Anrede („Herr“ als Nachname) | KSK-Sperre bei nächstem Fehler; falsche Maskierung | Freigabe `Fix KSK-Sperrschutz Mieter-Anrede` |
| 10 | Altlasten: 7 Env-Kopien mit Secrets, Token-Restdateien, 2 Test-DBs, `scan-results.jsonl` 368 MB ohne Rotation, `/oura/callback` ins Leere, selbstsigniertes Zertifikat `bikobickel.de` | Pflege | Aufräum-Auftrag (ADMIN) |

### 8.2 Entscheidungsprotokoll (ADR-Kurzform)

| Datum | Entscheidung | Begründung |
|---|---|---|
| 17.10.2026 | Boot Cranchi T43 als Eintrag im Fuhrpark, keine eigene Asset-Tabelle | vorhandene Struktur nutzen |
| 27.10.2026 | Neuheiten-Sekretariat in fünf Stufen, „Intelligenz statt Stichwörter“, Sicherstellen-Pflichten | Owner muss an nichts denken, was in Postfächern/Ablagen ankommt |
| 07.11.2026 | Vorlauf-Suche 15 min vor jedem Briefing; Reise muss im Kalender stehen; Volksbank mit Erinnerung statt Auto-Sync (4e) | falsche „nicht gesendet“-Meldung, fehlende Reise, Volksbank-Fehlversuche |
| 15.11.2026 | Telegram-Kurzfassung (≤ 25/12 Zeilen), NK nur Zähler, Stundenlauf stumm, Briefing nach Ortszeit | Kanal überfrachtet |
| 26.11.2026 | Report-Ordner aufgeräumt, automatische Ablage täglich 03:00 (> 7 Tage) | Überblick |
| 28.11.2026 | Eine Datenbank für alle Rechtsträger; sechs Erweiterungen (mandanten, dokumente, vorgaenge, vertraege, kontakte, reisen); zweistufiger Aktenplan; Bestand nicht umbenennen | professionelle Ablage ohne neues System |
| 28.11.2026 | bikosoc = Vorerfasser, Doris = Kontrolleurin (DATEV Unternehmen online); Pilot Monatsstapel November für bikolino, La Perla, Sängerheim (Entwurf an Doris) und privat (nur Owner); TobaGrown Inc. und Kanzlei Heni außen vor | Owner will nicht mehr hinterherlaufen; GoBD-Festschreibung bleibt bei Person |
| 28.11.2026 | Zwei Absender: A Jürgen Bickel, B „Hans Dampf – Assistenz von Jürgen Bickel“ (Postfach vorhanden, Signatur freigegeben) | Fehlrisiko bei Mails im Namen des Owners senken; Transparenz (EU-AI-Act Art. 50) |
| 28.11.2026 | Leitablage SharePoint; Dropbox = Kanal und Eingang | Archiv (67 GB, Struktur) liegt bereits dort |
| 28.11.2026 | Systemhandbuch v1 mit Doku-Gate; Veröffentlichung im Repo und als Dashboard-Tab „System“ | Organisation war für Owner und Dritte nirgends einsehbar |
| 29.11.2026 | Eine Lebenszeichen-Quelle für alle Dienste und Integrationen; nur läuft / gestört / pausiert; Störung → dev, Owner nur mit Owner-Aktion | Statusseite zeigte monatealte „unbekannte“ Zustände; Instagram war unbemerkt tot |
| 29.11.2026 | Trading pausiert (Paper): Dienste gestoppt, Reiter ausgeblendet, Thema aus Briefing/Telegram/Prüfungen; Pause statt Rückbau, Schalter `TRADING_PAUSIERT` | Owner: „Mir gefällt das ganze Tradingkonzept nicht und ich habe aktuell keine Zeit dafür.“ Wiederaufnahme frühestens 2027 |
| 29.11.2026 | Beteiligungsstruktur als Datei `investments.json` (Schema beteiligungsstruktur-v1) statt alter Investment-Liste; Dashboard-Reiter „Private Equity“ nur lesen (Organigramm + Tabelle + offene Punkte), Pflege per Freigabe; Heubergweg 22 und Schloss Bronnen nicht im Schaubild | Owner-Freigabe 16:12 nach Schritt 1; spätere Übernahme in `mandanten`/`beteiligungen` ohne Umbau |
| 29.11.2026 | Signatur B nur noch „Hans Dampf – Agent von Jürgen Bickel“ (auch Anzeigename und OWA-Signatur); kein KI-Hinweis-Satz, keine Rückfragen-Zeile; Antworten an hans.dampf@ | Owner-Korrektur 16:21–16:22, fest vereinbart |
| 08.12.2026 | Alle Postfächer vollständig: Spam/Papierkorb (nur zweites Netz, außer Verlauf zu einem Vorgang) bei M365, Yahoo (alle Ordner), Gmail, GMX; eigene Antworten aus Gesendet aller Postfächer, auch bei freigegebenen Vorgängen | Owner-Befund Ontrack: Versand aus Yahoo nicht erkannt |
| 08.12.2026 | `secret-setzen.sh` nimmt Sonderzeichen (z. B. „!“) an: einfach gequotet gespeichert, Rand-Leerzeichen/`\r` entfernt, Ablehnung nur mit Art und Position | Owner-Befund 10:51: GMX-Passwort mit „!“ abgelehnt |
| 08.12.2026 | GMX-Postfach der Eltern (klaus.bickel@/waltraud.bickel@, ein Login) als Quelle `gmx` des Stundenlaufs und der Vorlauf-Suche, nur lesend; Familien-Vorgänge mit Mandant `familie`, nie Buchhaltung; Statuszeile „GMX Eltern“ | Owner-Auftrag 09:37: Owner verwaltet die Angelegenheiten seiner Eltern |
| 29.11.2026 | rechnung@bikolino.com (Rechnungseingang, Graph) und das private Gmail-Konto des Owners (IMAP, nur „Alle Nachrichten“ = jede Mail einmal) als Quellen des Stundenlaufs, nur lesend, Start 22.11.2026; Gmail aktiv erst mit App-Passwort | Owner-Auftrag 17:42: beide Postfächer waren unüberwacht |
| 29.11.2026 | Bereich Familie: Volksbank-Fremdkonten getrennt mitgeführt (eigene Ablage statt `banking_transactions`, Konten bleiben archiviert mit `account_type 'familie'`), Reiter „Familie“, Monatszeile im Abendbriefing am 1., Hinweise als Sekretariat-Vorgänge | Owner-Auftrag 18:13; Auswertungen lesen `banking_transactions` teils ohne Kontofilter — getrennte Ablage schließt Vermischung konstruktiv aus |
| 03.12.2026 | Sekretariat: Original jedes Elements im Vorgang öffnen; Delegieren an Doris/Matthias/Thomas mit oder ohne Entwurf; Fahrzeuge/Kfz-Verträge nur noch über Kennzeichen, FIN, Police | Owner 03.12.2026: „das Schreiben, um das es geht, auch öffnen können“, „eine Rechnung zwei Fahrzeugen zuzuordnen ist nicht richtig“, Delegieren mit und ohne Benachrichtigung, danach sortieren |
| 05.12.2026 | Reiseteilnehmer-Register als Dateiablage auf dem Server (Modul `reiseteilnehmer`), getrennt vom Reise-Format; Pass- und Vielfliegerdaten nur im Dashboard hinter Anmeldung, nie in Kanäle nach außen | Owner-Auftrag 05.12.2026 mit Planfreigabe; Reisedateien laufen über Dropbox/Chat und dürfen keine Passnummern tragen |
| 03.12.2026 | Sekretariat-Akte in Postgres, Vorgangsverwaltung im eigenen Dashboard (Pilot: Antwortentwürfe); Freigabe einmalig und an den gesehenen Stand gebunden (vorhandene Middleware `approval.ts`); alte Vorgänge ohne Frist > 30 Tage „ruhend“ | Owner-Zielbild 03.12.2026 (alle fünf Entscheidungen Ja); externe Werkzeuge hätten die Akte verdoppelt |
| 07.12.2026 | Belegautomatik: eindeutige Objektrechnungen und Bankvorschläge bucht der Stundenlauf selbst; Kostenart nur aus Regel oder einheitlicher Historie, nie aus der KI allein; Rückgängig archiviert | Owner: „Alles, was eindeutig identifizierbar ist, muss automatisch behandelt werden“; Plan-Freigabe 07.12.2026. Die Kostenart verschiebt Geld zwischen Mietern, deshalb keine KI-Schätzung |
| 07.12.2026 | KI-Kostenart: Reicht die Regel nicht, bestimmt die KI die Kostenart aus dem ganzen Rechnungstext und teilt Jahresabrechnungen nach Zeilen auf; Antwort deterministisch geprüft; unsicher → nicht umlagefähig, „Kostenart prüfen“ | Owner: „KI-Kostenart ok“. Ohne KI blieb der Großteil offen (Probelauf: 1 von 58); im Zweifel trägt kein Mieter die Kosten, die NK-Vorschau zeigt die Marke |
| 13.12.2026 | Zahlung, Beleg, Schluss: feste Schlussregel ohne KI; Betrag nur, wenn wörtlich im Beleg und Netto + USt = Brutto (ZUGFeRD zuerst, Scans als Bild gelesen); Beinahe-Treffer mit Ja/Nein; Rückwärtsprüfung von der Bank aus; Rückblick-Test als Deploy-Gate | Owner: „ja, alle vier Bausteine bauen und ausrollen“; Befund Holzmanufaktur R26.0234 (Scan, berechneter Betrag, Zahlung nicht erkannt) |
| 14.12.2026 | Objekt = Leistungsort (Anschluss-/Liefer-/Verbrauchsstelle), nie Postanschrift; Vertrag mit ungekürzten Merkmalen vor KI; Owner-Objektwechsel zieht Titel, Kurzname, Freigabe mit, Kommentar löst Einzelprüfung aus (kein Auftrag) | Owner 14.12.2026 14:38 „a und b“; Befund Telekom Festnetz …0708: Rechnungsadresse Zelterweg 5 → ZZ5, Anschluss abc-raum, Owner-Zuordnung blieb ohne Wirkung |
| 29.11.2026 | Banking-Reiter nach Kontoinhaber gruppiert (je Bank Zwischenüberschrift und Zwischensumme, Darlehen am Gruppenende und nicht in der Summe, unten eine Zeile je Inhaber über alle Banken). Inhaber = `banking_accounts.owner_name`; der Sidecar liefert ihn beim „Bank verbinden“ aus den UPD (HIUPD) und füllt **nur leere** Felder (Audit `account.owner_from_fints`), ohne Inhaber Gruppe „Zuordnung offen“ | Owner-Auftrag 19:36; Inhaber nie aus Bezeichnung raten — einzige Ableitung: Inhaber Jürgen Bickel + Mietkonto/Immobilien/Stromkonto → „Jürgen Bickel – Immobilien“ |
| 29.11.2026 | Telegram-Diät: Dringend je Vorgang einmal (Merker) und nur echt; Abend = Delta; „Jetzt handeln“-Punkte ruhen nach 3 Briefings (Gedächtnis `briefing/telegram-diaet.json`); Zuordnungsfragen nur Zähler; Banking eine Zeile je Bank; Tageslicht-Karte des Dashboards als Telegram-Foto mit Briefing als Bildunterschrift (gleiche Komponente, headless) | Owner-Befund 29.11.: 16 Bot-Nachrichten an einem Tag (7 Dringend mit Wiederholungen und Fehlalarmen, 6 Banking à ~20 Zeilen, Morgen und Abend mit identischer Liste); Freigabe 22:05, Zielwert ≤ 4/Tag |
| 01.12.2026 | Aktenplan v1 freigegeben (Ebene 1 Nummernordner, Sachgruppen 1–8, bikolino 9-Personal; Bestand nur zuordnen; `Scans/` einziger Eingang, Einsortieren nur nach Freigabewort; Health außerhalb KI); FoTA und Shark als private Kontexte | Owner 10:37 „Freigabe Aktenplan v1“; Schreibprobe SharePoint am selben Tag bestanden |
| 01.12.2026 | cc pusht grüne Commits selbst (alle vier Repos); Rote Zone unverändert nur nach `/arm push` + Freigabeknopf; Report-Zeile „Push:“ statt Push-Anleitung an den Owner | Owner 09:16: „Grüne Commits kann er selbst pushen.“ — `/arm` war für grüne Commits ein Durchwink-Schritt; nicht gepushte Commits sind ungesichert (Risiko 5) |
| 01.12.2026 | Global Snow Monitor als integriertes Modul `snow` (eigene Tabellen `snow_*`, eigener Timer, Reiter „Snow Monitor“) statt eigenständiger Anwendung; nur freie Quellen mit API (Open-Meteo ECMWF/GFS/ICON, ERA5, SNOTEL, SLF, JMA, EAWS, avalanche.org, Avalanche Canada, NOAA CPC), kein Auslesen von Webseiten; Bewertung deterministisch, KI nur optionale Einordnung; Snow Briefing standardmäßig als Zeile im Morgenbriefing, Powder Alerts als eigene Nachricht (max. 2/Tag) | Owner-Auftrag 30.11.2026; einfachste robuste Lösung ohne neue Infrastruktur und ohne laufende Kosten; Telegram-Diät |
| 29.11.2026 | Abweichender Kontoinhaber laut Bank wird gemeldet statt überschrieben: `banking/inhaber.ts` vergleicht beim „Bank verbinden“ den Bankwert mit dem gespeicherten Inhaber (Schreibweise normalisiert, auch KSK „Nachname / Vorname“), Ablage `artifacts/personal/banking-inhaber/abweichungen.json`, Audit `account.owner_mismatch`, Abschnitt 8 im Banking-Wochencheck, je Abweichung einmal; PATCH Inhaber = bestätigt bzw. behoben | Owner-Freigabe 20:09 „go Inhaberabweichung melden“; kein Schema-Umbau |
| 14.12.2026 | Eigene Yahoo-Antwort ohne Verlauf und ohne cc-Entwurf: Zuordnung über Betreff-Kern und Absender als Empfänger, nur bei genau einem offenen Vorgang | Owner-Befund ads-tec case 2985: Antwort aus Yahoo nicht erkannt |

### 8.3 Glossar

cc = Claude Code auf dem VPS (ausführender Agent) · Inbox-Job = Auftragsdatei in Dropbox `inbox/` · Report = `report-*.md` mit YAML-Kopf · Quittung = `report-prompt-inbox-*` (Annahme, kein Ergebnis) · Freigabewort = Owner-Text, der eine vorbereitete Aktion auslöst · Rote Zone = Pfade/Befehle, die `/arm` brauchen · Vorgang = Akte des Sekretariats (Mails + Dokumente + Buchungen + Fristen) · Zuordnungsfrage = vorbereiteter Vorschlag des Sekretariats zur Owner-Entscheidung · Mandant = Rechtsträger (privat oder Gesellschaft) · Leitablage = der eine Ort, an dem Dokumente dauerhaft liegen.

---

## Anhang A – Prüfliste für das Doku-Gate

Der Test `src/modules/docs-mirror/__tests__/systemhandbuch.test.ts` prüft bei jedem `npm test` (also auch beim Deploy), dass jeder systemd-Timer aus `scripts/systemd/` und jeder Taktgeber im Gateway (`g.__ea_…Registered` in `index.ts` und den Modulen) hier genannt ist und dass dieses Handbuch nicht älter ist als die letzte Migration. Neuer Timer oder Taktgeber ohne Eintrag hier = roter Test.

| Art | Name | im Handbuch |
|---|---|---|
| Timer | `prompt-inbox`, `dropbox-inbox` | 3.2 |
| Timer | `mail-eingang`, `mail-register`, `reise-import` | 3.2 |
| Timer | `neuheiten-stunde`, `neuheiten-vorbriefing` | 3.2, 4.2 |
| Timer | `banking-wochencheck` | 3.2, 4.4 |
| Timer | `docs-mirror` | 3.2 |
| Timer | `snow-lauf` | 3.2, 4.3a |
| Timer | `openclaw-backup-daily`, `openclaw-backup-weekly`, `openclaw-backup-monthly` | 3.2, 4.6 |
| Timer | `montagslauf-auswertung` | Altlast, einmalig 12.10.2026, deaktiviert |
| Timer (nur auf dem VPS, nicht im Repo) | `openclaw-sharepoint-sync`, `openclaw-nk-obligations-daily`, `hdcc-prompt-inbox`, `hdcc-dropbox-inbox` | 3.2 bzw. HDCC |
| Taktgeber | `__ea_briefingSchedulerRegistered` | Morgen-/Abendbriefing (3.2, 4.3) |
| Taktgeber | `__ea_bankingWeeklySyncRegistered` | Montagsabgleich Mo 13:00 (3.2, 4.4) |
| Taktgeber | `__ea_bankingReminderRegistered` | nur initialisiert, kein Taktgeber dahinter (Altlast; die Volksbank-Erinnerung läuft im Montagsabgleich, 4.4) |
| Taktgeber | `__ea_reportAblageRegistered` | Report-Ablage 03:00 (3.2) |
| Taktgeber | `__ea_reportWatcherRegistered` | Report-Watcher (3, 4.1) |
| Taktgeber | `__ea_dailyHealthRegistered` | Tagesprüfung 08:00 (6) |
| Taktgeber | `__ea_healthSyncTimerRegistered` | Health-Sync Withings/Oura 01:00, 13:00, 19:00 |
| Taktgeber | `__ea_weeklyHealthReportRegistered` | wöchentlicher Gesundheitsbericht |
| Taktgeber | `__ea_mailScannerRegistered` | Mail-Scanner/Zählerimport alle 30 min |
| Taktgeber | `__ea_memorySweepRegistered` | Gedächtnis-Extraktion alle 60 s |
| Taktgeber | `__ea_waitNotifierRegistered` | Wait-Notifier (cc wartet) alle 30 s |
| Taktgeber | `__ea_auditReminderRegistered` | Monats-Audit-Erinnerung am 1. 09:00 |

