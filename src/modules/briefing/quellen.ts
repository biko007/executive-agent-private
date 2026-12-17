/**
 * briefing/quellen — Daten für die neuen Briefing-Abschnitte holen.
 *
 * Jede Funktion wirft bei einem Ausfall; der Aufrufer macht daraus eine
 * „nicht abrufbar"-Zeile. Nichts hier schreibt.
 */
import fs from 'node:fs';
import path from 'node:path';
import { query as dbQuery } from '../../shared/db/index.js';
import { listAccounts } from '../banking/index.js';
import { listTrips } from '../travel/index.js';
import { kopfblockLesen } from '../report-telegram/index.js';
import { ccEinordnung, VERALTET_TAGE } from './abschnitte.js';
import type { CcLoginStand, CcReport, FristErledigt, KontoStand, NkFrist, ReiseKurz, TradingStatus, TradingTag, VorbriefingStand } from './abschnitte.js';
import { reiseFluege, type ReiseFluege } from './zeitplan.js';
import { AKTION_TAGE, berichtTag, entwurfStand, istSendeAktion, mailZiele, offeneAktionen } from './aktionen.js';
import type { MailKurz, MailZiel, OffeneAktionen } from './aktionen.js';

const HOME = process.env.HOME || '/home/biko';

/** Die beiden Report-Ablagen. Andere Stränge haben keine Reportköpfe. */
export const REPORT_ABLAGEN: { strang: 'bikosoc' | 'hdcc'; dir: string }[] = [
  { strang: 'bikosoc', dir: path.join(HOME, 'bikosoc-spec') },
  { strang: 'hdcc', dir: path.join(HOME, 'hdcc-spec') },
];

/** Rohstatus aus dem Kopfblock. kopfblockLesen() bildet unbekannte Werte auf
 *  „hinweis" ab — für HDCC (DONE/BLOCKED) braucht es das Original. */
function rohStatus(kopf: string): string {
  const m = /^status:\s*(.+)$/m.exec(kopf);
  return m ? m[1].trim().replace(/^["']|["']$/g, '') : '';
}

/**
 * Ergebnis-Reports, die seit `seit` geschrieben wurden. Übernahme-Quittungen
 * (typ: uebernahme) zählen nicht — sie sagen nur, dass ein Auftrag abgeholt
 * wurde.
 */
export function leseCcReports(seit: Date, ablagen = REPORT_ABLAGEN): CcReport[] {
  const ergebnis: CcReport[] = [];
  for (const { strang, dir } of ablagen) {
    if (!fs.existsSync(dir)) continue;
    for (const datei of fs.readdirSync(dir)) {
      if (!/^report-.*\.md$/.test(datei)) continue;
      const voll = path.join(dir, datei);
      const st = fs.statSync(voll);
      if (!st.isFile() || st.mtime < seit) continue;
      // Nur der Kopf wird gebraucht; Reports können groß sein.
      const fd = fs.openSync(voll, 'r');
      const puffer = Buffer.alloc(4096);
      const n = fs.readSync(fd, puffer, 0, puffer.length, 0);
      fs.closeSync(fd);
      const anfang = puffer.subarray(0, n).toString('utf-8');
      const kopf = kopfblockLesen(anfang);
      if (!kopf || kopf.typ === 'uebernahme') continue;
      const kopfText = anfang.split('\n---')[0];
      ergebnis.push({
        datei, strang,
        titel: kopf.titel,
        statusRoh: rohStatus(kopfText),
        aktion: kopf.aktion,
        zeit: st.mtime.toISOString(),
      });
    }
  }
  return ergebnis.sort((a, b) => a.zeit.localeCompare(b.zeit));
}

/** Merkdatei der erledigten Owner-Aktionen. Punkt vorn: Der Report-Watcher
 *  liest nur report-*.md, der Docs-Spiegel keine Punktdateien. */
export const ERLEDIGT_DATEI = path.join(HOME, 'bikosoc-spec', '.aktionen-erledigt.json');

export interface ErledigtEintrag {
  /** `<strang>:<datei>` */
  schluessel: string;
  zeit: string;
  grund: string;
}

export function ladeErledigt(datei = ERLEDIGT_DATEI): ErledigtEintrag[] {
  try {
    const d = JSON.parse(fs.readFileSync(datei, 'utf-8'));
    return Array.isArray(d) ? d : [];
  } catch { return []; }
}

/** Neue Einträge anhängen; vorhandene Schlüssel bleiben, wie sie sind. Atomar über eine Zwischendatei. */
export function vermerkeErledigt(neu: ErledigtEintrag[], datei = ERLEDIGT_DATEI): void {
  if (neu.length === 0) return;
  const alle = ladeErledigt(datei);
  const da = new Set(alle.map(e => e.schluessel));
  for (const e of neu) if (!da.has(e.schluessel)) { alle.push(e); da.add(e.schluessel); }
  const zwischen = `${datei}.tmp-${process.pid}`;
  fs.writeFileSync(zwischen, JSON.stringify(alle, null, 1));
  fs.renameSync(zwischen, datei);
}

/** Alle Reports mit offenem Status, samt Mailziel bei „Entwurf … senden". */
export function leseOffeneCcReports(ablagen = REPORT_ABLAGEN): (CcReport & { ziel?: MailZiel })[] {
  const ergebnis: (CcReport & { ziel?: MailZiel })[] = [];
  for (const r of leseCcReports(new Date(0), ablagen)) {
    if (ccEinordnung(r.statusRoh) !== 'offen') continue;
    if (!istSendeAktion(r.aktion)) { ergebnis.push(r); continue; }
    const dir = ablagen.find(a => a.strang === r.strang)!.dir;
    const ziel = mailZiele(fs.readFileSync(path.join(dir, r.datei), 'utf-8'));
    ergebnis.push(ziel.an.length ? { ...r, ziel } : r);
  }
  return ergebnis;
}

export interface PostfachStand { gesendet: MailKurz[]; entwuerfe: MailKurz[] }

/** Was `yahooPostfachStand` von ImapFlow braucht — im Test ersetzbar. */
export interface ImapLesend {
  list(): Promise<Array<{ path: string; specialUse?: string }>>;
  getMailboxLock(pfad: string, o: { readOnly: true }): Promise<{ release(): void }>;
  search(q: { since: Date }, o: { uid: true }): Promise<number[] | false>;
  fetch(bereich: string, q: { envelope: true; internalDate: true }, o: { uid: true }): AsyncIterable<any>;
}

/**
 * Yahoo Sent und Draft, nur lesend (EXAMINE, kein Lesevermerk) — Vorschlag 4b,
 * Owner-Freigabe 07.11.2026: Die Anker-Entwürfe lagen in Yahoo und wurden von
 * dort gesendet; die Prüfung sah sie bis dahin nicht.
 */
export async function yahooPostfachStand(c: ImapLesend, seitIso: string): Promise<PostfachStand> {
  const ordner = await c.list();
  const sent = ordner.find(o => o.specialUse === '\\Sent')?.path;
  const draft = ordner.find(o => o.specialUse === '\\Drafts')?.path;
  const lies = async (pfad: string | undefined, seit: Date | null): Promise<MailKurz[]> => {
    if (!pfad) return [];
    const sperre = await c.getMailboxLock(pfad, { readOnly: true });
    try {
      const uids = await c.search({ since: seit ?? new Date(0) }, { uid: true });
      if (!uids || !uids.length) return [];
      const raus: MailKurz[] = [];
      for await (const m of c.fetch(uids.join(','), { envelope: true, internalDate: true }, { uid: true })) {
        const zeit = (m.envelope?.date ?? m.internalDate) as Date | undefined;
        raus.push({
          betreff: String(m.envelope?.subject || ''),
          an: (m.envelope?.to || []).map((x: any) => String(x?.address || '').toLowerCase()).filter(Boolean),
          zeit: zeit ? new Date(zeit).toISOString() : '',
        });
      }
      return raus;
    } finally { sperre.release(); }
  };
  /* IMAP SINCE ist tagesgenau; die Zeitgrenze prüft entwurfStand selbst. */
  const gesendet = (await lies(sent, new Date(Date.parse(seitIso) - 86_400_000))).filter(m => m.zeit >= seitIso);
  const entwuerfe = await lies(draft, null);
  return { gesendet, entwuerfe };
}

/** Zwei Postfachstände zusammenlegen (M365 + Yahoo). */
export function postfaecherVereint(...staende: PostfachStand[]): PostfachStand {
  return { gesendet: staende.flatMap(s => s.gesendet), entwuerfe: staende.flatMap(s => s.entwuerfe) };
}

/** graphRequest wiederholt bis zu viermal mit je 20 s — so lange darf das Briefing nicht warten. */
export const POSTFACH_ZEITLIMIT_MS = 10_000;

/**
 * Offene Aktionen prüfen (Owner-Auftrag 29.10.2026): gesendete Entwürfe
 * herausnehmen und in der Merkdatei vermerken, ältere als 7 Tage zählen.
 * `holePostfach` liest Gesendete Elemente und Entwürfe; schlägt es fehl, bleibt
 * die Liste ohne Postfachprüfung und `postfachAusfall` ist gesetzt.
 */
export async function pruefeOffeneAktionen(opts: {
  heute: string;
  /** erster Berichtstag, der einzeln erscheint (Abend: heute, Morgen: gestern) */
  abTag: string;
  holePostfach: (seitIso: string) => Promise<PostfachStand>;
  ablagen?: typeof REPORT_ABLAGEN;
  erledigtDatei?: string;
  jetzt?: Date;
  /** Höchstdauer der Postfachabfrage; das ganze Briefing hat nur 45 s. */
  zeitlimitMs?: number;
}): Promise<{ offen: OffeneAktionen; postfachAusfall: boolean; neuErledigt: ErledigtEintrag[] }> {
  const datei = opts.erledigtDatei ?? ERLEDIGT_DATEI;
  const reports = leseOffeneCcReports(opts.ablagen);
  const erledigt = new Set(ladeErledigt(datei).map(e => e.schluessel));
  const grenze = new Date(Date.parse(`${opts.heute}T00:00:00Z`) - AKTION_TAGE * 86_400_000).toISOString().slice(0, 10);
  const zuPruefen = reports.filter(r => r.ziel && !erledigt.has(`${r.strang}:${r.datei}`)
    && berichtTag(r.datei, r.zeit) >= grenze);
  const hinweise = new Map<string, string>();
  const neuErledigt: ErledigtEintrag[] = [];
  let postfachAusfall = false;
  if (zuPruefen.length) {
    let pf: PostfachStand | null = null;
    let uhr: ReturnType<typeof setTimeout> | undefined;
    const limit = new Promise<never>((_, nein) => {
      uhr = setTimeout(() => nein(new Error('Postfach-Zeitlimit')), opts.zeitlimitMs ?? POSTFACH_ZEITLIMIT_MS);
    });
    try { pf = await Promise.race([opts.holePostfach(`${grenze}T00:00:00Z`), limit]); } catch { postfachAusfall = true; } finally { clearTimeout(uhr); }
    if (pf) {
      for (const r of zuPruefen) {
        const schluessel = `${r.strang}:${r.datei}`;
        // Gesendet zählt ab eine Stunde vor dem Report: Der Entwurf entsteht kurz
        // vor dem Report, eine frühere Mail im selben Strang ist nicht dieser Entwurf.
        const seit = new Date(Date.parse(r.zeit) - 3600_000).toISOString();
        const st = entwurfStand(r.ziel!, pf.gesendet, pf.entwuerfe, seit, r.zeit);
        if (st.stand === 'gesendet') {
          neuErledigt.push({ schluessel, zeit: (opts.jetzt ?? new Date()).toISOString(), grund: `gesendet ${st.zeit} an ${st.an}` });
          erledigt.add(schluessel);
        } else if (st.stand === 'fehlt') {
          hinweise.set(schluessel, 'Entwurf nicht mehr in Entwürfe, keine gesendete Mail gefunden');
        }
      }
    }
  }
  vermerkeErledigt(neuErledigt, datei);
  return { offen: offeneAktionen(reports, opts.heute, opts.abTag, erledigt, hinweise), postfachAusfall, neuErledigt };
}

/** Sekretariat-Zustand (Stufe 1, Dateien statt Tabelle). */
export const SEKRETARIAT_VORGAENGE = path.join(HOME, '.openclaw/workspace/artifacts/personal/sekretariat/vorgaenge.json');
/** Vorlauf, wenn eine Frist keinen eigenen nennt. */
export const SEKRETARIAT_VORLAUF_TAGE = 14;

/**
 * Fristen, die an offenen Sekretariat-Vorgängen hängen (`fristen: [{termin,
 * was, vorlaufTage}]`, Owner-Auftrag 29.10.2026 — für Fristen ohne Objekt, die
 * `objekt_fristen` nicht aufnehmen kann). Ab dem Vorlauf bis zur Erledigung
 * des Vorgangs, auch überfällig.
 */
export function leseSekretariatFristen(heute: string, datei = SEKRETARIAT_VORGAENGE): NkFrist[] {
  if (!fs.existsSync(datei)) return [];
  const d = JSON.parse(fs.readFileSync(datei, 'utf-8'));
  const liste: NkFrist[] = [];
  for (const v of Array.isArray(d?.vorgaenge) ? d.vorgaenge : []) {
    if (v?.status === 'erledigt' || !Array.isArray(v?.fristen)) continue;
    /* Ruhend (Owner-Freigabe 15.12.2026 23:01, Punkt 4): bis zum Wiedervorlagedatum schweigt der Vorgang. Nur eine Frist,
       die VOR dem Datum abläuft, erscheint — ab ihrem Vorlauf, als „ruht, aber Frist“. Spätere Fristen und die
       Wiedervorlage selbst kommen erst nach dem Wecken. */
    const ruhtBis: string | null = v.status === 'ruhend' && /^\d{4}-\d{2}-\d{2}$/.test(String(v.ruhen?.wiedervorlage)) ? v.ruhen.wiedervorlage : null;
    for (const f of v.fristen) {
      // Einzeln erledigt (Fristen-Abgleich 30.10.2026) — nie mehr überfällig zeigen
      if (f?.erledigt || !/^\d{4}-\d{2}-\d{2}$/.test(String(f?.termin))) continue;
      if (ruhtBis && (f.termin >= ruhtBis || /^wiedervorlage/i.test(String(f.was ?? '')))) continue;
      const tage = Math.round((Date.parse(`${f.termin}T00:00:00Z`) - Date.parse(`${heute}T00:00:00Z`)) / 86_400_000);
      const roh = f.vorlaufTage;
      const vorlauf = roh !== null && roh !== '' && Number.isFinite(Number(roh)) ? Number(roh) : SEKRETARIAT_VORLAUF_TAGE;
      if (tage > vorlauf) continue;
      const unberuehrt = String(v.aktualisiert || '').slice(0, 10) <= f.termin;
      /* Owner 17.12.2026: worauf der Vorgang wartet, steht gleich in der Zeile (Abbild-Feld `wartegrund`, sekretariat/wartegrund.ts). */
      const wg = v.wartegrund?.worauf ? ` – wartet auf ${v.wartegrund.worauf}${v.wartegrund.erwartet ? `, erwartet ${String(v.wartegrund.erwartet).slice(8, 10)}.${String(v.wartegrund.erwartet).slice(5, 7)}.` : ''}` : '';
      const was = `${String(f.was || v.titel)}${wg}`;
      liste.push({ objekt: String(v.objekt || 'Sekretariat'),
        bezeichnung: ruhtBis ? `ruht, aber Frist ${f.termin.slice(8, 10)}.${f.termin.slice(5, 7)}.: ${was}` : was, termin: f.termin, tage,
        stand: `${v.status}|${v.aktualisiert || ''}`,
        ...(tage < -VERALTET_TAGE && unberuehrt ? { veraltet: true } : {}),
        /* Freigabe gibt es nur für Vorgänge mit offenem Vorschlag; „wartet“ wartet auf die Gegenseite. */
        ...(v.status === 'offen' && v.vorschlag !== 'f' ? { freigabe: `Freigabe Vorgang ${v.kurz || v.kennung}` } : {}) });
    }
  }
  return liste;
}

/**
 * Bestand der Zuordnungsfragen (Telegram-Diät 29.11.2026, Review): alle offenen
 * Sekretariat-Vorgänge mit Vorschlag außer „f" (Kenntnis) — dieselbe Auswahl wie
 * `zuordnungsFragen`, aber über alle Vorgänge statt nur das Vorlauf-Fenster.
 */
export function leseOffeneZuordnungen(datei = SEKRETARIAT_VORGAENGE): number {
  if (!fs.existsSync(datei)) return 0;
  const d = JSON.parse(fs.readFileSync(datei, 'utf-8'));
  return (Array.isArray(d?.vorgaenge) ? d.vorgaenge : []).filter((v: any) => v?.status === 'offen' && v?.vorschlag !== 'f').length;
}

/**
 * Davon fällig (Owner-Entscheidung 03.12.2026, Briefing-Zeile „📋 Entscheidungen“):
 * Frist in höchstens zwei Tagen oder nur noch abgelaufene Frist.
 */
export function leseFaelligeEntscheidungen(heute = new Date().toISOString().slice(0, 10), datei = SEKRETARIAT_VORGAENGE): number {
  if (!fs.existsSync(datei)) return 0;
  const d = JSON.parse(fs.readFileSync(datei, 'utf-8'));
  const grenze = new Date(Date.parse(`${heute}T00:00:00Z`) + 2 * 86_400_000).toISOString().slice(0, 10);
  return (Array.isArray(d?.vorgaenge) ? d.vorgaenge : []).filter((v: any) => v?.status === 'offen' && v?.vorschlag !== 'f'
    && ((typeof v.frist === 'string' && v.frist.slice(0, 10) <= grenze) || (!v.frist && !!v.fristAbgelaufen))).length;
}

/**
 * Sekretariat-Vorgänge, die seit `seitIso` erledigt oder freigegeben wurden
 * (Abendbriefing „seit dem Morgen erledigt", Telegram-Diät 29.11.2026).
 * Maßgeblich ist `aktualisiert` des Vorgangs.
 */
export function leseVorgaengeErledigtSeit(seitIso: string, datei = SEKRETARIAT_VORGAENGE): number {
  if (!fs.existsSync(datei)) return 0;
  const d = JSON.parse(fs.readFileSync(datei, 'utf-8'));
  return (Array.isArray(d?.vorgaenge) ? d.vorgaenge : [])
    .filter((v: any) => (v?.status === 'erledigt' || v?.status === 'freigegeben') && String(v?.aktualisiert || '') >= seitIso).length;
}

/**
 * Offene Fristen aus beiden Quellen des NK-Tageslaufs: Abrechnungspflichten je
 * Mieter (nk_period_obligations) und Objektfristen (objekt_fristen).
 * Gelesen wird bis `grenzeTage`; Objektfristen mit heute erreichtem Vorlauf
 * kommen zusätzlich mit.
 */
export async function leseNkFristen(grenzeTage: number): Promise<NkFrist[]> {
  const { rows: pflichten } = await dbQuery<any>(
    `SELECT upper(p.code) AS objekt, o.year,
            to_char(o.service_deadline_at, 'YYYY-MM-DD') AS termin,
            (o.service_deadline_at - CURRENT_DATE)::int AS tage
       FROM nk_period_obligations o
       JOIN properties p ON p.id = o.property_id
      WHERE o.service_deadline_at IS NOT NULL
        AND o.status <> 'served'
        AND (o.service_deadline_at - CURRENT_DATE) <= $1`, [grenzeTage]);
  const { rows: fristen } = await dbQuery<any>(
    `SELECT upper(p.code) AS objekt, f.bezeichnung,
            to_char(f.termin, 'YYYY-MM-DD') AS termin,
            (f.termin - CURRENT_DATE)::int AS tage, f.vorlauf_tage,
            (f.updated_at::date <= f.termin) AS unberuehrt
       FROM objekt_fristen f
       JOIN properties p ON p.id = f.property_id
      WHERE f.erledigt_am IS NULL
        AND ((f.termin - CURRENT_DATE) <= $1
             OR (f.vorlauf_tage > 0 AND (f.termin - CURRENT_DATE) = f.vorlauf_tage))`, [grenzeTage]);
  return [
    ...pflichten.map((r: any) => ({
      objekt: r.objekt, bezeichnung: `NK-Abrechnung ${r.year} zustellen (§ 556 BGB)`,
      termin: r.termin, tage: Number(r.tage),
    })),
    ...fristen.map((r: any) => ({
      objekt: r.objekt, bezeichnung: r.bezeichnung, termin: r.termin, tage: Number(r.tage),
      vorlaufHeute: Number(r.vorlauf_tage) > 0 && Number(r.tage) === Number(r.vorlauf_tage),
      veraltet: Number(r.tage) < -VERALTET_TAGE && r.unberuehrt === true,
    })),
  ];
}

/** Heute (ab `seitIso`) vom Fristen-Abgleich erledigte Fristen, aus dem Audit. */
export async function leseFristenErledigt(seitIso: string): Promise<FristErledigt[]> {
  const { rows } = await dbQuery<any>(
    `SELECT after_jsonb AS a FROM audit_log
      WHERE action = 'frist.auto-erledigt' AND ts >= $1 ORDER BY ts`, [seitIso]);
  return rows.map((r: any) => ({
    objekt: String(r.a?.objekt || ''), text: String(r.a?.text || ''), erledigtAm: String(r.a?.erledigt_am || ''),
    // Keine Adresse und keine Domain: sie kann einen Mieternamen tragen (C5). Gegenseite aus dem Fristtext.
    an: /^\s*([^:]{2,40}):/.exec(String(r.a?.text || ''))?.[1]?.trim() || 'Gegenseite', vorschlag: r.a?.vorschlag_folgefrist,
  }));
}

export async function leseKonten(): Promise<KontoStand[]> {
  const konten = await listAccounts({ status: 'active' });
  return konten.map(k => ({
    status: k.status, accountType: k.accountType, currency: k.currency,
    currentBalance: k.currentBalance, lastSyncAt: k.lastSyncAt,
  }));
}

const TRADING_URL = 'http://127.0.0.1:18793/status';
/** Tagesbuch des Trading-Agents (gleiche Maschine, nur lesend). */
const TRADING_TAGESBUCH = path.join(HOME, '.openclaw/workspace/artifacts/personal/trading/report-ledger.json');

export async function leseTradingStatus(): Promise<TradingStatus> {
  const res = await fetch(TRADING_URL, { signal: AbortSignal.timeout(4000) });
  if (!res.ok) throw new Error(`Trading-Agent HTTP ${res.status}`);
  const d: any = await res.json();
  return { connected: !!d.connected, paperMode: d.paperMode, netLiquidation: d.netLiquidation };
}

export function leseTradingTagesbuch(): TradingTag[] {
  const d = JSON.parse(fs.readFileSync(TRADING_TAGESBUCH, 'utf-8'));
  return Array.isArray(d) ? d : [];
}

/** Flüge je Reise für den Ortszeit-Zeitplan (zeitplan.ts, 15.11.2026). */
export function leseReiseFluege(): ReiseFluege[] {
  return reiseFluege(listTrips());
}

/** Alle Reisesegmente (Flüge, Umstiege …) für die Etappen der Kurzfassung. */
export function leseReiseSegmente(): Array<{ type: string; datetime_local: string; title: string }> {
  return listTrips().flatMap(t => (t.segments || []).map(s => ({ type: s.type, datetime_local: s.datetime_local, title: s.title })));
}

/** Merkdatei des Banking-Wochenchecks (schreibt scripts/banking-wochencheck.ts). */
export const WOCHENCHECK_STAND = path.join(HOME, '.openclaw/workspace/artifacts/personal/banking-wochencheck/stand.json');
/** So lange nach dem Wochencheck steht der Zähler unklarer Buchungen im Morgenbriefing (einmal, am Folgetag). */
export const UNKLAR_ANZEIGE_STUNDEN = 24;
/** Link wie in banking/meldung.ts (BANK_VERBINDEN_LINK); hier wiederholt, weil das Banking-Modul ihn nicht exportiert. */
const BANK_VERBINDEN = 'https://app.bikobickel.de/dashboard/?tab=banking-connect';

/**
 * Banking nur bei Handlungsbedarf (Auftrag 15.11.2026): letzter Lauf je
 * Institut der letzten 36 h ist IMPORT_FAILED (mit Grund) oder eine
 * Erinnerung „Bank verbinden“ ohne späteren Abruf; dazu einmal nach dem
 * Wochencheck die Zahl unklarer Buchungen ab 25 €. Kontensumme und
 * Saldenalter stehen nur noch im Dashboard.
 */
export async function leseBankingHandlung(jetzt: Date, standDatei = WOCHENCHECK_STAND): Promise<string[]> {
  const { rows } = await dbQuery<any>(
    `SELECT DISTINCT ON (r.institution_id) i.name, r.status, coalesce(r.error_message, '') AS grund
       FROM banking_sync_runs r JOIN banking_institutions i ON i.id = r.institution_id
      WHERE r.started_at > now() - interval '36 hours' AND r.status <> 'RUNNING'
      ORDER BY r.institution_id, r.started_at DESC`);
  let stand: { letzterCheck?: string; unklar?: number } | null = null;
  try { stand = JSON.parse(fs.readFileSync(standDatei, 'utf-8')); } catch { /* keine Merkdatei — kein Zähler */ }
  return bankingHandlungZeilen(rows, stand, jetzt);
}

/** Reine Auswertung zu leseBankingHandlung (testbar ohne Datenbank). */
export function bankingHandlungZeilen(
  laeufe: Array<{ name: string; status: string; grund: string }>,
  stand: { letzterCheck?: string; unklar?: number } | null,
  jetzt: Date,
): string[] {
  const zeilen: string[] = [];
  for (const r of laeufe) {
    const name = String(r.name || 'Bank').split(' ')[0];
    if (r.status === 'IMPORT_FAILED') {
      const grund = String(r.grund || '').split('\n')[0].replace(/\s+/g, ' ').slice(0, 90);
      zeilen.push(`🏦 ${name}: Abruf fehlgeschlagen${grund ? ` – ${grund}` : ''} → ${BANK_VERBINDEN}`);
    } else if (r.status === 'REMINDER_SENT') {
      zeilen.push(`🏦 ${name}: Umsätze über „Bank verbinden“ abrufen → ${BANK_VERBINDEN}`);
    }
  }
  const alter = jetzt.getTime() - Date.parse(String(stand?.letzterCheck || ''));
  const n = Number(stand?.unklar);
  if (Number.isFinite(n) && n > 0 && alter >= 0 && alter < UNKLAR_ANZEIGE_STUNDEN * 3600_000) {
    zeilen.push(`🏦 ${n} unklare Buchung${n === 1 ? '' : 'en'} ab 25 € (Wochencheck) → Report Banking-Wochencheck`);
  }
  return zeilen;
}

export function leseReisen(): ReiseKurz[] {
  return listTrips().map(t => ({ name: t.name, start_date: t.start_date, end_date: t.end_date }));
}


/**
 * Stand der Anmeldung von Claude Code (02.11.2026). Liest NUR Existenz und
 * Rechte von ~/.claude-oauth-token und die Ablaufdatei daneben — nie den
 * Token-Inhalt.
 */
export function leseCcLoginStand(home = process.env.HOME || '/home/biko'): CcLoginStand {
  const tokenDatei = path.join(home, '.claude-oauth-token');
  let rechte: string | null = null;
  let tokenDa = false;
  try {
    rechte = (fs.statSync(tokenDatei).mode & 0o777).toString(8);
    tokenDa = true;
  } catch { /* fehlt */ }
  let ablauf: string | null = null;
  try {
    ablauf = fs.readFileSync(path.join(home, '.claude-oauth-token.expires'), 'utf-8').trim().split('\n')[0] || null;
  } catch { /* fehlt */ }
  return { tokenDa, rechte, ablauf };
}

/** Zustandsdatei der Vorlauf-Suche (Vorschlag 4a, 07.11.2026). */
export const VORBRIEFING_DATEI = path.join(HOME, '.openclaw/workspace/artifacts/personal/neuheiten/vorbriefing.json');

/** Stand der Vorlauf-Suche lesen; null, wenn es keinen gibt oder er unlesbar ist. */
export function leseVorbriefing(datei = VORBRIEFING_DATEI): VorbriefingStand | null {
  try {
    const d = JSON.parse(fs.readFileSync(datei, 'utf-8'));
    return d && typeof d.zeit === 'string' ? d as VorbriefingStand : null;
  } catch { return null; }
}
