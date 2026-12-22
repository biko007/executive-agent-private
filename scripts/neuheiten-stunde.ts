#!/usr/bin/env bun
/**
 * Stuendliche Neuheiten: Mails (juergen.bickel@, Yahoo) und Dokumente
 * (SharePoint, OneDrive, Dropbox) — mit Verarbeitungsvorschlag je relevanter
 * Neuheit, gemeinsam gemeldet.
 *
 * Owner-Anweisungen 27.10.2026, 10:26 (Mails) und 10:45 (Dokumentenablagen).
 * Alles nur lesend: kein Lesevermerk, kein Verschieben, kein Loeschen, keine
 * Ablage. Vorschlaege warten auf „Freigabe Mail|Dok <Kennung> <a–f>".
 *
 * Aufruf durch `neuheiten-stunde.timer` (stuendlich, Minute 1 Europe/Berlin; bis 22.12.2026 Minute 7).
 *
 *   bun run scripts/neuheiten-stunde.ts                     Stundenlauf, beide Teile
 *   bun run scripts/neuheiten-stunde.ts --probe             zeigen, nichts schreiben, nichts melden
 *   bun run scripts/neuheiten-stunde.ts --nur mail|dokumente
 *   bun run scripts/neuheiten-stunde.ts --nur dokumente --nachlauf
 *        einmalig alle Dokument-Neuheiten seit 18.10.2026 → ~/bikosoc-spec/report-doc-nachlauf-<datum>.md
 *   bun run scripts/neuheiten-stunde.ts --nur mail --nachlauf
 *        dasselbe fuer Mails → report-mail-nachlauf-<datum>.md
 *
 * Keine relevante Neuheit in der Stunde: kein Report, keine Meldung, nur Journal.
 */
import { lastschriftenWarten } from '../src/modules/sekretariat/warten.js';
import { anschaffungenWarten } from '../src/modules/sekretariat/anschaffung.js';
import { ohneAusgang, ausgangAbschnitt, AUSGANG_MARKE } from '../src/modules/sekretariat/altbestand.js';
import { termineFaelligPruefen, terminDringend, type TerminMerker } from '../src/modules/sekretariat/termine.js';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { dropboxZugang, dropboxVollzugang } from '../src/adapters/dropbox-zugang.js';
import { graphGet, graphToken } from '../src/shared/m365/index.js';
import { rueckmeldungen, graphEntwurfSuche, auftraegeAblaufen } from '../src/modules/sekretariat/rueckmeldung.js';
import { aktiverSpeicher, schreibeAbbild } from '../src/modules/sekretariat/speicher.js';
import { ladeRegeln, regelnAnlegenFallsFehlend } from '../src/modules/mail-register/relevanz.js';
import { mailLauf, mailZeile, MAIL_QUELLEN, QUELLE_ANZEIGE, POSTFACH, gmailKonfiguriert, gmxKonfiguriert, quelleEingerichtet, regelnMitEigenenAdressen, type MailLaufErgebnis } from '../src/modules/neuheiten/mail-lauf.js';
import {
  stundenReport, sperre, dropboxText, tabelle, freigabeZeilen, zurFreigabe, KATALOG_ZEILE, zelle, type NeuheitZeile,
} from '../src/modules/neuheiten/bericht.js';
import {
  graphQuelle, dropboxQuelle, verzeichnisQuelle, spiegelZustand, type DokQuelle, type SpiegelZustand,
} from '../src/modules/doc-register/quellen.js';
import { ladeDokRegeln, dokRegelnErgaenzen } from '../src/modules/doc-register/relevanz.js';
import { dokLauf, dokZeile, ABLAGE, pdfErsteSeite, ladeDokRegister, type DokLaufErgebnis } from '../src/modules/doc-register/lauf.js';
import { dokKennung, BILD_ENDUNGEN, endung } from '../src/modules/doc-register/relevanz.js';
import { ladeEigeneAblagen } from '../src/modules/doc-register/eigene-ablage.js';
import { erstelleMailboxZugang } from '../src/modules/mail-register/index.js';
import { nurLesendGraph, dataText } from '../src/modules/mail-register/lesend.js';
import { kurzId } from '../src/modules/mail-register/relevanz.js';
import { hansDampfPostfach } from '../src/modules/absender/index.js';
import { hansDampfEingang } from '../src/modules/absender/eingang.js';
import {
  anthropicClient, ladeKontext, mieterErsetzer, ohneZugangsdaten, ladeKorrekturen, korrekturZeilen, verarbeite, ladeSpeicher, stundenReportSekretariat, dringendAuswahl, dringendGrundstand, betraegeVon,
  vorgangsZeilen, vorgangsTabelle, einzelTabelle, type Element, type LaufErgebnis, type Vorgang, type DringendMerker, type ElementStand,
  /* Eigener Name: `freigabeZeilen` aus neuheiten/bericht (Regel-Lauf) und aus
     sekretariat/bericht (Vorgänge) waren beide unter demselben Namen
     importiert — welcher galt, hing vom Lader ab (Befund 07.11.2026). */
  freigabeZeilen as freigabeZeilenVorgaenge,
} from '../src/modules/sekretariat/index.js';
import { fristAbgleich, type GesendeteMail } from '../src/modules/sekretariat/fristabgleich.js';
import { eigeneAntworten } from '../src/modules/sekretariat/gesendet.js';
import { kontakteLernen } from '../src/modules/sekretariat/kontakt-lernen.js';
import { nichtZugeordnet, nichtZugeordnetZeile } from '../src/modules/sekretariat/nicht-zugeordnet.js';
import { zahlungsabgleich, buchungenNachziehen } from '../src/modules/sekretariat/zahlungsabgleich.js';
import { schlussAbgleich } from '../src/modules/sekretariat/schlussregel.js';
import { anthropicBildLeser, bildAbschrift, bildDateiText } from '../src/modules/sekretariat/belegdaten.js';
import { VektorSpeicher, vektorDatei } from '../src/modules/sekretariat/kandidatensuche.js';
import { einbetten } from '../src/modules/hans-dampf/einbettung.js';
import { gesundheitBefund } from '../src/modules/sekretariat/element.js';
import { bankOrdnerLauf } from '../src/modules/banking/quellen.js';
import { paypalAbgleich } from '../src/modules/banking/paypal-abgleich.js';
import { berichtsDateien } from '../src/modules/sekretariat/eigene-artefakte.js';
import { ladeVertragsObjekte } from '../src/modules/sekretariat/vertrag-objekt.js';
import { aktenpruefung, pruefReport } from '../src/modules/sekretariat/aktenpruefung.js';
import { einzelpruefungenAusfuehren } from '../src/modules/sekretariat/einzelpruefung.js';
import { fremdbuchungenAbgleichen, termineAbgleichen } from '../src/modules/sekretariat/rueckkanaele.js';
import { graphKalenderApi, graphZugangAusEnv } from '../src/modules/reise-import/kalender-graph.js';
import { stammAbgleich, bezuegeAbgleichen } from '../src/modules/sekretariat/bezug.js';
import { firmenBenennen } from '../src/modules/sekretariat/firmennamen.js';
import { erzeugeAbschluesse } from '../src/modules/sekretariat/abschluss.js';
import { belegautomatik, bankvorschlaegeAutomatik, AUTO_START } from '../src/modules/sekretariat/belegautomatik.js';
import { zuordnungsFragen, vorgaengeSeitVorlauf, VORBRIEFING_DECKEL_USD, zahlungsplaeneAktualisieren } from '../src/modules/sekretariat/index.js';
import { sperrFolgenHolen } from '../src/modules/sekretariat/wiederaufnahme.js';
import { ladeSperre } from '../src/shared/ki-sperre.js';
import { pdfAnhaengeText, originalAnsicht, originalDatei, pdfText } from '../src/modules/sekretariat/original.js';
import { stichprobeFaellig, stichprobePruefen, speichereStichprobe, istStill, stichprobeLesen, STICHPROBE_TAGE } from '../src/modules/sekretariat/stichprobe.js';
import { kostenUsd } from '../src/modules/sekretariat/ki.js';
import { leseZeitplan, tagesplan, faelligerVorlauf, ZEITPLAN_ALT_STUNDEN } from '../src/modules/briefing/index.js';
import type { VorbriefingStand } from '../src/modules/briefing/index.js';
import { ImapFlow } from 'imapflow';

const HOME = process.env.HOME || os.homedir();
const PERSONAL = path.join(HOME, '.openclaw', 'workspace', 'artifacts', 'personal');
const MAIL_ZUSTAND = path.join(PERSONAL, 'mail-register');
const DOK_ZUSTAND = path.join(PERSONAL, 'doc-register');
const REGELN = path.join(MAIL_ZUSTAND, 'relevanz.json');
const STUNDEN = path.join(PERSONAL, 'neuheiten', 'stunden');
const SPERRE = path.join(PERSONAL, 'neuheiten', 'stunde.lock');
const SPEC = path.join(HOME, 'bikosoc-spec');
const DROPBOX_REPORTS = '/bikosoc-reports';
const OWNER = 'juergen.bickel@bikolino.com';
/** iCloud-Spiegel vom iMac (Owner 27.10.2026, 10:46), Datenklasse privat. */
const SPIEGEL = path.join(HOME, 'icloud-spiegel');
const SPIEGEL_WARNUNG = path.join(PERSONAL, 'neuheiten', 'spiegel-warnung.json');
const SPIEGEL_ALT_MS = 26 * 3_600_000;
/* Owner-Entscheidung 27.11.2026 „Variante 1“: rund 83 GB sind gewollt — Warnung erst darueber. */
const SPIEGEL_GROSS_BYTES = 120 * 1024 ** 3;

const argv = process.argv.slice(2);
const probe = argv.includes('--probe');
const nachlauf = argv.includes('--nachlauf');
const nur = argv.includes('--nur') ? argv[argv.indexOf('--nur') + 1] : '';
const env = (k: string) => (process.env[k] ?? '').trim();
/* Vorlauf-Suche 15 Minuten vor jedem Briefing (Vorschlag 4a, Owner-Freigabe
   07.11.2026): Timer neuheiten-vorbriefing.timer 06:45 und 20:45 Berlin. */
const vorbriefing = argv.includes('--vorbriefing');
/* Seit 15.11.2026: Timer alle 5 min, die Suche startet nur 15 min vor einem
   Briefing laut Ortszeit-Zeitplan (briefing/zeitplan.ts, Plandatei vom Gateway). */
const nachPlan = argv.includes('--nach-plan');
const VORBRIEFING_ERLEDIGT = path.join(PERSONAL, 'neuheiten', 'vorbriefing-erledigt.json');
const VORBRIEFING_DATEI = path.join(PERSONAL, 'neuheiten', 'vorbriefing.json');
const VORBRIEFING_ZEITLIMIT_MS = 10 * 60_000;
const DATA = 'data@bikolino.com';
const log = (m: string) => process.stdout.write(m + '\n');
const warn = (m: string) => process.stderr.write(m + '\n');

if (nachlauf && !['mail', 'dokumente'].includes(nur)) {
  warn('--nachlauf nur zusammen mit --nur mail oder --nur dokumente');
  process.exit(2);
}

/** Graph-Datei als Bytes — graphGet liefert Text und wuerde ein PDF zerstoeren. */
async function graphRoh(url: string): Promise<Buffer> {
  const token = await graphToken(env('M365_TENANT_ID'), env('M365_CLIENT_ID'), env('M365_CLIENT_SECRET'));
  const r = await fetch(url, { headers: { Authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(60_000) });
  if (!r.ok) throw new Error(`graph content ${r.status}`);
  return Buffer.from(await r.arrayBuffer());
}

/** SharePoint-Dateien gleicher Größe und Endung als Bytes (höchstens 5) — Kopienprüfung nach Inhalt (KI-first, V18). */
async function kopieInhalte(merkmal: string): Promise<Buffer[]> {
  const [groesse, ext] = [merkmal.slice(0, merkmal.indexOf('.')), merkmal.slice(merkmal.indexOf('.') + 1)];
  const { query, closePool } = await import('../src/shared/db/index.js');
  let zeilen: Array<{ drive_id: string; graph_item_id: string }> = [];
  try {
    zeilen = (await query(`select drive_id, graph_item_id from sharepoint_files where missing_since is null and size = $1
      and lower(substring(name from '\\.([A-Za-z0-9]+)$')) = $2 and graph_item_id is not null limit 5`, [Number(groesse), ext])).rows as any;
  } finally { await closePool(); }
  const raus: Buffer[] = [];
  for (const z of zeilen) raus.push(await graphRoh(`https://graph.microsoft.com/v1.0/drives/${z.drive_id}/items/${z.graph_item_id}/content`));
  return raus;
}

/** Laufwerk der SharePoint-Dokumente und Merkmale fuer Kopien — aus dem Index. */
async function ausIndex(): Promise<{ spLaufwerk: string | null; kopien: Set<string> }> {
  try {
    const { query, closePool } = await import('../src/shared/db/index.js');
    try {
      const lw = await query(`select drive_id, count(*) n from sharepoint_files
        where missing_since is null and site_name <> 'OneDrive' and drive_name = 'Dokumente'
        group by 1 order by 2 desc limit 1`);
      const gr = await query(`select distinct size::text || '.' || lower(substring(name from '\\.([A-Za-z0-9]+)$')) m
        from sharepoint_files where missing_since is null and size > 0`);
      return { spLaufwerk: lw.rows[0]?.drive_id ?? null, kopien: new Set(gr.rows.map((r: any) => String(r.m))) };
    } finally { await closePool(); }
  } catch (e: any) {
    warn(`neuheiten: SharePoint-Index nicht lesbar (${e?.message ?? e}) — SharePoint übersprungen, keine Kopienerkennung`);
    return { spLaufwerk: null, kopien: new Set() };
  }
}

async function dokQuellen(): Promise<{ quellen: DokQuelle[]; kopien: Set<string>; fehler: string[] }> {
  const quellen: DokQuelle[] = [];
  const fehler: string[] = [];
  const { spLaufwerk, kopien } = await ausIndex();
  if (env('M365_TENANT_ID') && env('M365_CLIENT_ID') && env('M365_CLIENT_SECRET')) {
    const hole = (u: string) => graphGet(env('M365_TENANT_ID'), env('M365_CLIENT_ID'), env('M365_CLIENT_SECRET'), u);
    if (spLaufwerk) quellen.push(graphQuelle('sharepoint', `/drives/${spLaufwerk}`, hole, graphRoh));
    else fehler.push('SharePoint: Laufwerk nicht bestimmbar');
    quellen.push(graphQuelle('onedrive', `/users/${encodeURIComponent(OWNER)}/drive`, hole, graphRoh));
  } else fehler.push('M365-Zugang fehlt — SharePoint und OneDrive übersprungen');
  const voll = dropboxVollzugang((k) => process.env[k]);
  if (voll) quellen.push(dropboxQuelle(voll.adapter));
  else fehler.push('Dropbox-Vollzugriff fehlt — Dropbox übersprungen');
  /* Der Spiegel ist erst da, wenn der Owner den launchd-Job eingerichtet hat. */
  if (spiegelZustand(SPIEGEL).vorhanden) quellen.push(verzeichnisQuelle('icloud', SPIEGEL));
  return { quellen, kopien, fehler };
}

/**
 * Fruehwarnung: Spiegel aelter als 26 h. Gemeldet hoechstens einmal je 24 h,
 * damit nicht jede Stunde dieselbe Zeile kommt. Liefert die Hinweiszeilen
 * und ob sie einen Report erzwingen.
 */
function spiegelHinweise(z: SpiegelZustand, jetzt: Date, probe: boolean): { zeilen: string[]; erzwingen: boolean } {
  if (!z.vorhanden) return { zeilen: [], erzwingen: false };
  const zeilen: string[] = [];
  let erzwingen = false;
  const gb = (z.groesseBytes / 1024 ** 3).toFixed(1).replace('.', ',');
  if (z.letzterIso && jetzt.getTime() - Date.parse(z.letzterIso) > SPIEGEL_ALT_MS) {
    const zuletzt = ladeJsonSicher<{ gemeldet?: string }>(SPIEGEL_WARNUNG).gemeldet;
    if (!zuletzt || jetzt.getTime() - Date.parse(zuletzt) > 24 * 3_600_000) {
      erzwingen = true;
      if (!probe) {
        fs.mkdirSync(path.dirname(SPIEGEL_WARNUNG), { recursive: true });
        fs.writeFileSync(SPIEGEL_WARNUNG, JSON.stringify({ gemeldet: jetzt.toISOString() }));
      }
    }
    zeilen.push(z.dateien === 0 && z.quelleZeitpunkt !== 'marker'
      ? `iCloud-Spiegel ist seit ${z.letzterIso.slice(0, 16).replace('T', ' ')} UTC leer — der launchd-Job am iMac ist noch nicht eingerichtet`
      : `iCloud-Spiegel steht seit ${z.letzterIso.slice(0, 16).replace('T', ' ')} UTC `
        + `(${z.quelleZeitpunkt === 'marker' ? 'Lebenszeichen _nicht-gespiegelt.tsv' : 'Verzeichniszeit'}) — launchd-Job am iMac prüfen`);
  }
  if (z.groesseBytes > SPIEGEL_GROSS_BYTES) {
    zeilen.push(`iCloud-Spiegel ist ${gb} GB groß (> 120 GB, erwartet rund 83 GB) — rsync-Filter am iMac prüfen`);
  }
  return { zeilen, erzwingen };
}

function ladeJsonSicher<T>(p: string): Partial<T> {
  try { return JSON.parse(fs.readFileSync(p, 'utf-8')); } catch { return {}; }
}

/** Atomar schreiben (Zwischendatei + rename). */
function schreibeJsonAtomar(p: string, inhalt: unknown): void {
  fs.mkdirSync(path.dirname(p), { recursive: true });
  const zwischen = `${p}.tmp-${process.pid}`;
  fs.writeFileSync(zwischen, JSON.stringify(inhalt, null, 1));
  fs.renameSync(zwischen, p);
}

function nachlaufReport(
  art: 'mail' | 'dokumente', zeilen: NeuheitZeile[], zaehler: Record<string, number>,
  zeile1: string, quellenText: string, dauer: number, fehler: string[],
): string {
  const je = (c: string) => zeilen.filter((z) => z.vorschlag === c).length;
  const titel = art === 'mail' ? 'Mail-Nachlauf seit 18.10. mit Vorschlägen' : 'Dokument-Nachlauf seit 18.10. mit Vorschlägen';
  const ausgeschieden = Object.entries(zaehler).sort((a, b) => b[1] - a[1]).map(([g, k]) => `${g} ${k}`).join(', ');
  const freigabe = art === 'mail' ? 'Mail' : 'Dok';
  return [
    '---',
    `titel: ${titel}`,
    `status: ${fehler.length ? 'hinweis' : 'aktion'}`,
    `aufgabe: Erstlauf ${art === 'mail' ? 'Mail-Register juergen.bickel@ und Yahoo' : 'Dokumenten-Register SharePoint, OneDrive, Dropbox'} seit 18.10.2026 mit Vorschlägen`,
    `ergebnis: [ ${[zeile1,
      `Vorschläge: a ${je('a')}, b ${je('b')}, c ${je('c')}, d ${je('d')}, e ${je('e')}, f ${je('f')}, offen ${je('offen')}`,
      `Nicht relevant: ${ausgeschieden || '–'}`].map((e) => JSON.stringify(e)).join(', ')} ]`,
    `aktion: "Vorschläge durchsehen und je ${art === 'mail' ? 'Mail' : 'Dokument'} freigeben: Freigabe ${freigabe} <Kennung> <a–f>"`,
    'tests: n/a',
    'rote_zone: nein',
    `dauer_min: ${dauer}`,
    `durchsuchte_quellen: ${JSON.stringify(quellenText)}`,
    '---',
    '',
    `# ${titel}`,
    '',
    '**AUTO · nur gelesen** · Zeiten UTC · Datenklassifizierung: intern/privat',
    '',
    `${zeile1}. Nicht relevant: ${ausgeschieden || '–'}.`,
    '',
    'Nichts wurde ausgeführt. Jede Zeile ist ein Vorschlag aus dem festen Katalog.',
    '',
    ...(zeilen.length ? [...tabelle(zeilen), '', '## Freigabe', '', ...freigabeZeilen(zeilen), ''] : ['keine relevanten Neuheiten', '']),
    KATALOG_ZEILE,
    '',
    ...(fehler.length ? ['## Hinweis', '', ...fehler.map((f) => `- ${f}`), ''] : []),
    'Rote Zone berührt: nein',
    'Rückweg: Vorschläge verfallen ungenutzt; die Register unter `artifacts/personal/` bleiben liegen.',
    '',
    '## Owner-Aktion',
    '',
    `Vorschläge durchsehen und je Zeile freigeben: \`Freigabe ${freigabe} <Kennung> <a–f>\`.`,
    '',
  ].join('\n');
}

async function lauf(): Promise<number> {
  const beginn = Date.now();
  const jetzt = new Date();
  if (!probe && regelnAnlegenFallsFehlend(REGELN)) log(`Regelwerk angelegt: ${REGELN}`);
  if (!probe && dokRegelnErgaenzen(REGELN)) log(`Regelwerk um den Block „dokumente" ergänzt: ${REGELN}`);
  const { regeln: regelnDatei, warnungen } = ladeRegeln(REGELN);
  const regeln = regelnMitEigenenAdressen(regelnDatei, env);
  const { regeln: dokRegeln, warnungen: dw } = ladeDokRegeln(REGELN);
  for (const w of [...warnungen, ...dw]) warn(`relevanz: ${w}`);
  const app = dropboxZugang((k) => process.env[k]);
  /* Alles, was im Report unter „Hinweis" steht. Nur echte Ausfaelle (Quelle
     nicht lesbar, Upload oder Meldung gescheitert) setzen den Dienst auf
     „failed" — Nachzuholendes und Zugangsluecken nicht. */
  const fehler: string[] = [];
  const istAusfall = (f: string) => /nicht lesbar \(|fehlgeschlagen|nicht hochgeladen|Abbruch/.test(f);
  const code = () => (fehler.some(istAusfall) ? 1 : 0);

  let mail: MailLaufErgebnis | null = null;
  if (!nur || ['mail', ...MAIL_QUELLEN].includes(nur)) {
    mail = await mailLauf({
      zustand: MAIL_ZUSTAND, regeln, env, probe, nachlauf, jetzt, nur: nur || undefined,
      dropbox: app?.adapter ?? null, log, warn,
    });
    fehler.push(...mail.fehler);
    log(mail.zusammen);
  }

  let dok: DokLaufErgebnis | null = null;
  let spiegel = { zeilen: [] as string[], erzwingen: false };
  let spiegelText = 'iCloud-Spiegel noch nicht eingerichtet';
  if (!nur || nur === 'dokumente') {
    /* Ein Fehler im Dokumententeil darf die Mailmeldung nicht verschlucken:
       Die Mails sind zu diesem Zeitpunkt schon als bewertet gespeichert. */
    try {
      const sz = spiegelZustand(SPIEGEL);
      spiegel = spiegelHinweise(sz, jetzt, probe);
      if (sz.vorhanden) {
        spiegelText = `iCloud-Spiegel ${sz.dateien} Dateien, ${(sz.groesseBytes / 1024 ** 3).toFixed(2).replace('.', ',')} GB, letzter Lauf ${sz.letzterIso?.slice(0, 16)} UTC`;
        log(spiegelText);
      }
      const { quellen, kopien, fehler: qf } = await dokQuellen();
      fehler.push(...qf);
      dok = await dokLauf({
        zustand: DOK_ZUSTAND, regeln, dokRegeln, quellen, probe, nachlauf, jetzt,
        kopieMerkmale: kopien, kopieInhalte, dropbox: app?.adapter ?? null, log, warn,
      });
      fehler.push(...dok.fehler, ...dok.hinweise);
      log(dok.zusammen);
    } catch (e: any) {
      fehler.push(`Dokumententeil Abbruch: ${String(e?.message ?? e).slice(0, 200)}`);
      warn(`neuheiten Dokumente: ${e?.stack ?? e}`);
    }
  }

  const mails = (mail?.vorschlaege ?? []).map(mailZeile);
  const dokumente = (dok?.relevant ?? []).map(dokZeile);

  if (probe) {
    for (const z of [...mails, ...dokumente]) {
      log(`  ${z.kennung} ${z.datum.slice(0, 16)} ${z.quelle.padEnd(16)} ${z.von.slice(0, 40).padEnd(40)} `
        + `${z.titel.slice(0, 50).padEnd(50)} → ${z.text}`);
    }
    if (mail) log('Mails nicht relevant: ' + JSON.stringify(mail.zaehler));
    if (dok) log('Dokumente nicht relevant: ' + JSON.stringify(dok.zaehler));
    for (const h of spiegel.zeilen) log(`Spiegel: ${h}`);
    for (const f of fehler) warn(`Hinweis: ${f}`);
    log('(Probe — nichts geschrieben, nichts gemeldet)');
    return code();
  }

  if (nachlauf) {
    const dauer = Math.max(1, Math.round((Date.now() - beginn) / 60_000));
    const datum = jetzt.toISOString().slice(0, 10).replace(/-/g, '');
    let name: string; let inhalt: string;
    if (nur === 'mail' && mail) {
      /* Alle gelaufenen Mailquellen (seit 29.11.2026 auch rechnung@ und Gmail, diese ab 22.11.). */
      const je = mail.laeufe.map((l) => `${QUELLE_ANZEIGE[l.quelle as keyof typeof QUELLE_ANZEIGE] ?? l.quelle} ${l.mailsGesehen}`).join(', ');
      const neu = mail.laeufe.reduce((n, l) => n + l.neu.length, 0);
      const doppelt = mail.laeufe.reduce((n, l) => n + l.doppelt, 0);
      name = `report-mail-nachlauf-${datum}.md`;
      inhalt = nachlaufReport('mail', mails, mail.zaehler,
        `${mails.length} relevante Mails (gesehen: ${je}; Register neu: ${neu}, Doppel ${doppelt})`,
        `${mail.laeufe.map((l) => POSTFACH[l.quelle as keyof typeof POSTFACH] ?? l.quelle).join(', ')} — nur lesend; juergen.bickel@/Yahoo ab 18.10.2026, rechnung@/Gmail ab 22.11.2026, GMX Eltern ab 09.09.2026; Stand ${jetzt.toISOString().slice(0, 16)} UTC`,
        dauer, fehler);
    } else {
      const jq = dok?.jeQuelle ?? {};
      name = `report-doc-nachlauf-${datum}.md`;
      inhalt = nachlaufReport('dokumente', dokumente, dok?.zaehler ?? {},
        `${dokumente.length} relevante Dokumente seit 18.10. (neu/geändert: ${Object.entries(jq).map(([k, v]) => `${ABLAGE[k]} ${v.neu}`).join(', ')})`,
        `SharePoint (Graph-Delta, Laufwerk Dokumente) · OneDrive juergen.bickel@ (Graph-Delta) · Dropbox Kontowurzel ohne Apps/bikosoc-reports (list_folder rekursiv) · Änderungen ab 18.10.2026, Stand ${jetzt.toISOString().slice(0, 16)} UTC · ${spiegelText}`,
        dauer, fehler);
    }
    fs.writeFileSync(path.join(SPEC, name), inhalt, 'utf-8');
    log(`Nachlauf-Report: ${path.join(SPEC, name)}`);
    return code();
  }

  fehler.push(...spiegel.zeilen);
  /* Nur „zur Kenntnis" braucht keine Freigabe und loest keine Meldung aus. */
  if (!zurFreigabe(mails).length && !zurFreigabe(dokumente).length && !spiegel.erzwingen) {
    log('neuheiten: keine relevante Neuheit — kein Report');
    for (const f of fehler) warn(`neuheiten: ${f}`);
    return code();
  }

  const stempel = jetzt.toISOString().slice(0, 16).replace(/[-:]/g, '').replace('T', '-');
  const name = `report-neuheiten-stunde-${stempel}.md`;
  const inhalt = stundenReport({ mails, dokumente, jetzt, fehler });
  fs.mkdirSync(STUNDEN, { recursive: true });
  fs.writeFileSync(path.join(STUNDEN, name), inhalt, 'utf-8');
  let hochgeladen = false;
  if (app) {
    await app.adapter.uploadFile({
      path: `${DROPBOX_REPORTS}/${name}`, body: dropboxText(inhalt),
      contentType: 'text/markdown; charset=utf-8',
    }).then(() => { hochgeladen = true; })
      .catch((e: any) => fehler.push(`Report-Upload fehlgeschlagen: ${e?.message ?? e}`));
  } else fehler.push('kein Dropbox-Zugang — Report nur lokal');
  /* Keine Telegram-Meldung je Stundenlauf mehr (15.11.2026) — Report in Dropbox, Sammlung im Briefing. */
  for (const f of fehler) warn(`neuheiten: ${f}`);
  log(`Report ${name}`);
  return code();
}

// ── Sekretariat (Spec Neuheiten-Sekretariat v1, Stufe 1 des Baus) ─────────

const SEK_ZUSTAND = path.join(PERSONAL, 'sekretariat');
/** Dringend-Merker je Vorgang (Telegram-Diät 29.11.2026). */
const DRINGEND_MERKER = path.join(SEK_ZUSTAND, 'dringend-gemeldet.json');
/** Dringend-Zeilen, deren Zustellung scheiterte — gehen im nächsten Lauf mit. */
const DRINGEND_AUSSTEHEND = path.join(SEK_ZUSTAND, 'dringend-ausstehend.json');
/** Umbau Stufe 5: Merker der Terminüberwachung (`<kennung>#<termin>#bald|ueberfaellig`). */
const TERMIN_MERKER = path.join(SEK_ZUSTAND, 'termin-dringend-gemeldet.json');
const SEK_EINSTELLUNGEN = path.join(SEK_ZUSTAND, 'einstellungen.json');
const sekNachlauf = argv.includes('--sekretariat-nachlauf');
/** Nur den Nachlauf-Report aus dem Speicher neu schreiben — ohne Erfassen, ohne KI. */
const sekNurBericht = argv.includes('--sekretariat-bericht');

/* KI-first (17.12.2026): Mehr Post geht an die KI (Newsletter, Paket, System, Spam). Der Deckel begrenzt nur noch einen
   Ausreißer (Rückstau mit Alarm nach 3 h, lauf.ts), nicht die Qualität: mindestens 400 Bewertungen je Stunde. */
const DECKEL_MIN = 400;
/** Modus und Deckel aus artifacts/personal/sekretariat/einstellungen.json; Rückweg = `"modus": "regeln"` (wirkt beim nächsten Lauf). */
function sekEinstellungen(): { modus: 'ki' | 'regeln'; deckelProStunde: number } {
  try {
    const r = JSON.parse(fs.readFileSync(SEK_EINSTELLUNGEN, 'utf-8'));
    return { modus: r.modus === 'ki' ? 'ki' : 'regeln', deckelProStunde: Math.max(DECKEL_MIN, Number(r.deckelProStunde) > 0 ? Number(r.deckelProStunde) : DECKEL_MIN) };
  } catch {
    /* Ohne Einstellungsdatei bleibt es bei den Regeln — eingeschaltet wird das
       Sekretariat bewusst mit `"modus": "ki"` (nach Nachlauf und Review). */
    return { modus: 'regeln', deckelProStunde: DECKEL_MIN };
  }
}

/** data@ (inkl. Proton): registrierte Nachrichten, die das Sekretariat noch nicht kennt. */
async function dataElemente(bekannt: (k: string) => boolean, seit: string): Promise<{ elemente: Element[]; fehler: string[] }> {
  const fehler: string[] = [];
  const zeilen = fs.existsSync(path.join(MAIL_ZUSTAND, 'data.jsonl'))
    ? fs.readFileSync(path.join(MAIL_ZUSTAND, 'data.jsonl'), 'utf-8').split('\n').filter(Boolean).map((z) => JSON.parse(z)) : [];
  const offen = zeilen.filter((e: any) => (e.empfangenIso ?? '') >= seit && !bekannt(kurzId(String(e.messageId).trim())));
  if (!offen.length) return { elemente: [], fehler };
  const z = { tenantId: env('M365_TENANT_ID'), clientId: env('M365_CLIENT_ID'), clientSecret: env('M365_CLIENT_SECRET'), postfach: 'data@bikolino.com' };
  const q = nurLesendGraph(erstelleMailboxZugang(z), z);
  const elemente: Element[] = [];
  for (const e of offen) {
    let text = '';
    /* KI-first 17.12.2026: voller Text (die Kürzung auf 3.000 Zeichen entfällt, das Netz liest alles) und die
       Kopfzeilen mit Verlaufskennungen — sonst greifen Thread-Regel und Kopfprüfung bei data@ nicht (Vorlage E06). */
    try { text = await dataText(q, e); } catch { fehler.push(`data@: Text nicht lesbar (${String(e.betreff).slice(0, 40)})`); continue; }
    let kopf: Record<string, string> = {};
    try { kopf = q.kopf ? await q.kopf(e.graphId) : {}; } catch { fehler.push(`data@: Kopfzeilen nicht lesbar (${String(e.betreff).slice(0, 40)})`); }
    const threadIds = `${kopf['in-reply-to'] ?? ''} ${kopf['references'] ?? ''}`.match(/<[^<>\s]+>/g) ?? [];
    elemente.push({ typ: 'mail', kennung: kurzId(String(e.messageId).trim()), quelle: 'data', datum: e.empfangenIso, titel: e.betreff,
      von: e.absender, vonName: e.absenderName, text, anhaenge: e.anhaenge, messageId: String(e.messageId).trim(),
      threadIds: [...new Set(threadIds.map((t) => t.toLowerCase()))], ordner: e.ordner, kopf });
  }
  return { elemente, fehler };
}

/**
 * Abgleich Register ↔ Sekretariat (Spec „Sicherstellen" 1): Dokumente, die das
 * Register in den letzten 7 Tagen aufgenommen hat, die das Sekretariat aber
 * nicht kennt (etwa nach einem Abbruch zwischen Register und Bewertung),
 * kommen mit Namen und Pfad erneut zur Bewertung. Mails brauchen das nicht —
 * sie werden gesammelt, solange das Sekretariat sie nicht kennt.
 */
function dokNachzuegler(bekannt: (k: string) => boolean, jetzt: Date): Element[] {
  if (!fs.existsSync(DOK_ZUSTAND)) return [];
  const grenze = new Date(jetzt.getTime() - 7 * 86_400_000).toISOString();
  const raus: Element[] = [];
  for (const datei of fs.readdirSync(DOK_ZUSTAND).filter((f) => f.endsWith('.jsonl'))) {
    for (const z of fs.readFileSync(path.join(DOK_ZUSTAND, datei), 'utf-8').split('\n').filter(Boolean)) {
      let d: any;
      try { d = JSON.parse(z); } catch { continue; }
      if (!d?.kennung || (d.erkanntIso ?? '') < grenze || bekannt(d.kennung) || raus.some((x) => x.kennung === d.kennung)) continue;
      raus.push({ typ: 'dokument', kennung: d.kennung, quelle: d.quelle, datum: d.geaendertIso ?? d.erkanntIso, titel: d.name ?? '',
        von: String(d.pfad ?? '').slice(0, Math.max(0, String(d.pfad ?? '').lastIndexOf('/'))) || '/', pfad: d.pfad, text: '',
        dateiId: d.id, hash: d.hash });
    }
  }
  return raus;
}

function dokElemente(dok: DokLaufErgebnis): Element[] {
  return dok.neu.map((d) => ({
    typ: 'dokument' as const, kennung: d.kennung, quelle: d.quelle, datum: d.geaendertIso, titel: d.name,
    von: d.pfad.slice(0, Math.max(0, d.pfad.lastIndexOf('/'))) || '/', pfad: d.pfad,
    text: (dok.texte[d.kennung] ?? '').slice(0, 6000), kopie: d.grund === 'Kopie aus anderer Ablage',
    dateiId: d.id, hash: d.hash,
  }));
}

/** Gesendete Elemente juergen.bickel@ seit `seitIso`, nur lesend (Fristen-Abgleich). */
async function gesendeteMails(seitIso: string): Promise<GesendeteMail[]> {
  const out: GesendeteMail[] = [];
  let url: string | null = `https://graph.microsoft.com/v1.0/users/${encodeURIComponent(OWNER)}/mailFolders/sentitems/messages`
    + `?$select=id,internetMessageId,subject,toRecipients,ccRecipients,sentDateTime,bodyPreview&$top=100&$orderby=sentDateTime desc`
    + `&$filter=${encodeURIComponent(`sentDateTime ge ${seitIso}`)}`;
  for (let seite = 0; url && seite < 10; seite++) {
    const j: any = await graphGet(env('M365_TENANT_ID'), env('M365_CLIENT_ID'), env('M365_CLIENT_SECRET'), url);
    for (const m of j?.value ?? []) out.push({
      id: m.id, mailId: String(m.internetMessageId || m.id), betreff: String(m.subject || ''),
      an: [...(m.toRecipients ?? []), ...(m.ccRecipients ?? [])].map((r: any) => String(r?.emailAddress?.address || '').toLowerCase()).filter(Boolean),
      zeit: String(m.sentDateTime || '').replace(/Z$/, '.000Z'), text: String(m.bodyPreview || ''),
    });
    url = j?.['@odata.nextLink'] ?? null;
  }
  return out;
}

/** Gesendete Elemente eines Postfachs mit Gesprächskennung (eigene Antworten → Vorgang, Owner 03.12.2026). */
async function gesendetMitGespraech(postfach: string, seitIso: string) {
  const out: Array<{ postfach: string; id: string; mailId: string; betreff: string; an: string[]; zeit: string; konversation: string | null;
    text?: string; anhaenge?: string[]; mitAnhang?: boolean }> = [];
  let url: string | null = `https://graph.microsoft.com/v1.0/users/${encodeURIComponent(postfach)}/mailFolders/sentitems/messages`
    + `?$select=id,internetMessageId,subject,toRecipients,ccRecipients,sentDateTime,conversationId,hasAttachments,bodyPreview&$top=100&$orderby=sentDateTime desc`
    + `&$filter=${encodeURIComponent(`sentDateTime ge ${seitIso}`)}`;
  for (let seite = 0; url && seite < 10; seite++) {
    const j: any = await graphGet(env('M365_TENANT_ID'), env('M365_CLIENT_ID'), env('M365_CLIENT_SECRET'), url);
    for (const m of j?.value ?? []) if (m?.internetMessageId) out.push({
      postfach, id: m.id, mailId: String(m.internetMessageId), betreff: String(m.subject || ''),
      an: [...(m.toRecipients ?? []), ...(m.ccRecipients ?? [])].map((r: any) => String(r?.emailAddress?.address || '').toLowerCase()).filter(Boolean),
      zeit: String(m.sentDateTime || ''), konversation: m.conversationId ? String(m.conversationId) : null,
      text: String(m.bodyPreview || '').slice(0, 500), mitAnhang: !!m.hasAttachments,
    });
    url = j?.['@odata.nextLink'] ?? null;
  }
  /* Anhangsnamen (Owner 14.12.2026, Anhang-Regel): nur für Mails mit Anhang und nur die Namen, ohne eingebettete
     Bilder (Signaturen). Ein Abruffehler lässt `anhaenge` weg — die Zuordnung über den Verlauf läuft trotzdem. */
  for (const m of out) {
    if (!m.mitAnhang) continue;
    try {
      const j: any = await graphGet(env('M365_TENANT_ID'), env('M365_CLIENT_ID'), env('M365_CLIENT_SECRET'),
        `https://graph.microsoft.com/v1.0/users/${encodeURIComponent(postfach)}/messages/${encodeURIComponent(m.id)}/attachments?$select=name,isInline`);
      m.anhaenge = (j?.value ?? []).filter((a: any) => !a?.isInline && a?.name).map((a: any) => String(a.name));
    } catch { /* ohne Anhangsnamen weiter */ }
    delete m.mitAnhang;
  }
  return out;
}

/**
 * Gesendete Mails eines IMAP-Postfachs (Yahoo, Gmail, GMX Eltern) für die Zuordnung eigener Antworten
 * (Owner 08.12.2026, Ontrack-Entwurf aus Yahoo gesendet). Nur lesend (EXAMINE). Das Gespräch kommt
 * aus In-Reply-To/References, weil IMAP keine conversationId kennt.
 */
type ImapKonto = { postfach: string; host: string; port: number; user: string; pass: string };
function imapKonten(): ImapKonto[] {
  const k: ImapKonto[] = [];
  if (env('YAHOO_USER') && env('YAHOO_APP_PASSWORD')) k.push({ postfach: env('YAHOO_USER').toLowerCase(), host: env('YAHOO_IMAP_HOST') || 'imap.mail.yahoo.com', port: Number(env('YAHOO_IMAP_PORT') || 993), user: env('YAHOO_USER'), pass: env('YAHOO_APP_PASSWORD') });
  if (gmailKonfiguriert(env)) k.push({ postfach: env('GMAIL_USER').toLowerCase(), host: env('GMAIL_IMAP_HOST') || 'imap.gmail.com', port: Number(env('GMAIL_IMAP_PORT') || 993), user: env('GMAIL_USER'), pass: env('GMAIL_APP_PASSWORD') });
  if (gmxKonfiguriert(env)) k.push({ postfach: env('GMX_USER').toLowerCase(), host: env('GMX_IMAP_HOST') || 'imap.gmx.net', port: Number(env('GMX_IMAP_PORT') || 993), user: env('GMX_USER'), pass: env('GMX_PASSWORD') });
  return k;
}
async function imapGesendetEigene(k: ImapKonto, seitIso: string) {
  const out: Array<{ postfach: string; id: string; mailId: string; betreff: string; an: string[]; zeit: string; konversation: null; gespraech: string[] }> = [];
  const c = new ImapFlow({ host: k.host, port: k.port, secure: true, auth: { user: k.user, pass: k.pass }, logger: false, socketTimeout: 120_000 });
  c.on('error', () => { /* der laufende Befehl wirft selbst */ });
  try {
    await c.connect();
    const sent = (await c.list()).find((o) => o.specialUse === '\\Sent')?.path;
    if (!sent) return out;
    const sperre = await c.getMailboxLock(sent, { readOnly: true });
    try {
      const uids = await c.search({ since: new Date(Date.parse(seitIso) - 86_400_000) }, { uid: true });
      if (uids && uids.length) {
        for await (const m of c.fetch(uids, { uid: true, envelope: true, internalDate: true, headers: ['in-reply-to', 'references'] }, { uid: true })) {
          const zeit = new Date((m.envelope?.date ?? m.internalDate) as Date).toISOString();
          const mid = String(m.envelope?.messageId || '').trim();
          if (!mid || zeit < seitIso) continue;
          const kopf = m.headers?.toString('utf-8') ?? '';
          out.push({ postfach: k.postfach, id: `${sent}\u0000${m.uid}`, mailId: mid, betreff: String(m.envelope?.subject || ''),
            an: [...(m.envelope?.to ?? []), ...(m.envelope?.cc ?? [])].map((x: any) => String(x?.address || '').toLowerCase()).filter(Boolean),
            zeit, konversation: null, gespraech: [...new Set(kopf.match(/<[^<>\s]+>/g) ?? [])] });
        }
      }
    } finally { sperre.release(); }
  } finally { await c.logout().catch(() => c.close()); }
  return out;
}

/** Internet-Message-IDs aller Mails eines Gesprächs (alle Ordner des Postfachs). */
async function gespraechIds(postfach: string, konversation: string): Promise<string[]> {
  const wert = konversation.replace(/'/g, "''");
  const j: any = await graphGet(env('M365_TENANT_ID'), env('M365_CLIENT_ID'), env('M365_CLIENT_SECRET'),
    `https://graph.microsoft.com/v1.0/users/${encodeURIComponent(postfach)}/messages?$select=internetMessageId&$top=50`
    + `&$filter=${encodeURIComponent(`conversationId eq '${wert}'`)}`);
  return (j?.value ?? []).map((m: any) => String(m?.internetMessageId || '')).filter(Boolean);
}

/** Eigener Text einer gesendeten Mail (ohne Zitat), HTML entfernt. */
async function mailText(m: GesendeteMail): Promise<string> {
  const j: any = await graphGet(env('M365_TENANT_ID'), env('M365_CLIENT_ID'), env('M365_CLIENT_SECRET'),
    `https://graph.microsoft.com/v1.0/users/${encodeURIComponent(OWNER)}/messages/${encodeURIComponent(m.id)}?$select=uniqueBody`);
  return String(j?.uniqueBody?.content || '').replace(/<style[\s\S]*?<\/style>/gi, ' ').replace(/<[^>]+>/g, ' ').replace(/&nbsp;/g, ' ').replace(/\s+/g, ' ');
}

/** Was die Vorlauf-Suche aus dem Sekretariat-Lauf mitnimmt. */
interface VorbriefingSammler {
  quellen: VorbriefingStand['quellen'];
  ergebnis?: LaufErgebnis;
  textSicher?: (t: string) => string;
}

/**
 * Gesendet-Ordner eines IMAP-Kontos (Special-Use \\Sent) seit `seitIso`, nur lesend (EXAMINE).
 * Bis 29.11.2026 stand das nur für Yahoo im Code; seitdem auch für Gmail
 * („[Gmail]/Gesendet“ ist ebenfalls als \\Sent markiert, der Name ist sprachabhängig).
 */
async function imapGesendet(k: { name: string; quelle: string; host: string; port: number; user: string; pass: string },
  seitIso: string, nimm: (e: Element) => void, quellen: VorbriefingStand['quellen']): Promise<void> {
  const c = new ImapFlow({ host: k.host, port: k.port, secure: true, auth: { user: k.user, pass: k.pass }, logger: false, socketTimeout: 120_000 });
  c.on('error', () => { /* der laufende Befehl wirft selbst */ });
  try {
    if (!k.user || !k.pass) throw new Error(`${k.name}: Zugang fehlt`);
    await c.connect();
    const sent = (await c.list()).find((o) => o.specialUse === '\\Sent')?.path;
    if (sent) {
      const sperre = await c.getMailboxLock(sent, { readOnly: true });
      try {
        const uids = await c.search({ since: new Date(Date.parse(seitIso) - 86_400_000) }, { uid: true });
        if (uids && uids.length) {
          for await (const m of c.fetch(uids, { uid: true, envelope: true, internalDate: true }, { uid: true })) {
            const datum = new Date((m.envelope?.date ?? m.internalDate) as Date).toISOString();
            const mid = String(m.envelope?.messageId || '').trim();
            if (!mid || datum < seitIso) continue;
            nimm({ typ: 'mail', kennung: kurzId(mid), quelle: k.quelle, datum, titel: String(m.envelope?.subject || ''),
              von: String(m.envelope?.from?.[0]?.address || k.user).toLowerCase(), vonName: String(m.envelope?.from?.[0]?.name || ''),
              text: `An: ${(m.envelope?.to ?? []).map((x: any) => x.address).filter(Boolean).join(', ')}`,
              messageId: mid, threadIds: m.envelope?.inReplyTo ? [String(m.envelope.inReplyTo)] : [], ordner: 'Sent', kopf: {} });
          }
        }
      } finally { sperre.release(); }
    }
    quellen.push({ name: k.name, ok: true });
  } catch (e: any) { quellen.push({ name: k.name, ok: false, grund: String(e?.message ?? e).slice(0, 120) }); }
  finally { await c.logout().catch(() => c.close()); }
}

/**
 * Vorlauf-Suche (4a): Gesendet von juergen.bickel@, data@ und Yahoo seit dem
 * letzten Vorlauf — nur lesend (Graph GET, IMAP EXAMINE), nur Erfassung. Die
 * Bewertung legt eigene Mails im Vorfilter ab („eigene Mail", ohne KI-Kosten);
 * das Element hält Betreff, Empfänger und Message-ID für den Zusammenhang fest.
 */
async function gesendetElemente(bekannt: (k: string) => boolean, seitIso: string): Promise<{ elemente: Element[]; quellen: VorbriefingStand['quellen'] }> {
  const elemente: Element[] = [];
  const quellen: VorbriefingStand['quellen'] = [];
  const nimm = (e: Element) => { if (!bekannt(e.kennung) && !elemente.some((x) => x.kennung === e.kennung)) elemente.push(e); };
  for (const [postfach, quelle] of [[OWNER, 'm365'], [DATA, 'data']] as const) {
    const name = `Gesendet ${postfach.split('@')[0]}@`;
    try {
      let url: string | null = `https://graph.microsoft.com/v1.0/users/${encodeURIComponent(postfach)}/mailFolders/sentitems/messages`
        + `?$select=internetMessageId,subject,toRecipients,from,sentDateTime,bodyPreview&$top=100&$orderby=sentDateTime desc`
        + `&$filter=${encodeURIComponent(`sentDateTime ge ${seitIso}`)}`;
      for (let seite = 0; url && seite < 5; seite++) {
        const j: any = await graphGet(env('M365_TENANT_ID'), env('M365_CLIENT_ID'), env('M365_CLIENT_SECRET'), url);
        for (const m of j?.value ?? []) {
          const mid = String(m.internetMessageId || '').trim();
          if (!mid) continue;
          nimm({ typ: 'mail', kennung: kurzId(mid), quelle, datum: String(m.sentDateTime || ''), titel: String(m.subject || ''),
            von: String(m.from?.emailAddress?.address || postfach).toLowerCase(), vonName: String(m.from?.emailAddress?.name || ''),
            text: `An: ${(m.toRecipients ?? []).map((r: any) => r?.emailAddress?.address).filter(Boolean).join(', ')}\n${String(m.bodyPreview || '')}`.slice(0, 3000),
            messageId: mid, threadIds: [], ordner: 'Gesendet', kopf: {} });
        }
        url = j?.['@odata.nextLink'] ?? null;
      }
      quellen.push({ name, ok: true });
    } catch (e: any) { quellen.push({ name, ok: false, grund: String(e?.message ?? e).slice(0, 120) }); }
  }
  /* Gesendet aus den IMAP-Konten. Gmail erst nach Einrichtung (sonst keine Zeile). */
  await imapGesendet({ name: 'Gesendet Yahoo', quelle: 'yahoo', host: env('YAHOO_IMAP_HOST') || 'imap.mail.yahoo.com',
    port: Number(env('YAHOO_IMAP_PORT') || 993), user: env('YAHOO_USER'), pass: env('YAHOO_APP_PASSWORD') }, seitIso, nimm, quellen);
  if (gmailKonfiguriert(env)) {
    await imapGesendet({ name: 'Gesendet Gmail', quelle: 'gmail', host: env('GMAIL_IMAP_HOST') || 'imap.gmail.com',
      port: Number(env('GMAIL_IMAP_PORT') || 993), user: env('GMAIL_USER'), pass: env('GMAIL_APP_PASSWORD') }, seitIso, nimm, quellen);
  }
  /* GMX Eltern (08.12.2026): was der Owner für seine Eltern gesendet hat, beantwortet Zuordnungsfragen. */
  if (gmxKonfiguriert(env)) {
    await imapGesendet({ name: 'Gesendet GMX Eltern', quelle: 'gmx', host: env('GMX_IMAP_HOST') || 'imap.gmx.net',
      port: Number(env('GMX_IMAP_PORT') || 993), user: env('GMX_USER'), pass: env('GMX_PASSWORD') }, seitIso, nimm, quellen);
  }
  return { elemente, quellen };
}

async function sekretariatLauf(nachlaufModus: boolean, vb?: VorbriefingSammler): Promise<number> {
  const beginn = Date.now();
  const jetzt = new Date();
  const einst = sekEinstellungen();
  /* Gmail-Adresse als eigene Adresse auch hier: dieser Zweig (Modus „ki“) ist der produktive. */
  const regeln = regelnMitEigenenAdressen(ladeRegeln(REGELN).regeln, env);
  const { regeln: dokRegeln } = ladeDokRegeln(REGELN);
  const app = dropboxZugang((k) => process.env[k]);
  const hinweise: string[] = [];
  const speicher = ladeSpeicher(SEK_ZUSTAND);
  const bekannt = (k: string) => !!speicher.elemente[k] && speicher.elemente[k].status !== 'erfasst';

  /* Kontext zuerst: Fällt die Datenbank aus, bricht der Lauf ab, BEVOR die
     Register Neuheiten als gesehen verbuchen (Review 27.10.2026). */
  const { query, closePool } = await import('../src/shared/db/index.js');
  let kontext: Awaited<ReturnType<typeof ladeKontext>>;
  try { kontext = await ladeKontext((s, p) => query(s, p as any[]), regeln, []); }
  catch (e) { await closePool(); throw e; }
  /* Ortsnamen der Objekte bleiben stehen (Adressen, Behördendomains). */
  const orte = kontext.objekte.flatMap((o) => o.adresse.split(/[\s,]+/)).filter((w) => /^\p{Lu}\p{Ll}{3,}$/u.test(w));
  const mieterWeg = mieterErsetzer(kontext.kontakte, orte);
  /* Letzte Sperre vor Datei, Dropbox und Telegram: Mieternamen und Zugangsdaten. */
  const ohneMieter = (t: string) => ohneZugangsdaten(mieterWeg(t));
  if (sekNurBericht) {
    await closePool();
    const stand0 = ladeSpeicher(SEK_ZUSTAND);
    fs.writeFileSync(path.join(SPEC, `report-neuheiten-nachlauf-ki-${jetzt.toISOString().slice(0, 10).replace(/-/g, '')}.md`),
      ohneMieter(nachlaufKiReport(null, stand0, [], 1)), 'utf-8');
    log('Nachlauf-Report aus dem Speicher neu geschrieben');
    return 0;
  }
  /* Einzelprüfung (Owner 14.12.2026 „a und b“, Punkt b): Owner hat Objekt geändert oder kommentiert → Titel und Schritt
     neu, bevor neue Post kommt. Am Ende noch einmal (Merker, die während des Laufs entstanden). */
  const einzeln = async (wann: string) => {
    if (probe) return;
    try {
      const kiAn = sekEinstellungen().modus === 'ki' && env('ANTHROPIC_API_KEY');
      const r = await einzelpruefungenAusfuehren({ zustand: SEK_ZUSTAND, jetzt, log,
        ki: kiAn ? anthropicClient(env('ANTHROPIC_API_KEY')) : undefined, schrittKi: kiAn ? anthropicClient(env('ANTHROPIC_API_KEY')) : undefined });
      if (r.geprueft) log(`sekretariat-einzelpruefung (${wann}): ${r.geprueft} Vorgang/Vorgänge ≈ ${r.kostenUsd.toFixed(3)} $`);
    } catch (e: any) { warn(`neuheiten: Einzelprüfung nicht möglich: ${String(e?.message ?? e).slice(0, 200)}`); }
  };
  await einzeln('Anfang');

  // 1 Erfassen: Mails (juergen.bickel@, Yahoo), data@, Dokumente
  const mail = await mailLauf({ zustand: MAIL_ZUSTAND, regeln, env, probe: nachlaufModus, nachlauf: nachlaufModus, jetzt,
    dropbox: app?.adapter ?? null, log, warn, sekretariat: { bekannt }, yahooAlleOrdner: !!vb });
  hinweise.push(...mail.fehler);
  if (vb) {
    /* Gmail erst nach Einrichtung (secret-setzen.sh) — vorher keine Zeile, also auch kein „nicht abrufbar“. */
    for (const q of MAIL_QUELLEN.filter((x) => quelleEingerichtet(x, env))) {
      const ok = mail.laeufe.some((l) => l.quelle === q);
      vb.quellen.push({ name: QUELLE_ANZEIGE[q], ok, ...(ok ? {} : { grund: mail.fehler.find((f) => f.includes(POSTFACH[q]))?.slice(0, 120) ?? 'nicht gelaufen' }) });
    }
  }
  const data = await dataElemente(bekannt, nachlaufModus ? '2026-10-18T00:00:00.000Z' : new Date(jetzt.getTime() - 3 * 86_400_000).toISOString());
  hinweise.push(...data.fehler);
  vb?.quellen.push({ name: 'data@', ok: true });
  /* Kategorie-B-Postfach (Owner 28.11.2026): Antworten an Hans Dampf, nur lesend, letzte 3 Tage. */
  const hdPostfach = hansDampfPostfach();
  let hdNeu: Element[] = [];
  if (hdPostfach) {
    try {
      hdNeu = await hansDampfEingang((u) => graphGet(env('M365_TENANT_ID'), env('M365_CLIENT_ID'), env('M365_CLIENT_SECRET'), u),
        hdPostfach, nachlaufModus ? '2026-11-28T00:00:00.000Z' : new Date(jetzt.getTime() - 3 * 86_400_000).toISOString(), bekannt);
      vb?.quellen.push({ name: 'hans.dampf@', ok: true });
    } catch (e: any) {
      hinweise.push(`hans.dampf@: nicht lesbar (${String(e?.message ?? e).slice(0, 120)})`);
      vb?.quellen.push({ name: 'hans.dampf@', ok: false, grund: String(e?.message ?? e).slice(0, 120) });
    }
  }
  /* Vorlauf-Suche: Gesendet seit dem letzten Vorlauf (15 min Überlappung), sonst 24 h. */
  let gesendetNeu: Element[] = [];
  if (vb) {
    const letzter = ladeJsonSicher<VorbriefingStand>(VORBRIEFING_DATEI).zeit;
    const seit = new Date((letzter ? Date.parse(letzter) : jetzt.getTime() - 86_400_000) - 15 * 60_000).toISOString();
    const g = await gesendetElemente(bekannt, seit);
    gesendetNeu = g.elemente;
    vb.quellen.push(...g.quellen);
    log(`vorbriefing: Gesendet seit ${seit.slice(0, 16)} — ${gesendetNeu.length} neu`);
  }
  /* Bildabschrift für PDFs ohne Textebene (Owner 17.12.2026): nur im KI-Modus, mit Ablage je Dateiinhalt und Deckel. */
  const bildText = !nachlaufModus && sekEinstellungen().modus === 'ki' && env('ANTHROPIC_API_KEY') ? bildAbschrift(anthropicBildLeser(env('ANTHROPIC_API_KEY'))) : null;
  /* Fotos und Bildschirmfotos (Dateien und Mailanhänge) über denselben Bildleser, KI-first 17.12.2026. */
  const bildDatei = bildText ? bildDateiText(anthropicBildLeser(env('ANTHROPIC_API_KEY'))) : null;
  let dok: DokLaufErgebnis | null = null;
  try {
    const { quellen, kopien, fehler: qf } = await dokQuellen();
    hinweise.push(...qf);
    dok = await dokLauf({ zustand: DOK_ZUSTAND, regeln, dokRegeln, quellen, probe: nachlaufModus, nachlauf: nachlaufModus,
      alleSeitStart: nachlaufModus, jetzt, kopieMerkmale: kopien, kopieInhalte, dropbox: app?.adapter ?? null, log, warn,
      ersteSeite: async (b, d) => {
        /* Bilddatei: Gesundheitssperre wie bei Bild-PDFs, dann Bildinhalt statt leerem Text. */
        if (d && BILD_ENDUNGEN.test(endung(d.name))) {
          if (!bildDatei || gesundheitBefund({ typ: 'dokument', titel: d.name, pfad: d.pfad })) return '';
          const bt = await bildDatei(b).catch(() => '');
          return bt ? `(Bildinhalt)\n${bt}` : '';
        }
        const t = pdfErsteSeite(b, 2);
        /* Bild-PDF (Scan, „Print To PDF“): Abschrift statt leerem Text (Owner 17.12.2026, SWT-Rechnung in Scans nicht erkannt).
           Gesundheitssperre (17.12.2026): Datei mit Gesundheitsbefund in Name/Pfad geht nie an das Modell. */
        if (t.replace(/\s+/g, ' ').trim().length >= 40 || !bildText) return t;
        if (d && gesundheitBefund({ typ: 'dokument', titel: d.name, pfad: d.pfad })) return t;
        const b2 = await bildText(b).catch(() => '');
        return b2 ? `(Bildabschrift)\n${b2}` : t;
      } });
    hinweise.push(...dok.fehler, ...dok.hinweise);
  } catch (e: any) { hinweise.push(`Dokumententeil Abbruch: ${String(e?.message ?? e).slice(0, 200)}`); }
  vb?.quellen.push(dok ? { name: 'Dokumente (SharePoint, OneDrive, Dropbox)', ok: true }
    : { name: 'Dokumente (SharePoint, OneDrive, Dropbox)', ok: false, grund: hinweise.find((h) => h.startsWith('Dokumententeil'))?.slice(0, 120) });
  /* iCloud-Frühwarnung auch im Sekretariat-Lauf (seit modus „ki" lief nur noch
     dieser Zweig, die Warnung aus dem Regel-Lauf kam nie an; Befund 30.10.2026). */
  const spiegel = nachlaufModus ? { zeilen: [] as string[], erzwingen: false } : spiegelHinweise(spiegelZustand(SPIEGEL), jetzt, false);
  hinweise.push(...spiegel.zeilen);
  if (vb) vb.quellen.push(spiegel.zeilen.length ? { name: 'iCloud-Spiegel', ok: false, grund: spiegel.zeilen[0].slice(0, 120) } : { name: 'iCloud-Spiegel', ok: true });
  const dokNeu = dok ? dokElemente(dok).filter((e) => !bekannt(e.kennung)) : [];
  const nachzuegler = nachlaufModus || !Object.keys(speicher.elemente).length ? []
    : dokNachzuegler((k) => bekannt(k) || !!speicher.elemente[k] || dokNeu.some((x) => x.kennung === k), jetzt);
  if (nachzuegler.length) hinweise.push(`Abgleich: ${nachzuegler.length} Dokument(e) im Register, aber nicht im Sekretariat — erneut zur Bewertung (nur Name)`);
  /* Wiederaufnahme nach KI-Sperre (19.12.2026, sekretariat/wiederaufnahme.ts): solange die Sperre besteht, nicht —
     sonst scheitert dieselbe Post gleich wieder. Originale nur lesend. */
  const sperreAktiv = (() => { const z = ladeSperre(); return !!z && !z.aufgehoben; })();
  const wieder = probe || nachlaufModus || sperreAktiv ? { elemente: [] as Element[], fehler: [] as string[], offen: 0 }
    : await sperrFolgenHolen(speicher.elemente as any, (st) => originalAnsicht(st as any), { max: 40 })
      .catch((x: any) => ({ elemente: [] as Element[], fehler: [`Wiederaufnahme: ${String(x?.message ?? x).slice(0, 120)}`], offen: 0 }));
  if (wieder.offen) hinweise.push(`Wiederaufnahme nach KI-Sperre: ${wieder.elemente.length} von ${wieder.offen} Eingängen neu geholt${wieder.fehler.length ? ` (${wieder.fehler.length} Original nicht abrufbar, nächster Lauf)` : ''}`);
  const elemente = [...(mail.elemente ?? []), ...data.elemente, ...hdNeu, ...gesendetNeu, ...dokNeu, ...nachzuegler,
    ...wieder.elemente.filter((w) => ![...(mail.elemente ?? []), ...data.elemente].some((x) => x.kennung === w.kennung))];
  log(`sekretariat: ${elemente.length} Neuheiten erfasst (Mail ${mail.elemente?.length ?? 0}, data@ ${data.elemente.length}, hans.dampf@ ${hdNeu.length}${vb ? `, Gesendet ${gesendetNeu.length}` : ''}, Dokumente ${elemente.length - (mail.elemente?.length ?? 0) - data.elemente.length - hdNeu.length - gesendetNeu.length})`);

  // 2+3 Verstehen und Verknüpfen
  let ergebnis: LaufErgebnis;
  try {
    const { vorgaenge: _v, ...ohneVorgaenge } = kontext;
    /* Lernschleife: Korrekturen des Owners gehen als Vorgaben mit (korrekturen.jsonl). */
    ohneVorgaenge.vorgaben = [...ohneVorgaenge.vorgaben, ...korrekturZeilen(ladeKorrekturen(SEK_ZUSTAND))];
    ergebnis = await verarbeite(elemente, {
      zustand: SEK_ZUSTAND, regeln, dokRegeln, ki: anthropicClient(env('ANTHROPIC_API_KEY')), kontext: ohneVorgaenge,
      deckelProStunde: nachlaufModus ? null : einst.deckelProStunde, jetzt, log,
      // PDF-Anhänge vor der Bewertung lesen (Owner 07.12.2026: „das geht nie ohne“).
      /* KI-first: alle PDF-Anhänge (bis 20) mit bis zu 40 Seiten; die KI liest bis KI_TEXT_MAX, das Netz alles. */
      anhangLesen: (e) => pdfAnhaengeText(e as any, { bildText: bildText ?? undefined, bildDatei: bildDatei ?? undefined, maxDateien: 20, seiten: 40 }),
      /* Eigene Ablagen (Owner 10.12.2026) sind keine neue Post. */
      eigeneAblagen: ladeEigeneAblagen(DOK_ZUSTAND),
      /* Punkt 5 (Owner 10.12.2026): Dateinamen aus cc-Reports = eigene Artefakte. */
      berichtsDateien: berichtsDateien(SPEC, jetzt),
      /* Vertrag vor KI (Owner 14.12.2026 „a und b“): Leistungsort statt Postanschrift. Fehler → wie bisher nur KI. */
      vertraege: await ladeVertragsObjekte(query as any).catch((err: any) => { log(`vertraege: ${String(err?.message ?? err).slice(0, 120)}`); return []; }),
      vermerk: async (vorgang, text) => { await query(`INSERT INTO sek_ereignisse (vorgang, art, kanal, akteur, text, daten) VALUES ($1,'vermerk','system','sekretariat',$2,'{"regel":"vertrag-objekt"}'::jsonb)`, [vorgang, text]); },
      /* KI-first (Owner 17.12.2026 15:25: „Ich möchte keine Kosten sparen“): keine Kostenkappe mehr in der Vorlauf-Suche;
         das Zeitlimit der Vorlauf-Suche und der Stundendeckel (Rückstau mit Alarm) bleiben. */
      /* Lernschleife (Punkt 8): passende frühere Korrekturen je Post; Kandidatensuche (Punkt 5) mit bge-m3-Vektor. */
      korrekturen: ladeKorrekturen(SEK_ZUSTAND),
      vektor: async (texte) => (await einbetten(texte))?.vektoren ?? null,
      vektorSpeicher: new VektorSpeicher(vektorDatei(SEK_ZUSTAND)),
      bankVersicherer: /@([a-z0-9.-]*\.)?(ksk-tut\.de|vbsdn\.de|volksbank[a-z-]*\.de|vr-?bank[a-z-]*\.de|dzprivatbank\.com|comdirect\.de|revolut\.com|ubs\.com|gothaer\.(de|info)|allianz\.de|alte-leipziger\.de|standardlife\.de|ruv\.de|helvetia\.(de|ch)|pantaenius\.(de|com)|vohrer\.de|swisslife\.de|nuernberger\.de|debeka\.de|ergo\.de|axa\.de|hdi\.de)$/i,
    });

    /* Eigene Antworten (Owner 03.12.2026): Gesendete Elemente juergen.bickel@ und hans.dampf@
       über den Mailverlauf den Vorgängen zuordnen; Vorgang wartet dann auf die Gegenseite. */
    if (!probe && !nachlaufModus) {
      try {
        /* Owner 08.12.2026: alle Postfächer — M365 über Graph (juergen.bickel@, data@ — Hausverwaltung N24/MG24 —,
           rechnung@, hans.dampf@), Yahoo/Gmail/GMX über IMAP. */
        const imap = imapKonten();
        const ea = await eigeneAntworten({ zustand: SEK_ZUSTAND,
          postfaecher: [OWNER, DATA, POSTFACH.rechnung, hansDampfPostfach(), ...imap.map((k) => k.postfach)].filter((p): p is string => !!p),
          holeGesendet: async (p, seit) => {
            const k = imap.find((x) => x.postfach === p);
            /* Ein nicht lesbares Postfach hält die übrigen nicht auf. */
            if (!k) { try { return await gesendetMitGespraech(p, seit); } catch (e: any) { warn(`neuheiten: Gesendet ${p} nicht lesbar: ${String(e?.message ?? e).slice(0, 160)}`); return []; } }
            try { return await imapGesendetEigene(k, seit); }
            catch (e: any) { warn(`neuheiten: Gesendet ${p} nicht lesbar: ${String(e?.message ?? e).slice(0, 160)}`); return []; }
          },
          holeGespraech: gespraechIds, query: (s, p) => query(s, p as any[]), jetzt, log,
          offeneEntwuerfe: async () => (await query<{ vorgang: string; betreff: string }>(
            `SELECT DISTINCT e.vorgang, e.daten->>'betreff' AS betreff FROM sek_ereignisse e JOIN sek_schritte s ON s.id = e.schritt
              WHERE e.art = 'ergebnis' AND s.status = 'pruefen' AND coalesce(e.daten->>'betreff', '') <> ''`)).rows });
        log(`sekretariat-gesendet: ${ea.geprueft} neue eigene Mail(s) geprüft, ${ea.zugeordnet.length} zugeordnet`);
        /* Gesendete Antworten als Lernsignal (Owner-Freigabe 19.12.2026 06:28): Empfänger + Art der Korrespondenz → Kontakte
           und Abruf-Lernschleife. Nur neue Mails (Merker), nicht bei KI-Sperre; ein Fehler hält den Lauf nicht auf. */
        if (!sperreAktiv && env('ANTHROPIC_API_KEY')) {
          try {
            await kontakteLernen({ zustand: SEK_ZUSTAND, relevanz: REGELN, mails: ea.alle, ki: anthropicClient(env('ANTHROPIC_API_KEY')), jetzt, log,
              eigeneAdressen: imap.map((k) => k.postfach),
              eingang: async (a) => (await query<{ titel: string; datum: string }>(
                `SELECT coalesce(daten->>'titel', '') AS titel, coalesce(daten->>'datum', '') AS datum FROM sek_elemente
                  WHERE lower(daten->>'von') = $1 ORDER BY daten->>'datum' DESC LIMIT 4`, [a])).rows });
          } catch (e: any) { warn(`neuheiten: Kontakt-Lernsignal: ${String(e?.message ?? e).slice(0, 200)}`); }
        }
      } catch (e: any) { warn(`neuheiten: eigene Antworten nicht zuordenbar: ${String(e?.message ?? e).slice(0, 200)}`); }
    }

    /* Kontrolle gegen stilles Durchrutschen (Owner 17.12.2026): Zählung je Lauf; jeder Eintrag, der seit dem letzten Lauf
       neu ist, steht als Warnung im Log (die sichtbare Meldung ist die Briefingzeile und die Dashboard-Liste). */
    if (!probe && !nachlaufModus) {
      try {
        const nz = await nichtZugeordnet(SEK_ZUSTAND, { jetzt });
        const merker = path.join(SEK_ZUSTAND, 'nicht-zugeordnet-gesehen.json');
        let gesehen: string[] = [];
        try { gesehen = JSON.parse(fs.readFileSync(merker, 'utf-8')); } catch { /* erster Lauf */ }
        const neu = nz.filter((x) => !gesehen.includes(x.element));
        fs.writeFileSync(merker, JSON.stringify(nz.map((x) => x.element)));
        log(`sekretariat-kontrolle: ${nichtZugeordnetZeile(nz) || '0 nicht zugeordnet'}${neu.length ? `, ${neu.length} neu` : ''}`);
        for (const x of neu) warn(`neuheiten: nicht zugeordnet (${x.art}) ${x.element} ${x.zeit.slice(0, 16)}: ${x.grund.slice(0, 100)}`);
      } catch (e: any) { warn(`neuheiten: Kontrolle nicht zugeordnet nicht möglich: ${String(e?.message ?? e).slice(0, 200)}`); }
    }

    /* Stichprobe stiller Ablagen (KI-first, Owner-Freigabe 17.12.2026 15:43, Punkt 9): einmal je Woche bis zu 35 zufällig
       gezogene stille Ablagen der letzten 7 Tage, KI-Zweitprüfung am Original; Ergebnis im Dashboard. Nicht in der
       Vorlauf-Suche (Zeitlimit), nicht im Probelauf. */
    if (!probe && !nachlaufModus && !vb && stichprobeFaellig(SEK_ZUSTAND, jetzt)) {
      try {
        const seit = new Date(jetzt.getTime() - STICHPROBE_TAGE * 86_400_000).toISOString();
        const { rows } = await query<any>(`SELECT id, daten, daten->>'typ' typ, daten->>'quelle' quelle, daten->>'datum' datum, daten->>'titel' titel,
            daten->>'von' von, daten->>'begruendung' begruendung, daten->>'vorfilter' vorfilter, daten->>'status' status, coalesce(vorgang, daten->>'vorgang') vorgang
          FROM sek_elemente WHERE daten->>'datum' >= $1`, [seit]);
        /* Gesundheitssperre vor der Auswahl (Metadaten, lokal): solche Ablagen werden nie gezogen, also nie gelesen. */
        const gesperrt = (d: any) => !!gesundheitBefund({ typ: d?.typ, titel: String(d?.titel ?? ''), von: String(d?.von ?? ''), anhaenge: d?.anhaenge ?? [], pfad: d?.pfad ?? d?.von ?? '' } as any);
        const staende = new Map(rows.map((r: any) => [r.id, r.daten]));
        const still = rows.filter((r: any) => istStill(r) && !gesperrt(r.daten)).map((r: any) => ({ id: r.id, typ: r.typ ?? 'mail', quelle: r.quelle ?? '', datum: r.datum ?? '',
          titel: r.titel ?? '', von: r.von ?? '', begruendung: r.begruendung ?? '', vorfilter: r.vorfilter }));
        /* Lesen über das vollständige Element (21.12.2026: vorher fehlte die Quelle → 33 von 35 „Quelle undefined“) und mit
           Bilderkennung für Fotos/Bildschirmfotos; Bildleser auch im Nachlauf, sofern ein Schlüssel da ist. */
        const leser = env('ANTHROPIC_API_KEY') ? anthropicBildLeser(env('ANTHROPIC_API_KEY')) : null;
        const spBildText = bildText ?? (leser ? bildAbschrift(leser) : null);
        const spBildDatei = bildDatei ?? (leser ? bildDateiText(leser) : null);
        const sp = await stichprobePruefen({ still, ki: anthropicClient(env('ANTHROPIC_API_KEY')), jetzt, log, kosten: kostenUsd,
          lesen: (e) => stichprobeLesen(e, staende.get(e.id), {
            ansicht: (st) => originalAnsicht(st), datei: (st) => originalDatei(st), pdfText: (b) => pdfText(b, 20),
            anhaengeText: (st) => pdfAnhaengeText(st, { maxDateien: 10, seiten: 20, ...(spBildText ? { bildText: spBildText } : {}), ...(spBildDatei ? { bildDatei: spBildDatei } : {}) }),
            bildDatei: spBildDatei, bildText: spBildText, gesundheit: gesperrt }) });
        speichereStichprobe(SEK_ZUSTAND, sp);
      } catch (e: any) { warn(`neuheiten: Stichprobe stiller Ablagen nicht möglich: ${String(e?.message ?? e).slice(0, 200)}`); }
    }

    /* Fristen-Abgleich (Owner-Auftrag 30.10.2026): offene Fristen mit Mail-Bezug
       gegen Gesendete Elemente — Treffer erledigt, Folgefrist nur als Vorschlag.
       Ein Fehler hier hält den Lauf nicht an. */
    try {
      const ab = await fristAbgleich({ query: (s, p) => query(s, p as any[]), holeGesendet: gesendeteMails, holeText: mailText,
        sekDatei: path.join(SEK_ZUSTAND, 'vorgaenge.json'), probe: probe || nachlaufModus, jetzt });
      log(`fristen-abgleich: ${ab.geprueft} geprüft, ${ab.erledigt.length} erledigt${ab.erledigt.map((e) => ` · ${e.frist.objekt} ${e.frist.schluessel}`).join('')}`);
    } catch (e: any) { warn(`neuheiten: Fristen-Abgleich nicht möglich: ${String(e?.message ?? e).slice(0, 200)}`); }

    /* Rückmeldung (Owner-Entscheidung 03.12.2026): cc-Reports zu Dashboard-Freigaben
       → Ergebnis; Entwurf im Postfach → Abschluss mit Nachweis. Ein Fehler hält den Lauf nicht an. */
    if (!probe && !nachlaufModus && (await aktiverSpeicher()) === 'db') {
      try {
        const r = await rueckmeldungen({ specDir: SPEC, zustand: SEK_ZUSTAND, log,
          entwurfSuche: graphEntwurfSuche((u) => graphGet(env('M365_TENANT_ID'), env('M365_CLIENT_ID'), env('M365_CLIENT_SECRET'), u)) });
        if (r.ergebnisse || r.abgeschlossen) log(`sekretariat-rueckmeldung: ${r.ergebnisse} Ergebnis(se), ${r.abgeschlossen} abgeschlossen`);
      } catch (e: any) { warn(`neuheiten: Rückmeldung Sekretariat nicht möglich: ${String(e?.message ?? e).slice(0, 200)}`); }
      /* Umbau Stufe 4: cc-Auftrag ohne Report nach 24 h → fehlgeschlagen, Vorgang wieder offen (nach der Rückmeldung,
         damit ein gerade eingetroffener Report noch zählt). */
      try {
        const ab = await auftraegeAblaufen({ zustand: SEK_ZUSTAND, log });
        if (ab.abgelaufen.length) log(`sekretariat-ablauf: ${ab.abgelaufen.length} cc-Auftrag/Aufträge ohne Report abgelaufen`);
      } catch (e: any) { warn(`neuheiten: Auftragsablauf nicht möglich: ${String(e?.message ?? e).slice(0, 200)}`); }

      /* Gedächtnis (Owner 03.12.2026): Bezüge aus Stammdaten, Absendern, Merkmalen und KI-Vorschlägen
         nachtragen (nur hinzufügen, ohne KI-Aufruf); Abschlussvermerke für frisch erledigte Vorgänge. */
      try {
        const n = await stammAbgleich();
        const bz = await bezuegeAbgleichen({ log });
        log(`sekretariat-bezuege: ${n} Stammbezüge, ${bz.zuordnungen} neue Zuordnung(en), ${bz.neueBezuege} neue Bezüge`);
        /* Firmennamen (Owner 09.12.2026: „Internetadressen sind keine Firmennamen“): neue Domain-Firmen benennen oder
           mit der bestehenden Firma zusammenführen. Nur im KI-Modus, höchstens 20 je Lauf. */
        if (sekEinstellungen().modus === 'ki' && env('ANTHROPIC_API_KEY')) {
          const fn = await firmenBenennen({ ki: anthropicClient(env('ANTHROPIC_API_KEY')), log });
          if (fn.geprueft) log(`sekretariat-firmen: ${fn.umbenannt} benannt, ${fn.zusammengefuehrt} zusammengeführt ≈ ${fn.kostenUsd} $`);
        }
      } catch (e: any) { warn(`neuheiten: Bezüge nicht abgleichbar: ${String(e?.message ?? e).slice(0, 200)}`); }

      /* Belegautomatik (Owner-Plan 07.12.2026): eindeutige Objektrechnungen und Bankvorschläge selbst buchen,
         neue Post ab AUTO_START; der Bestand nur über den freigegebenen Nachlauf. Ohne KI-Aufruf. */
      try {
        // KI-Kostenart (Owner 07.12.2026) nur im KI-Modus des Sekretariats und mit Schlüssel.
        /* bildLeser: gescannte PDFs werden abgeschrieben und nachgerechnet (Owner 13.12.2026, belegdaten.ts). */
        const kiBeleg = sekEinstellungen().modus === 'ki' && env('ANTHROPIC_API_KEY') ? { ki: anthropicClient(env('ANTHROPIC_API_KEY')), bildLeser: anthropicBildLeser(env('ANTHROPIC_API_KEY')) } : undefined;
        const bl = await belegautomatik({ zustand: SEK_ZUSTAND, seit: AUTO_START, log, ki: kiBeleg });
        const bk = await bankvorschlaegeAutomatik({ seit: AUTO_START, log });
        if (bl.gebucht || bk.gebucht || bl.fehler || bk.fehler || bl.kiAufrufe) {
          log(`sekretariat-belegautomatik: ${bl.gebucht} Rechnung(en), ${bk.gebucht} Bankvorschlag/-vorschläge gebucht; ${bl.offen} offen; ${bl.fehler + bk.fehler} Fehler; KI ${bl.kiAufrufe}× ≈ ${bl.kostenUsd} $`);
        }
        await schreibeAbbild(SEK_ZUSTAND);
      } catch (e: any) { warn(`neuheiten: Belegautomatik nicht möglich: ${String(e?.message ?? e).slice(0, 200)}`); }
      /* Bankordner (Owner-Freigabe 10.12.2026, Punkt 3b): neue CSV-Exporte manueller Quellen in /Austausch/privat/Bank/
         importieren — vor dem Zahlungsabgleich, damit neue Kartenumsätze gleich zugeordnet werden. Original bleibt liegen. */
      try {
        const vz = dropboxVollzugang((k) => process.env[k]);
        if (vz) {
          const bo = await bankOrdnerLauf({ adapter: vz.adapter, jetzt, log });
          if (bo.neu.length) log(`bankordner: ${bo.neu.length} neue Datei(en): ${bo.neu.map((x) => `${path.basename(x.datei)} ${x.status}`).join(', ')}`);
        }
      } catch (e: any) { warn(`neuheiten: Bankordner nicht prüfbar: ${String(e?.message ?? e).slice(0, 200)}`); }
      /* PayPal-Kernregel (Owner 10.12.2026): PayPal-Ausgleich ↔ Bank-/Kartenlastschrift verknüpfen; gezählt wird die Bankzeile. */
      try {
        const pa = await paypalAbgleich({ actor: 'neuheiten-stunde' });
        if (pa.neu) log(`paypal-abgleich: ${pa.neu} PayPal-Zeile(n) mit Bankzeile verknüpft, ${pa.ohne} noch ohne`);
      } catch (e: any) { warn(`neuheiten: PayPal-Abgleich nicht möglich: ${String(e?.message ?? e).slice(0, 200)}`); }
      /* Zahlungsabgleich (Owner 09.12.2026, Befund Heizöl Sambale): Bankumsätze sind Tatsachen zum Vorgang wie
         neue Post — gezahlt/eingegangen → nächster Schritt neu, Warten auf die Zahlung endet. Nach der Belegautomatik,
         damit deren Buchungen schon stehen. */
      try {
        const kiZ = sekEinstellungen().modus === 'ki' && env('ANTHROPIC_API_KEY') ? anthropicClient(env('ANTHROPIC_API_KEY')) : undefined;
        const za = await zahlungsabgleich({ zustand: SEK_ZUSTAND, ki: kiZ, jetzt, log });
        if (za.treffer.length) log(`sekretariat-zahlungen: ${za.treffer.length} Zahlung(en) zugeordnet, ${za.treffer.filter((t) => t.erledigt).length} erledigt ≈ ${za.kostenUsd} $`);
        /* Buchungen auf anderem Weg (Objekt-Reiter, Bankvorschlag, cc, Doppelvorgang) erkennen — rueckkanaele.ts. */
        const fb = await fremdbuchungenAbgleichen({ zustand: SEK_ZUSTAND, jetzt, log });
        if (fb.zugeordnet) log(`sekretariat-buchungen-bikosoc: ${fb.zugeordnet} Vorgang/Vorgänge mit Buchung erkannt`);
        /* Buchungen der Belegautomatik und die eben erkannten in den Vorgang übernehmen (sonst stand dort weiter „Beleg buchen“). */
        const bn = await buchungenNachziehen({ zustand: SEK_ZUSTAND, ki: kiZ, jetzt, log });
        if (bn.nachgezogen) log(`sekretariat-buchungen: ${bn.nachgezogen} Vorgang/Vorgänge nachgezogen, ${bn.erledigt} erledigt ≈ ${bn.kostenUsd} $`);
        /* Feste Schlussregel (Owner 13.12.2026): Zahlung + Buchung + passender Betrag → erledigt, ohne KI-Ermessen. */
        const sr = await schlussAbgleich({ zustand: SEK_ZUSTAND, jetzt, log });
        if (sr.erledigt.length) log(`sekretariat-schluss: ${sr.erledigt.length} Vorgang/Vorgänge nach fester Regel erledigt`);
      } catch (e: any) { warn(`neuheiten: Zahlungsabgleich nicht möglich: ${String(e?.message ?? e).slice(0, 200)}`); }
      /* Umbau Stufe 5: EIN Terminprüfer — Ruhen-Wiedervorlage/Bedingung, Wartet-Termin/Eingang, zurückgestellte
         Weckungen (Owner < 24 h), in dieser Reihenfolge; nach Belegautomatik und Zahlungsabgleich, damit deren neue
         Daten schon stehen. Ein Fehler hält den Lauf nicht an. */
      try {
        const tp = await termineFaelligPruefen({ zustand: SEK_ZUSTAND, jetzt, log });
        if (tp.ruhend.geweckt.length) log(`sekretariat-ruhend: ${tp.ruhend.geweckt.length} von ${tp.ruhend.geprueft} ruhenden Vorgängen wieder offen`);
        if (tp.wartet.geweckt.length) log(`sekretariat-wartet: ${tp.wartet.geweckt.length} von ${tp.wartet.geprueft} wartenden Vorgängen wieder offen`);
        if (tp.nachgeholt || tp.verworfen) log(`sekretariat-nachholen: ${tp.nachgeholt} nachgeholt, ${tp.verworfen} verworfen (Owner entschied), ${tp.gesperrt} noch gesperrt`);
      } catch (e: any) { warn(`neuheiten: Terminprüfung nicht möglich: ${String(e?.message ?? e).slice(0, 200)}`); }
      /* Zahlungslauf (Owner 09.12.2026): Zahlungsangabe je Vorgang neu lesen, wenn sich der Schritt geändert hat —
         nach dem Zahlungsabgleich, damit Bezahltes schon heraus ist. Höchstens 30 KI-Aufrufe je Lauf. */
      try {
        const kiP = sekEinstellungen().modus === 'ki' && env('ANTHROPIC_API_KEY') ? anthropicClient(env('ANTHROPIC_API_KEY')) : undefined;
        const zp = await zahlungsplaeneAktualisieren({ zustand: SEK_ZUSTAND, ki: kiP, jetzt, log });
        if (zp.gelesen) log(`sekretariat-zahlungslauf: ${zp.gelesen} Zahlungsangabe(n) gelesen, ${zp.ki} KI ≈ ${zp.kostenUsd} $`);
      } catch (e: any) { warn(`neuheiten: Zahlungslauf nicht möglich: ${String(e?.message ?? e).slice(0, 200)}`); }
      /* Angekündigte Lastschrift/Zahlung (Owner-Freigabe 14.12.2026 „go Lastschrift-Wartelogik“): vor dem Termin nicht
         vorlegen, sondern „wartet“ — nach dem Zahlungslauf, damit neu gelesene Zahlungsangaben schon zählen. */
      try {
        const lw = await lastschriftenWarten({ zustand: SEK_ZUSTAND, jetzt, log });
        if (lw.gesetzt.length) log(`sekretariat-lastschrift: ${lw.gesetzt.length} Vorgang/Vorgänge wartet bis zur Abbuchung`);
      } catch (e: any) { warn(`neuheiten: Lastschrift-Warten nicht möglich: ${String(e?.message ?? e).slice(0, 200)}`); }
      /* Anschaffung (Owner 15.12.2026): Bestellung ab 500 € → „wartet“ auf Lieferung und Rechnung; geweckt von Post oder Abbuchung. */
      try {
        const aw = await anschaffungenWarten({ zustand: SEK_ZUSTAND, jetzt, log });
        if (aw.gesetzt.length) log(`sekretariat-anschaffung: ${aw.gesetzt.length} Bestellung(en) wartet auf Lieferung und Rechnung`);
      } catch (e: any) { warn(`neuheiten: Anschaffung-Warten nicht möglich: ${String(e?.message ?? e).slice(0, 200)}`); }
      /* Kalender (Owner 09.12.2026): Schritt „Termin im Kalender eintragen“ ist erledigt, wenn der Termin dort steht.
         Kalender juergen.bickel@ nur lesend (calendarView). */
      try {
        const zugang = graphZugangAusEnv();
        if (zugang) {
          const kiT = sekEinstellungen().modus === 'ki' && env('ANTHROPIC_API_KEY') ? anthropicClient(env('ANTHROPIC_API_KEY')) : undefined;
          const tk = await termineAbgleichen({ zustand: SEK_ZUSTAND, ki: kiT, jetzt, log, kalender: graphKalenderApi(zugang).imZeitraum });
          if (tk.gefunden) log(`sekretariat-termine: ${tk.gefunden} von ${tk.geprueft} Termin(en) im Kalender ≈ ${tk.kostenUsd} $`);
        }
      } catch (e: any) { warn(`neuheiten: Terminabgleich nicht möglich: ${String(e?.message ?? e).slice(0, 200)}`); }
      /* Aktenprüfung (Owner 09.12.2026): einmal täglich ab 05:00 Berlin, vor dem Morgenbriefing. Fehlerklassen
         statt Einzelfunde — Doppel, Objekt ≠ Titel, überholter Schritt, liegengeblieben, Titel/fremde Belege (KI
         claude-opus-5-5, nur Vorgänge mit neuen Belegen). Report nur bei Befunden. */
      try {
        const berlin = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Europe/Berlin', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', hour12: false })
          .format(jetzt); // „2026-12-10 05“
        const [tag, stunde] = [berlin.slice(0, 10), Number(berlin.slice(11, 13))];
        const marke = path.join(SEK_ZUSTAND, 'aktenpruefung-letzte.txt');
        const letzte = fs.existsSync(marke) ? fs.readFileSync(marke, 'utf-8').trim() : '';
        if (stunde >= 5 && letzte !== tag) {
          const kiAn = sekEinstellungen().modus === 'ki' && env('ANTHROPIC_API_KEY');
          const ap = await aktenpruefung({ zustand: SEK_ZUSTAND, jetzt, log,
            ki: kiAn ? anthropicClient(env('ANTHROPIC_API_KEY'), 'claude-opus-5-5', 8000) : undefined,
            schrittKi: kiAn ? anthropicClient(env('ANTHROPIC_API_KEY')) : null });
          fs.writeFileSync(marke, tag, 'utf-8');
          log(`sekretariat-aktenpruefung: ${ap.geprueft} geprüft, ${ap.befunde.length} Befund(e), ${ap.korrigiert} korrigiert ≈ ${ap.kostenUsd} $`);
          /* Umbau Stufe 4: kein Vorgang ohne Ausgang (Abnahmekriterium 3); scharf erst nach der Altbestand-Entscheidung. */
          const oa = await ohneAusgang();
          const scharf = fs.existsSync(path.join(SEK_ZUSTAND, AUSGANG_MARKE));
          log(`sekretariat-ausgang: ${oa.length} Vorgang/Vorgänge ohne Ausgang${scharf ? '' : ' (nur gemeldet bis zur Altbestand-Entscheidung)'}`);
          const text0 = pruefReport(ap, tag);
          const ausgang = ausgangAbschnitt(oa, scharf, text0 ? undefined : tag);
          const text = ausgang ? (text0 ? `${text0}\n${ausgang}` : ausgang) : text0;
          if (text) {
            /* Letzte Sperre wie beim Stundenreport: Mieternamen und Zugangsdaten raus. */
            fs.writeFileSync(path.join(SPEC, `report-aktenpruefung-${tag.replace(/-/g, '')}-0500.md`), ohneMieter(text), 'utf-8');
          }
        }
      } catch (e: any) { warn(`neuheiten: Aktenprüfung nicht möglich: ${String(e?.message ?? e).slice(0, 200)}`); }
      await einzeln('Ende');
      if (sekEinstellungen().modus === 'ki' && env('ANTHROPIC_API_KEY')) {
        try {
          const ab = await erzeugeAbschluesse({ ki: anthropicClient(env('ANTHROPIC_API_KEY')), zustand: SEK_ZUSTAND, jetzt, log });
          if (ab.erzeugt || ab.fehler) log(`sekretariat-abschluss: ${ab.erzeugt} Vermerk(e), ${ab.fehler} Fehler, ≈ ${ab.kostenUsd} $`);
        } catch (e: any) { warn(`neuheiten: Abschlussvermerke nicht möglich: ${String(e?.message ?? e).slice(0, 200)}`); }
      }
    }
  } finally { await closePool(); }
  const stand = ladeSpeicher(SEK_ZUSTAND);
  if (vb) { vb.ergebnis = ergebnis; vb.textSicher = ohneMieter; }
  log(`sekretariat: ${JSON.stringify(ergebnis.zaehler)}; ${ergebnis.tokensEin}/${ergebnis.tokensAus} Tokens ≈ ${ergebnis.kostenUsd} $`);

  // Alarm bei Lücke in der Statuskette (und bei Nachzüglern aus dem Abgleich)
  if (nachzuegler.length) ergebnis.alarm.push(`Abgleich: ${nachzuegler.length} Dokument(e) fehlten im Sekretariat — nachbewertet`);
  if (ergebnis.alarm.length) {
    await fetch('http://127.0.0.1:18789/api/internal/notify', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, signal: AbortSignal.timeout(15_000),
      body: JSON.stringify({ message: 'Sekretariat: Statuskette', severity: 'warn', role: 'dev', lage: 'fehler',
        titel: 'Sekretariat: Statuskette prüfen', zeilen: ergebnis.alarm }),
    }).catch(() => hinweise.push('Alarm an Telegram nicht zugestellt'));
  }

  if (nachlaufModus) {
    fs.writeFileSync(path.join(SPEC, `report-neuheiten-nachlauf-ki-${jetzt.toISOString().slice(0, 10).replace(/-/g, '')}.md`),
      ohneMieter(nachlaufKiReport(ergebnis, stand, hinweise, Math.max(1, Math.round((Date.now() - beginn) / 60_000)))), 'utf-8');
    log('Nachlauf-Report geschrieben');
    return 0;
  }

  const { zeilen } = vorgangsZeilen(ergebnis.vorgaenge, stand.elemente);
  if (!zeilen.length && !ergebnis.einzeln.length && !ergebnis.alarm.length) {
    log('neuheiten: kein Vorgang zur Freigabe — kein Report');
    for (const h of hinweise) warn(`neuheiten: ${h}`);
    return 0;
  }
  const stempel = jetzt.toISOString().slice(0, 16).replace(/[-:]/g, '').replace('T', '-');
  const name = `report-neuheiten-stunde-${stempel}.md`;
  const inhalt = ohneMieter(stundenReportSekretariat({ ergebnis, elemente: stand.elemente, jetzt, hinweise }));
  fs.mkdirSync(STUNDEN, { recursive: true });
  fs.writeFileSync(path.join(STUNDEN, name), inhalt, 'utf-8');
  let hochgeladen = false;
  if (app) {
    await app.adapter.uploadFile({ path: `${DROPBOX_REPORTS}/${name}`, body: dropboxText(inhalt), contentType: 'text/markdown; charset=utf-8' })
      .then(() => { hochgeladen = true; }).catch((e: any) => hinweise.push(`Report-Upload fehlgeschlagen: ${e?.message ?? e}`));
  }
  /* STUMM SEIT 15.11.2026 (Owner-Rüge „Kanal überfrachtet"): keine Telegram-
     Nachricht je Stundenlauf. Neue Vorgänge erscheinen gesammelt im nächsten
     Briefing (Zuordnungsfragen), der Report geht weiter nach Dropbox. Einzige
     Ausnahme: Frist ≤ 2 Tage ab Erfassung oder Betrag ≥ 1.000 €. Netz-Treffer
     ohne Vorgang nie; der iCloud-Hinweis nur noch im Morgenbriefing. */
  /* Die Vorlauf-Suche meldet nicht: 15 Minuten später zeigt das Briefing dieselben Vorgänge. */
  /* Telegram-Diät 29.11.2026: je Vorgang genau einmal (Merker DRINGEND_MERKER), erneut nur
     bei näherer Frist. Ohne Merkdatei gilt alles vor diesem Lauf Entstandene als gemeldet. */
  const merkerAlt = fs.existsSync(DRINGEND_MERKER)
    ? ladeJsonSicher<DringendMerker>(DRINGEND_MERKER) as DringendMerker
    : dringendGrundstand(stand.vorgaenge, new Date(beginn));
  const auswahl = vb ? { zeilen: [] as string[], merker: merkerAlt, gemeldet: [] as string[] }
    : dringendAuswahl({ ergebnis, elemente: stand.elemente, jetzt, merker: merkerAlt });
  /* Nicht zugestellte Meldungen des Vorlaufs kommen im nächsten Lauf wieder mit (Review 29.11.2026):
     dringendAuswahl sieht nur die Vorgänge DIESES Laufs. */
  const ausstehend = vb ? [] : (ladeJsonSicher<{ zeilen?: string[] }>(DRINGEND_AUSSTEHEND).zeilen ?? []);
  /* Umbau Stufe 5: Fristen aus der EINEN Terminliste über alle offenen/wartenden Vorgänge — auch überfällige und
     KI-Fristen von Vorgängen, die dieser Lauf nicht berührt hat. Je Vorgang/Termin/Phase genau einmal. */
  const terminMerkerAlt = ladeJsonSicher<TerminMerker>(TERMIN_MERKER) as TerminMerker;
  const td = vb ? { zeilen: [] as string[], merker: terminMerkerAlt, gemeldet: [] as string[] }
    : terminDringend({ vorgaenge: stand.vorgaenge, jetzt, merker: terminMerkerAlt,
      schonGemeldet: (k, t) => auswahl.merker[k]?.frist === t });
  const dringend = [...new Set([...ausstehend, ...auswahl.zeilen.map(ohneMieter), ...td.zeilen.map(ohneMieter)])];
  let zugestellt = !dringend.length;
  if (dringend.length) {
    await fetch('http://127.0.0.1:18789/api/internal/notify', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, signal: AbortSignal.timeout(15_000),
      body: JSON.stringify({ message: dringend[0], severity: 'warn', lage: 'hinweis', titel: 'Dringend', zeilen: dringend,
        fuss: [hochgeladen ? `Report ${name} (Dropbox)` : `Report ${name} nur lokal`] }),
    }).then((r) => { if (!r.ok) hinweise.push(`Telegram ${r.status}`); else zugestellt = true; })
      .catch((e: any) => hinweise.push(`Telegram-Hinweis fehlgeschlagen: ${e?.message ?? e}`));
  }
  /* Merker nur nach Zustellung (sonst versucht es der nächste Lauf erneut); Grundstand immer. */
  /* Merker immer fortschreiben (die Auswahl gilt als gemeldet); scheitert die Zustellung, bleiben die
     Zeilen in DRINGEND_AUSSTEHEND und gehen im nächsten Lauf mit. */
  if (!probe && !vb) {
    schreibeJsonAtomar(DRINGEND_MERKER, auswahl.merker);
    schreibeJsonAtomar(TERMIN_MERKER, td.merker);
    if (zugestellt) { if (ausstehend.length) schreibeJsonAtomar(DRINGEND_AUSSTEHEND, { zeilen: [] }); }
    else schreibeJsonAtomar(DRINGEND_AUSSTEHEND, { zeilen: dringend, seit: new Date().toISOString() });
  }
  log(`neuheiten: ${zeilen.length} Vorgang/Vorgänge, ${ergebnis.einzeln.length} Netz-Treffer, ${dringend.length} dringend gemeldet`);
  for (const h of hinweise) warn(`neuheiten: ${h}`);
  log(`Report ${name}`);
  return hinweise.some((h) => /fehlgeschlagen|Abbruch|nicht lesbar \(/.test(h)) ? 1 : 0;
}

/** Nachlauf-Report: Vorgangsliste, Vergleich Regeln vs. KI, Kosten. */
function nachlaufKiReport(e: LaufErgebnis | null, s: ReturnType<typeof ladeSpeicher>, hinweise: string[], dauer: number): string {
  /* Summen über den ganzen Nachlauf (alle Teilläufe), nicht nur den letzten. */
  const alleSt = Object.values(s.elemente);
  const anzahl = (st: string) => alleSt.filter((x) => x.status === st).length;
  const vorgefiltert = alleSt.filter((x) => x.status === 'abgelegt' && x.vorfilter).length;
  const z = { erfasst: alleSt.length, vorgefiltert, bewertet: alleSt.filter((x) => x.bewertung).length,
    abgelegtKi: anzahl('abgelegt') - vorgefiltert, vorschlag: anzahl('vorschlag'), netzEinzeln: anzahl('netz'),
    wartet: anzahl('wartet') + anzahl('erfasst'), fehler: anzahl('fehler') };
  const kosten = (() => {
    try {
      return fs.readFileSync(path.join(SEK_ZUSTAND, 'kosten.jsonl'), 'utf-8').split('\n').filter(Boolean)
        .map((l) => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean)
        .reduce((a: any, k: any) => ({ ein: a.ein + (k.tokensEin || 0), aus: a.aus + (k.tokensAus || 0), aufrufe: a.aufrufe + (k.aufrufe || 0) }), { ein: 0, aus: 0, aufrufe: 0 });
    } catch { return { ein: 0, aus: 0, aufrufe: 0 }; }
  })();
  const usd = Math.round(((kosten.ein * 3 + kosten.aus * 15) / 1_000_000) * 100) / 100;
  const alarm = e?.alarm ?? [];
  const { zeilen, kenntnis } = vorgangsZeilen(s.vorgaenge, s.elemente);
  // Regeln (Nachlauf heute Vormittag): Mail-Vorschläge vor 10:00 und relevante Dokumente des Registers
  const regelMails = new Set(fs.readFileSync(path.join(MAIL_ZUSTAND, 'vorschlaege.jsonl'), 'utf-8').split('\n').filter(Boolean)
    .map((l) => JSON.parse(l)).filter((v) => v.erstelltIso < '2026-10-27T10:00').map((v) => v.id));
  const regelDoks = new Set(['sharepoint', 'onedrive', 'dropbox'].flatMap((q) => ladeDokRegister(path.join(DOK_ZUSTAND, `${q}.jsonl`)))
    .filter((x) => x.relevant).map((x) => x.kennung));
  /* Relevant ist, was die KI in einen Vorgang gelegt hat. Netz-Treffer, die die
     KI selbst als nicht relevant bewertet, zählen nicht als „kommen dazu" —
     sie stehen getrennt (Chat-Review 27.10.2026). */
  const kiRelevant = (st: any) => st.status === 'vorschlag';
  const alle = Object.values(s.elemente);
  const regelSet = new Set([...regelMails, ...regelDoks]);
  const weg = alle.filter((st) => regelSet.has(st.kennung) && !kiRelevant(st));
  const neu = alle.filter((st) => !regelSet.has(st.kennung) && kiRelevant(st));
  const nurNetz = alle.filter((st) => st.status === 'netz');
  const bleiben = alle.filter((st) => regelSet.has(st.kennung) && kiRelevant(st));
  const mails = alle.filter((x) => x.typ === 'mail'); const doks = alle.filter((x) => x.typ === 'dokument');
  const zeile = (st: any) => `| \`${st.kennung}\` | ${st.datum.slice(0, 10)} | ${zelle(st.typ === 'mail' ? st.von : st.von)} | ${zelle(st.titel).slice(0, 70)} | ${zelle(st.begruendung).slice(0, 200)} |`;
  return [
    '---',
    'titel: Neuheiten-Nachlauf mit KI – Vorgänge seit 18.10.',
    `status: ${alarm.length ? 'hinweis' : 'aktion'}`,
    'aufgabe: Nachlauf seit 18.10.2026 komplett mit der KI neu bewerten (Sekretariat Stufe 1), Vorgangsliste, Vergleich Regeln vs. KI, Kosten',
    `ergebnis: [ ${[`${alle.length} Neuheiten bewertet (Mails ${mails.length}, Dokumente ${doks.length}): ${zeilen.length} Vorgänge zur Freigabe, + ${kenntnis} zur Kenntnis, ${alle.filter((x) => x.status === 'netz').length} Netz-Treffer`,
      `Regeln vs. KI: ${bleiben.length} bleiben, ${weg.length} fallen weg, ${neu.length} kommen dazu (+ ${nurNetz.length} nur Netz, KI nicht relevant)`,
      `KI-Kosten Nachlauf: ${kosten.aufrufe} Aufrufe, ${kosten.ein} + ${kosten.aus} Tokens ≈ ${usd.toFixed(2)} $ (claude-sonnet-4-6)`].map((x) => JSON.stringify(x)).join(', ')} ]`,
    'aktion: "Vorgänge durchsehen; Korrekturen (anderer Vorschlag, nicht relevant, anderes Objekt) im Chat nennen — sie werden für Stufe 2 gesammelt"',
    'tests: n/a',
    'rote_zone: nein',
    `dauer_min: ${dauer}`,
    '---',
    '',
    '# Neuheiten-Nachlauf mit KI seit 18.10.2026',
    '',
    '**AUTO · Sekretariat Stufe 1** · Zeiten UTC · Datenklassifizierung: intern/privat',
    '',
    `Statuskette: erfasst ${z.erfasst} · vorgefiltert ${z.vorgefiltert} · KI bewertet ${z.bewertet} (nicht relevant ${z.abgelegtKi}, Vorschlag ${z.vorschlag}, Netz ${z.netzEinzeln}) · wartet ${z.wartet} · Fehler ${z.fehler}.`,
    '',
    '## Vorgänge zur Freigabe',
    '',
    ...vorgangsTabelle(zeilen),
    '',
    ...freigabeZeilenVorgaenge(zeilen),
    '',
    `+ ${kenntnis} Vorgänge nur zur Kenntnis (im Speicher, ohne Freigabe).`,
    '',
    '## Netz-Treffer ohne Vorgang (KI: nicht relevant — liegen in der Nicht-relevant-Ablage mit Netz-Vermerk)',
    '',
    ...einzelTabelle(alle.filter((x) => x.status === 'netz') as any),
    '',
    '## Vergleich Regeln (Nachlauf 09:54/10:27) vs. KI',
    '',
    `| | Regeln relevant | KI relevant | bleiben | fallen weg | kommen dazu | nur Netz (KI: nicht relevant) |`,
    `|---|---:|---:|---:|---:|---:|---:|`,
    `| Mails | ${[...regelMails].length} | ${mails.filter(kiRelevant).length} | ${bleiben.filter((x) => x.typ === 'mail').length} | ${weg.filter((x) => x.typ === 'mail').length} | ${neu.filter((x) => x.typ === 'mail').length} | ${nurNetz.filter((x) => x.typ === 'mail').length} |`,
    `| Dokumente | ${[...regelDoks].length} | ${doks.filter(kiRelevant).length} | ${bleiben.filter((x) => x.typ === 'dokument').length} | ${weg.filter((x) => x.typ === 'dokument').length} | ${neu.filter((x) => x.typ === 'dokument').length} | ${nurNetz.filter((x) => x.typ === 'dokument').length} |`,
    '',
    '### Fallen weg (Regeln relevant, KI nicht)',
    '', '| Kennung | Datum | Von/Ort | Titel | Begründung |', '|---|---|---|---|---|', ...weg.map(zeile), '',
    '### Kommen dazu (KI relevant, Regeln nicht)',
    '', '| Kennung | Datum | Von/Ort | Titel | Begründung |', '|---|---|---|---|---|', ...neu.map(zeile), '',
    '## Kosten',
    '',
    `${kosten.aufrufe} Aufrufe, ${kosten.ein} Eingabe- und ${kosten.aus} Ausgabe-Tokens, geschätzt ${usd.toFixed(2)} $ (Listenpreis 3 $/15 $ je Mio. Tokens). Protokoll: \`artifacts/personal/sekretariat/kosten.jsonl\`.`,
    '',
    ...(alarm.length || hinweise.length ? ['## Hinweis', '', ...[...alarm, ...hinweise].map((h) => `- ${h}`), ''] : []),
    'Rote Zone berührt: nein. Postfächer und Ablagen nur gelesen; nichts ausgeführt.',
    '',
    '## Owner-Aktion',
    '',
    'Vorgänge durchsehen; Korrekturen im Chat nennen.',
    '',
  ].join('\n');
}

/** Stand der Vorlauf-Suche für das Briefing schreiben (atomar). */
function schreibeVorbriefing(vb: VorbriefingSammler, beginn: number, abbruch?: string): VorbriefingStand {
  /* Seit 15.11.2026 alle Vorgänge seit der letzten Vorlauf-Suche, nicht nur die dieses Laufs:
     die Stundenläufe melden nicht mehr selbst. */
  const vorher = ladeJsonSicher<VorbriefingStand>(VORBRIEFING_DATEI).zeit ?? null;
  let alle: Vorgang[] = [];
  let elementeAlle: Record<string, ElementStand> = {};
  try { ({ vorgaenge: alle, elemente: elementeAlle } = ladeSpeicher(SEK_ZUSTAND)); } catch { /* nur dieser Lauf */ }
  const stand: VorbriefingStand = {
    zeit: new Date().toISOString(),
    dauerSek: Math.round((Date.now() - beginn) / 1000),
    kostenUsd: vb.ergebnis?.kostenUsd ?? 0,
    ...(abbruch ? { abbruch } : {}),
    quellen: vb.quellen,
    fragen: zuordnungsFragen(vorgaengeSeitVorlauf(vb.ergebnis?.vorgaenge ?? [], alle, vorher), vb.textSicher ?? ((t) => ohneZugangsdaten(t)),
      // Beträge > 100.000 € aus der Extraktion: „Betrag prüfen" statt Dringend (29.11.2026)
      (v) => betraegeVon(v.elemente.map((k) => elementeAlle[k])).unplausibel),
  };
  fs.mkdirSync(path.dirname(VORBRIEFING_DATEI), { recursive: true });
  const zwischen = `${VORBRIEFING_DATEI}.tmp-${process.pid}`;
  fs.writeFileSync(zwischen, JSON.stringify(stand, null, 1));
  fs.renameSync(zwischen, VORBRIEFING_DATEI);
  return stand;
}

/**
 * Vorlauf-Suche: derselbe Sekretariat-Lauf wie stündlich, dazu Gesendet und
 * Yahoo alle Ordner, Kostendeckel 1,50 $, Zeitlimit 10 min. Das Ergebnis
 * liest das Briefing aus VORBRIEFING_DATEI — es wartet nie auf diesen Lauf.
 */
async function vorbriefingLauf(): Promise<number> {
  const beginn = Date.now();
  const vb: VorbriefingSammler = { quellen: [] };
  const uhr = setTimeout(() => {
    schreibeVorbriefing(vb, beginn, 'Zeitlimit 10 min überschritten');
    warn('vorbriefing: Zeitlimit 10 min überschritten — Abbruch');
    process.exit(1);
  }, VORBRIEFING_ZEITLIMIT_MS);
  let code = 0;
  let abbruch: string | undefined;
  try {
    if (sekEinstellungen().modus === 'ki' && env('ANTHROPIC_API_KEY')) code = await sekretariatLauf(false, vb);
    else { abbruch = 'Sekretariat im Modus „regeln" — keine Zuordnungsfragen'; code = await lauf(); }
  } catch (e: any) {
    abbruch = `Fehler: ${String(e?.message ?? e).slice(0, 160)}`;
    code = 1;
  } finally { clearTimeout(uhr); }
  if (vb.ergebnis?.kostendeckel) abbruch ??= `Kostendeckel ${VORBRIEFING_DECKEL_USD.toFixed(2)} $ erreicht – Rest im nächsten Lauf`;
  const st = schreibeVorbriefing(vb, beginn, abbruch);
  log(`vorbriefing: ${st.dauerSek} s, ${st.kostenUsd} $, Quellen ${st.quellen.filter((q) => q.ok).length}/${st.quellen.length} ok, `
    + `${st.fragen.length} Zuordnungsfrage(n)${abbruch ? `, ${abbruch}` : ''}`);
  return code;
}

/**
 * Ist laut Zeitplan jetzt eine Vorlauf-Suche dran? Liefert den Schlüssel
 * „morgen|2026-11-16" oder null. Ohne frische Plandatei (Gateway aus) gilt der
 * Plan ohne Reisen, also Berliner Zeit 07:00/21:00.
 */
function vorlaufNachPlan(jetzt: Date): string | null {
  const stand = leseZeitplan();
  const frisch = stand && jetzt.getTime() - Date.parse(stand.erstellt) < ZEITPLAN_ALT_STUNDEN * 3600_000;
  const plan = frisch ? stand!.eintraege : tagesplan(jetzt, { morgen: '07:00', abend: '21:00' }, []);
  const e = faelligerVorlauf(plan, jetzt);
  if (!e) return null;
  const schluessel = `${e.art}|${e.datum}`;
  return ladeJsonSicher<{ schluessel?: string }>(VORBRIEFING_ERLEDIGT).schluessel === schluessel ? null : schluessel;
}

/**
 * Rückschau Kontakt-Lernsignal (Owner-Freigabe 19.12.2026 06:28, Punkt 4): gesendete Mails aller Postfächer der letzten
 * `--tage` (Vorgabe 90) einmalig auswerten. `--probe` schreibt nichts, `--alle` übergeht den Merker. Ausgabe: JSON-Zusammenfassung auf stdout.
 */
async function kontakteRueckschau(): Promise<number> {
  const tage = Number(argv.includes('--tage') ? argv[argv.indexOf('--tage') + 1] : 90) || 90;
  const seit = new Date(Date.now() - tage * 86_400_000).toISOString();
  const imap = imapKonten();
  const mails: Array<{ postfach: string; mailId: string; betreff: string; an: string[]; zeit: string; text?: string }> = [];
  const quellen: Record<string, number | string> = {};
  for (const p of [OWNER, DATA, POSTFACH.rechnung, hansDampfPostfach(), ...imap.map((k) => k.postfach)].filter((x): x is string => !!x)) {
    const k = imap.find((x) => x.postfach === p);
    try {
      const l = k ? await imapGesendetEigene(k, seit) : await gesendetMitGespraech(p, seit);
      quellen[p] = l.length;
      mails.push(...l.map((m: any) => ({ postfach: m.postfach, mailId: m.mailId, betreff: m.betreff, an: m.an, zeit: m.zeit, ...(m.text ? { text: m.text } : {}) })));
    } catch (e: any) { quellen[p] = `nicht lesbar: ${String(e?.message ?? e).slice(0, 100)}`; }
  }
  /* Rückstand-KI (19.12.2026): nur die gelesenen gesendeten Mails als Datei ausgeben (Betreff, Empfänger, Zeit, Verlauf;
     ohne Text) — rein lesend, keine KI, keine Kontakte. */
  if (argv.includes('--gesendet-export')) {
    const ziel = argv[argv.indexOf('--gesendet-export') + 1];
    fs.writeFileSync(ziel, JSON.stringify(mails.map(({ text: _t, ...m }) => m)));
    log(JSON.stringify({ tage, quellen, mails: mails.length, datei: ziel }));
    return 0;
  }
  const { query, closePool } = await import('../src/shared/db/index.js');
  try {
  const r = await kontakteLernen({ zustand: SEK_ZUSTAND, relevanz: REGELN, mails, ki: anthropicClient(env('ANTHROPIC_API_KEY')), log: warn,
    schreiben: !probe, jetzt: new Date(), eigeneAdressen: imap.map((k) => k.postfach), alleNeu: argv.includes('--alle'),
    eingang: async (a) => (await query<{ titel: string; datum: string }>(
      `SELECT coalesce(daten->>'titel', '') AS titel, coalesce(daten->>'datum', '') AS datum FROM sek_elemente
        WHERE lower(daten->>'von') = $1 ORDER BY daten->>'datum' DESC LIMIT 4`, [a])).rows });
  log(JSON.stringify({ tage, quellen, ...r, kostenUsd: kostenUsd(r.tokensEin, r.tokensAus) }, null, 1));
  return r.fehler.length ? 1 : 0;
  } finally { await closePool?.(); }
}

async function main(): Promise<number> {
  if (argv.includes('--kontakte-rueckschau')) return await kontakteRueckschau();
  let vorlaufSchluessel: string | null = null;
  if (vorbriefing && nachPlan) {
    vorlaufSchluessel = vorlaufNachPlan(new Date());
    if (!vorlaufSchluessel) return 0; // nichts fällig — still beenden, ohne Sperre
  }
  const frei = sperre(SPERRE);
  if (!frei) { log('neuheiten: ein anderer Lauf ist aktiv — übersprungen'); return 0; }
  try {
    if (vorbriefing) {
      const code = await vorbriefingLauf();
      if (vorlaufSchluessel) {
        fs.mkdirSync(path.dirname(VORBRIEFING_ERLEDIGT), { recursive: true });
        fs.writeFileSync(VORBRIEFING_ERLEDIGT, JSON.stringify({ schluessel: vorlaufSchluessel, zeit: new Date().toISOString() }));
        log(`vorbriefing: nach Plan für ${vorlaufSchluessel}`);
      }
      return code;
    }
    if (sekNachlauf || sekNurBericht) return await sekretariatLauf(true);
    if (!nur && !nachlauf && !probe && sekEinstellungen().modus === 'ki' && env('ANTHROPIC_API_KEY')) {
      return await sekretariatLauf(false);
    }
    return await lauf();
  } finally { frei(); }
}

main().then((code) => process.exit(code)).catch((e: any) => {
  warn(`neuheiten Fehler: ${e?.message ?? e}`);
  process.exit(1);
});
