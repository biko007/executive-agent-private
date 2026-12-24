# Aktenplan v1 – Leitablage SharePoint

**Freigegeben:** Owner 01.12.2026 10:37 („Freigabe Aktenplan v1“). Grundlage: `report-leitablage-sharepoint-vorbereitung-20261128.md`, Abschnitt 2.
Ablage: SharePoint-Site „bikolino GmbH“ (`/sites/dms`), Bibliothek „Dokumente“.

## Regeln

- **Ebene 1** = Nummernordner wie heute (Mandant/Objekt/Projekt). Keine neuen Ebene-1-Ordner ohne Owner-Freigabe.
- **Ebene 2** = feste Sachgruppen: `1-Vertraege`, `2-Rechnungen`, `3-Versicherung`, `4-Behoerden-Steuer`, `5-Bank`, `6-Korrespondenz`, `7-Technik-Wartung`, `8-Sonstiges`; nur bei `2-bikolino GmbH` zusätzlich `9-Personal`.
  Neue Ebene-2-Ordner entstehen erst mit der ersten Datei, keine leeren Gerüste.
- **Bestand** wird nur im Register zugeordnet, **nicht verschoben, nicht umbenannt**.
- **Eingang:** `Scans/` bleibt der einzige Eingang. Neue Scans werden **nur nach Freigabewort** einsortiert (verschieben, nie kopieren oder löschen).
- **Dateiname:** `jjjj-mm-tt_<Kürzel> <Inhalt>.pdf`.
- **`P R I V A T/Health`** (Gesundheitsdaten) wird wie jede andere Ablage verarbeitet (seit 22./24.12.2026, Owner: keine Sonderbehandlung nach Datenart).
- Historie (nur lesen, keine Sachgruppen): `4-B&S BauKult GmbH`, `7-Schloss Bronnen`, `9-Heubergweg 22`, `P R I V A T`, `Scans/ScannerPro`, `P R I V A T/SCANS`.

## Ebene 1 → Mandant, Kürzel

| Ebene-1-Ordner | Mandant | Kürzel | Status |
|---|---|---|---|
| 1-Sängerheim Holding GmbH | Sängerheim | SH (Vorschlag) | aktiv |
| 2-bikolino GmbH | bikolino | BIK (Vorschlag) | aktiv, mit 9-Personal |
| 3-La Perla GmbH | La Perla | LAP (Vorschlag) | aktiv |
| N24 | La Perla | N24 | aktiv |
| 5-L19 | privat | L19 | aktiv |
| 6-Marktgasse 24 | privat | MG24 | aktiv |
| 8_Jürgen Bickel privat | privat | JB | aktiv |
| 9.1-PV Zelterweg | privat | ZZ5 | aktiv |
| 9.2 Daimlerstr. 4 | privat | D4 | aktiv |
| 10-TobaGrown Inc | Beteiligung (über Sängerheim) | – | ruhend |
| 11-S28 | privat | S28 | aktiv |
| 12-I83 | privat | I83 | aktiv |
| FoTA | privat, Kontext **FoTA** | FoTA | aktiv bis 31.12.2026 (Kassier), danach Historie |
| 13-Familie | familie (Eltern Klaus und Waltraud Bickel) | FAM (Vorschlag) | aktiv seit 17.12.2026 (Owner: „Ordner Familie mit Unterordner Mama anlegen. Dort alles was meine Eltern angeht ablegen.“); alles zu den Eltern in `13-Familie/Mama`, ohne Sachgruppen-Unterordner; Bibliothek bikolino GmbH/Dokumente |
| IT, Sonstiges | bikolino (vermutlich) / – | – | 8-Sonstiges |

Feste Kürzel des Owners: JB, MG24, L19, N24, ZZ5, S28, D4, D37, I83, YY. Vorschläge bis zur Bestätigung: MG22, MX, 911, SH, BuS, IHK, KSK, LKH.

- **YY** = „keinem Projekt zuzuordnen“ (objektübergreifend oder privat ohne Projekt). Ablage unter `8_Jürgen Bickel privat`, Sachgruppe nach Inhalt. Ausnahme: Dateien im Monatsstapel einer Gesellschaft (`Scans/Austausch_SP/Buchhaltung …`) bleiben dort.
- **D37** = Haus in Tuttlingen, das nicht dem Owner gehört; er verwaltet und unterstützt es. Wird als Projektkürzel geführt. Einen Ebene-1-Ordner gibt es nicht; er wird erst bei Bedarf nach Owner-Freigabe angelegt.
- Quelle: Owner-Nachtrag 29.11.2026 00:00. Die Liste ist nicht abschließend.

## Kontexte (Owner-Angaben 01.12.2026)

| Kontext | Bedeutung | Zuordnung |
|---|---|---|
| **FoTA** | Friends of TowerAteliers e.V., Kunstverein. Owner ist Mitglied und **Kassier bis 31.12.2026**, ab 2027 Ehrenmitglied. | privat (`8_Jürgen Bickel privat`), Sachgruppe nach Inhalt; eigener Kontext „FoTA“. Betrifft Ebene-1-Ordner `FoTA` (3 Dateien) und `8_Jürgen Bickel privat/FoTA` (8 Dateien). |
| **Shark** | Vorbereitung des Owners auf die Rolle als „Shark“ bei einer Veranstaltung in Berlin. | privat, Sachgruppe `8-Sonstiges` (bei Korrespondenz `6-Korrespondenz`). Betrifft `3-La Perla GmbH/Shark` (2 Dateien) – liegt im La-Perla-Ordner, gehört aber zu privat; nicht verschoben. |

## Umsetzung (Reihenfolge)

1. Schreibprobe – erledigt 01.12.2026 (Ordner, Datei, Rücklesen, Papierkorb).
2. Datenmodell-Migration (`mandanten`, `dokumente`, `vorgaenge`, `vertraege`, `kontakte`, `reisen`, Spalte `quickXorHash` in `sharepoint_files`) – Rote Zone, braucht `/arm`.
3. Schreibadapter SharePoint (Upload, Ordnerwahl, Verschieben, Hash-Abgleich, Tests) – ca. 2–3 Arbeitstage.
4. Sekretariat schlägt Mandant/Kürzel/Sachgruppe vor; Ablage nach Freigabewort.
5. Sicherung Variante A (Borg-Repo `sharepoint`, aktive Akte nächtlich, Historie einmalig) – ca. 1 Arbeitstag, unabhängig.
6. Danach Umstellung auf `Sites.Selected` (Owner führt einen vorbereiteten Admin-Befehl aus).

## Regel für Vorschläge und Schreibadapter (Owner 01.12.2026)

- Vorschläge des Sekretariats nennen **keine Dropbox-Ablagepfade** mehr (`/Austausch/…`, `/transfer/…`).
  Belege für die Buchhaltung: Monatsstapel `Scans/Austausch_SP/Buchhaltung JJJJ-MM <Mandant>`;
  alles andere: „Ablage nach Aktenplan v1 (Mandant, Sachgruppe)“. Umgesetzt als Prompt-Regel und
  Sperre (`sekretariat/ki.ts`, `ohneDropboxAblage`).
- Ist der Mandant klar, das Objekt aber nicht, bleibt das Objekt leer (`Vorgang.mandant`); die
  Objektzuordnung entscheidet die Buchhaltung.
- Der Schreibadapter (Schritt 2) übernimmt diese Ziele und ersetzt den Platzhalter `JJJJ-MM <Mandant>`
  durch den konkreten Ordner.
