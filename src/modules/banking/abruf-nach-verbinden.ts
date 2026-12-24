/**
 * banking/abruf-nach-verbinden — Salden und Umsätze im Verbindungsdialog
 * (20.10.2026, Owner-Freigabe „bauen" 17:23).
 *
 * ANLASS: Die Volksbank lehnt jeden NEUEN Abrufdialog ab (9050/9340), den
 * Verbindungsdialog nach der SecureGo-Freigabe nimmt sie an. Und die Sparkasse
 * gibt mehr als 90 Tage Historie nur nach einer Freigabe heraus. Deshalb hält
 * der Sidecar den Dialog nach erfolgreichem „Bank verbinden" kurz offen, und
 * diese Funktion ruft darin sofort ab:
 *
 *  - alle Konten des Instituts AUSSER den ausgeblendeten (archived — darunter
 *    „Dritte – nicht auswerten"), maximal verfügbarer Zeitraum;
 *  - Übernahme wie im Wochenabgleich (uebernimmUmsaetze: v2-Schlüssel,
 *    Umschlüsseln, PDF-Verknüpfung);
 *  - Abrufprobe je Konto: Anfangssaldo des ersten Auszugs plus die GELIEFERTEN
 *    Umsätze minus Schlusssaldo des letzten Auszugs — prüft, ob die Bank
 *    lückenlos geliefert hat;
 *  - Saldenprobe je Konto: Anfangssaldo des ersten Auszugs plus alle
 *    GESPEICHERTEN Umsätze nach dessen Buchungstag minus Banksaldo — prüft
 *    den Bestand in bikosoc (Dubletten, Lücken).
 *
 *  - Liefert die Bank keine Auszugssalden (Volksbank: CAMT ohne Salden),
 *    prüft die Bezugsprobe gegen den Kontostand vom letzten Abruf (23.10.2026).
 *
 * Läuft NACH der Antwort an das Formular (fire-and-forget), hält die
 * Abgleich-Sperre und meldet das Ergebnis per Telegram. Eine weitere Freigabe
 * fordert höchstens der Sidecar an, und nur einmal je Verbinden für die volle
 * Historie (Owner-Freigabe 23.10.2026 17:04); verlangt die Bank darüber hinaus
 * eine, wird das Konto übersprungen und gemeldet.
 */
import { query as dbQuery } from '../../shared/db/index.js';
import * as audit from '../../shared/audit/index.js';
import * as sidecar from './sidecar-client.js';
import { uebernimmUmsaetze, updateAccountBalance, updateSessionState, speichereAuszuege, insertSyncRun, updateSyncRun } from './store.js';
import { nimmAbgleichSperre, gibAbgleichSperreFrei } from './sync-engine.js';
import { ladeFamilie, kontoZuBankId, speichereFamilienAbruf } from '../familie/index.js';

export interface KontoErgebnis {
  konto: string;            // Schlüssel „…1234“ (Abgleich mit früheren Läufen im Audit), nicht die Anzeige
  /** Volle IBAN — angezeigt bei Konten ohne Namen (neu, unbekannt) und im Laufprotokoll. */
  iban?: string;
  // unbekannt: Bank liefert ein Konto, das bikosoc nicht (aktiv) führt
  // neu: von der Bank erstmals gemeldet, Zuordnung offen — nicht abgerufen (23.10.2026)
  // familie / familie_fehler: Konto der Familie (29.11.2026) — Umsätze NUR in die Familienablage,
  // nie in banking_transactions; zählt nicht als Erfolg oder Fehler des Owner-Abrufs
  status: 'ok' | 'tan_noetig' | 'fehler' | 'uebersprungen' | 'unbekannt' | 'neu' | 'familie' | 'familie_fehler';
  ab?: string | null;       // tatsächlicher Beginn des Abrufzeitraums
  umsaetze: number;
  neu: number;
  umgeschluesselt: number;
  pdfVerknuepft: number;
  abrufprobe?: number | null;
  saldenprobe: number | null;
  /** Tag des Kontostands, gegen den die Bezugsprobe lief — nur ohne Auszugssalden */
  saldenprobeBezug?: string | null;
}

type Saldo = { datum: string; betrag: number } | null;

const kurz = (iban: string) => '…' + String(iban).slice(-4);
const rund = (x: number) => Math.round(x * 100) / 100;

/**
 * Buchungstag einer Zeile. ACHTUNG Spaltennamen: Der Sidecar legt das
 * MT940-Buchungsdatum (entry_date) in `value_date` ab und die Valuta in
 * `booking_date` (Befund Runde 2, 20.10.2026). Fehlt das Buchungsdatum, gilt
 * die Valuta. Dieselbe Regel wie in der KSK-Saldenprobe vom 20.10. (0,00 €).
 */
const buchungstag = (tx: { value_date?: string | null; booking_date?: string | null }) => tx.value_date || tx.booking_date || '';

/** Abrufprobe: Anfangssaldo + gelieferte Umsätze bis zum Schlusssaldo − Schlusssaldo. */
export function abrufprobe(transaktionen: any[], anfang: Saldo, schluss: Saldo): number | null {
  if (!anfang || !schluss) return null;
  const summe = transaktionen
    .filter(tx => buchungstag(tx) > anfang.datum && buchungstag(tx) <= schluss.datum)
    .reduce((s, tx) => s + Number(tx.amount), 0);
  return rund(anfang.betrag + summe - schluss.betrag);
}

/** Saldenprobe: Anfangssaldo + gespeicherte Umsätze nach dessen Buchungstag − Banksaldo. */
export async function saldenprobe(accountId: number, anfang: Saldo, banksaldo: number | null): Promise<number | null> {
  if (!anfang || banksaldo == null) return null;
  const { rows } = await dbQuery<{ s: string | null }>(
    `SELECT sum(amount) AS s FROM banking_transactions
      WHERE account_id = $1 AND duplicate_of IS NULL AND coalesce(value_date, booking_date) > $2::date`,
    [accountId, anfang.datum],
  );
  return rund(anfang.betrag + Number(rows[0]?.s ?? 0) - banksaldo);
}

/**
 * Bezugsprobe für Banken ohne Auszugssalden (23.10.2026): Kontostand vom
 * letzten Abruf plus die seither übernommenen Umsätze minus neuer Banksaldo
 * (HKSAL). Gezählt werden nur Umsätze, die nach dem letzten Abruf übernommen
 * UND frühestens an dessen Tag gebucht wurden — eine nachgeholte Historie
 * steckt im alten Kontostand längst drin. Ohne alten Kontostand: keine Probe.
 */
export async function bezugsprobe(
  accountId: number,
  vorher: { saldo: number | null; zeit: string | null },
  banksaldo: number | null,
): Promise<number | null> {
  if (vorher.saldo == null || !vorher.zeit || banksaldo == null) return null;
  const { rows } = await dbQuery<{ s: string | null }>(
    `SELECT sum(amount) AS s FROM banking_transactions
      WHERE account_id = $1 AND duplicate_of IS NULL AND imported_at > $2::timestamptz
        AND coalesce(value_date, booking_date) >= ($2::timestamptz AT TIME ZONE 'Europe/Berlin')::date`,
    // value_date ist der Buchungstag — auch bei CAMT (entry_date = BookingDate), siehe buchungstag()
    [accountId, vorher.zeit],
  );
  return rund(Number(vorher.saldo) + Number(rows[0]?.s ?? 0) - banksaldo);
}

/**
 * Konten, für die beim Verbinden die volle Historie mit eigener Freigabe
 * angefragt wird, in dieser Reihenfolge (Owner-Freigabe 23.10.2026 „je
 * Konto“): Kartenkonten zuerst, dann das Giro, dann die übrigen, jeweils nach
 * Endziffern. Ausgelassen werden Konten, für die ein früherer Abruf nach dem
 * Verbinden die Historie ab 2015 schon geliefert hat — jede Anfrage kostet
 * eine Freigabe in der App.
 */
/** Volksbank-Kartenkonten (FinTS), Endziffern der Kontonummer. */
export const KARTENKONTEN_ENDZIFFERN = ['0125', '0133', '4112'];

export async function kontenFuerHistorie(institutionId: number): Promise<string[]> {
  const { rows } = await dbQuery<{ iban: string; display_name: string | null; account_type: string | null }>(
    `SELECT iban, display_name, account_type FROM banking_accounts WHERE institution_id = $1 AND status = 'active'`,
    [institutionId],
  );
  const erledigt = new Set((await dbQuery<{ konto: string }>(
    `SELECT DISTINCT k->>'konto' AS konto
       FROM audit_log, jsonb_array_elements(after_jsonb->'konten') AS k
      WHERE action = 'transactions.abruf_nach_verbinden'
        AND (after_jsonb->>'institution_id')::int = $1
        AND k->>'status' = 'ok' AND k->>'ab' <= '2015-01-01'`,
    [institutionId],
  )).rows.map(r => r.konto));
  /* Karten zuerst — erkannt am Kontotyp oder an den Endziffern der Volksbank-Kartenkonten (…0125 Visa …6047,
     …0133 Mastercard …7303, …4112 Visa …6411), nicht an der Bezeichnung (Owner 14.12.2026: Konten umbenannt). */
  const gruppe = (k: { iban: string; display_name: string | null; account_type: string | null }) =>
    KARTENKONTEN_ENDZIFFERN.includes(kurz(k.iban).slice(-4)) || /kredit|card/i.test(k.account_type ?? '') ? 0
      : /giro/i.test(k.account_type ?? '') ? 1 : 2;
  return rows
    .filter(k => !erledigt.has(kurz(k.iban)))
    .sort((a, b) => gruppe(a) - gruppe(b) || kurz(a.iban).localeCompare(kurz(b.iban)))
    .map(k => k.iban);
}

/**
 * Den Abruf nach dem Verbinden zusätzlich als Lauf in `banking_sync_runs`
 * führen (Vorschlag 4d, Owner-Freigabe 07.11.2026): Bis dahin stand er nur im
 * Audit, Dashboard-Status und Wochencheck sahen für die Volksbank nie einen
 * Erfolg. Auslöser `verbinden`; `sca_required` bleibt leer — die Freigabe hat
 * der Owner selbst gegeben, das ist keine TAN-Pause für den Circuit-Breaker.
 * Ein Fehler hier darf den Abruf nicht scheitern lassen (Umsätze sind schon
 * geschrieben).
 */
export async function protokolliereLauf(institutionId: number, sessionId: number, ergebnisse: KontoErgebnis[]): Promise<void> {
  try {
    const id = await insertSyncRun({ institutionId, runPhase: 'verbinden', triggerSource: 'verbinden', triggerId: `session-${sessionId}` });
    const ok = ergebnisse.filter(e => e.status === 'ok');
    // Familienkonten gehören nicht zum Abruf des Owners: ein Termingeld ohne Umsätze darf seinen Lauf nicht scheitern lassen
    const fehl = ergebnisse.filter(e => e.status !== 'ok' && e.status !== 'neu' && !e.status.startsWith('familie'));
    await updateSyncRun(id, {
      // Kein SUCCESS_PARTIAL (Spec §4, wie determineStatus): jeder Fehler → IMPORT_FAILED mit Grund
      status: fehl.length === 0 ? 'SUCCESS_FULL' : 'IMPORT_FAILED',
      accountsSynced: ok.length,
      transactionsNew: ok.reduce((n, e) => n + e.neu, 0),
      ...(fehl.length ? { errorMessage: `Abruf nach Verbinden: ${fehl.map(e => `${e.iban ? String(e.iban).replace(/\s/g, '') : e.konto} ${e.status}`).join(', ')}`.slice(0, 300) } : {}),
    });
  } catch (e: any) {
    console.warn('[banking] Lauf nach Verbinden nicht protokolliert:', String(e?.message || e).slice(0, 160));
  }
}

export async function rufeUmsaetzeNachVerbindenAb(sessionId: number, institutionId: number): Promise<KontoErgebnis[] | null> {
  const sperre = await nimmAbgleichSperre();
  if (!sperre) {
    // Ein Abgleich läuft gerade: den offenen Dialog sofort schliessen statt ihn
    // zwei Minuten bei der Bank stehen zu lassen.
    console.warn('[banking] Abruf nach Verbinden übersprungen — Abgleich läuft');
    await sidecar.cancelSession(sessionId);
    return null;
  }
  try {
    /* Familienkonten (account_type 'familie', Owner-Auftrag 29.11.2026) bleiben archiviert —
       also in jeder Auswertung des Owners ausgeschlossen —, werden aber mit abgerufen und
       landen ausschliesslich in der Familienablage (modules/familie). */
    const familienKonten = (await dbQuery<{ id: string; iban: string }>(
      `SELECT id, iban FROM banking_accounts WHERE institution_id = $1 AND account_type = 'familie'`, [institutionId],
    )).rows;
    const familienIban = new Map(familienKonten.map(r => [r.iban, Number(r.id)]));
    const ausgeblendet = (await dbQuery<{ iban: string }>(
      `SELECT iban FROM banking_accounts WHERE institution_id = $1 AND status IN ('archived', 'neu')
          AND coalesce(account_type, '') <> 'familie'`, [institutionId],
    )).rows.map(r => r.iban);
    const familie = familienKonten.length ? ladeFamilie() : null;
    // Neu gemeldete Konten: nicht abrufen, aber in der Meldung nennen (23.10.2026)
    const neuGemeldet = (await dbQuery<{ iban: string }>(
      `SELECT iban FROM banking_accounts WHERE institution_id = $1 AND status = 'neu' ORDER BY iban`, [institutionId],
    )).rows.map(r => r.iban);

    const antwort = await sidecar.abrufImDialog({
      session_id: sessionId,
      ausschliessen_ibans: ausgeblendet,
      // Familienkonten zuletzt (Review 29.11.2026): Verlangt die Bank bei einem davon eine
      // Freigabe, bricht der Sidecar die Reihe ab — dann sind die Konten des Owners schon fertig.
      zuletzt_ibans: [...familienIban.keys()],
      // Scheitert die Auswahl, ohne Historie weiter: der Abruf der 89 Tage
      // soll daran nicht hängen, und es geht keine Freigabe aufs Telefon.
      historie_ibans: await kontenFuerHistorie(institutionId).catch((e: any) => {
        console.warn('[banking] Kontenauswahl für die Historie fehlgeschlagen:', String(e?.message || e).slice(0, 160));
        return [];
      }),
    });
    if (antwort?.client_data) {
      await updateSessionState(sessionId, antwort.client_data, 'fints5', '5.0.0');
    }

    const ergebnisse: KontoErgebnis[] = [];
    for (const k of antwort?.konten ?? []) {
      // Ein von der Bank trotzdem geliefertes neues Konto bleibt unangetastet
      if (neuGemeldet.includes(k.iban)) continue;
      if (familienIban.has(k.iban)) {
        const fk = kontoZuBankId(familie, familienIban.get(k.iban)!);
        if (!fk) { ergebnisse.push({ konto: `${kurz(k.iban)} (Familie)`, iban: k.iban, status: 'familie_fehler', umsaetze: 0, neu: 0, umgeschluesselt: 0, pdfVerknuepft: 0, saldenprobe: null }); continue; }
        /* Ein Fehler der Familienablage (Platte, Rechte) darf den Abruf des Owners nicht abbrechen. */
        let neu = 0;
        let gespeichert = true;
        try {
          if (k.status === 'ok' || k.balance != null) {
            neu = speichereFamilienAbruf(fk.kennung, { balance: k.balance ?? null, transactions: k.status === 'ok' ? (k.transactions ?? []) : [] }, new Date().toISOString());
          }
        } catch (e: any) {
          gespeichert = false;
          console.warn('[banking] Familienablage nicht geschrieben:', String(e?.message || e).slice(0, 160));
        }
        ergebnisse.push({ konto: `${kurz(k.iban)} (Familie)`, iban: k.iban, status: k.status === 'ok' && gespeichert ? 'familie' : 'familie_fehler', umsaetze: k.status === 'ok' ? (k.transactions?.length ?? 0) : 0, neu, umgeschluesselt: 0, pdfVerknuepft: 0, saldenprobe: null });
        continue;
      }
      // Kontostand und Zeitpunkt VOR dem Abruf — Bezug für die Bezugsprobe
      const konto = (await dbQuery<{ id: string; currency: string; current_balance: string | null; last_sync_at: Date | string | null }>(
        `SELECT id, currency, current_balance, last_sync_at FROM banking_accounts WHERE iban = $1 AND institution_id = $2 AND status = 'active'`,
        [k.iban, institutionId],
      )).rows[0];
      if (!konto) {
        ergebnisse.push({ konto: kurz(k.iban), iban: k.iban, status: 'unbekannt', umsaetze: 0, neu: 0, umgeschluesselt: 0, pdfVerknuepft: 0, saldenprobe: null });
        continue;
      }
      if (k.status !== 'ok') {
        // Saldo kommt aus einem eigenen Auftrag und kann trotz Umsatzfehler da sein
        if (k.balance != null) await updateAccountBalance(Number(konto.id), k.balance, new Date().toISOString());
        ergebnisse.push({ konto: kurz(k.iban), iban: k.iban, status: k.status, umsaetze: 0, neu: 0, umgeschluesselt: 0, pdfVerknuepft: 0, saldenprobe: null });
        continue;
      }
      const vorherSaldo = konto.current_balance == null ? null : Number(konto.current_balance);
      const vorherZeit = konto.last_sync_at == null ? null : new Date(konto.last_sync_at).toISOString();
      const befunde = await uebernimmUmsaetze(Number(konto.id), k.transactions.map((tx: any) => ({
        bank_transaction_id: tx.bank_transaction_id,
        legacy_transaction_id: tx.legacy_transaction_id,
        booking_date: tx.booking_date,
        value_date: tx.value_date,
        amount: tx.amount,
        currency: tx.currency || konto.currency,
        counterparty_name: tx.counterparty_name,
        counterparty_iban: tx.counterparty_iban,
        reference: tx.reference,
        transaction_code: tx.transaction_code,
        raw_payload: tx,
      })));
      if (k.balance != null) await updateAccountBalance(Number(konto.id), k.balance, new Date().toISOString());
      await speichereAuszuege(Number(konto.id), k.auszuege, 'verbinden');
      ergebnisse.push({
        konto: kurz(k.iban), iban: k.iban,
        status: 'ok',
        ab: k.ab ?? null,
        umsaetze: k.transactions.length,
        neu: befunde.filter(b => b.ergebnis === 'neu').length,
        umgeschluesselt: befunde.filter(b => b.ergebnis === 'umgeschluesselt').length,
        pdfVerknuepft: befunde.filter(b => b.pdfVerknuepft).length,
        abrufprobe: abrufprobe(k.transactions, k.statement_opening, k.statement_closing),
        ...(k.statement_opening
          ? { saldenprobe: await saldenprobe(Number(konto.id), k.statement_opening, k.balance) }
          : {
            saldenprobe: await bezugsprobe(Number(konto.id), { saldo: vorherSaldo, zeit: vorherZeit }, k.balance),
            saldenprobeBezug: vorherSaldo != null && vorherZeit && k.balance != null ? vorherZeit.slice(0, 10) : null,
          }),
      });
    }

    for (const iban of neuGemeldet) {
      ergebnisse.push({ konto: kurz(iban), iban, status: 'neu', umsaetze: 0, neu: 0, umgeschluesselt: 0, pdfVerknuepft: 0, saldenprobe: null });
    }

    await protokolliereLauf(institutionId, sessionId, ergebnisse);

    await audit.log({
      module: 'banking', action: 'transactions.abruf_nach_verbinden',
      entityType: 'banking_session', entityId: String(sessionId),
      after: { institution_id: institutionId, ausgeschlossen: ausgeblendet.length, konten: ergebnisse as unknown as Record<string, unknown>[] } as any,
    });
    return ergebnisse;
  } finally {
    await gibAbgleichSperreFrei(sperre);
  }
}

const euro = (x: number) => `${x.toLocaleString('de-DE', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} €`;

/** Fehlertext für Telegram: im Klartext, nur gekürzt (Owner 24.12.2026: Konto- und Kundennummern nicht mehr maskiert). */
export function maskiereFehlertext(t: string): string {
  return String(t).slice(0, 160);
}

/** Anzeige eines Kontos (Owner 24.12.2026, Klarstellung Lesbarkeit): bekannte Konten mit der Kurzbezeichnung „…1234“,
    ein Konto ohne Namen (neu, unbekannt — Zuordnung offen) mit voller IBAN, damit man es zuordnen kann. */
function kontoAnzeige(x: KontoErgebnis): string {
  return x.iban && (x.status === 'neu' || x.status === 'unbekannt') ? String(x.iban).replace(/\s/g, '') : x.konto;
}

/** Eine Detailzeile je Konto (nur bei Abweichung gebraucht). */
function kontoZeile(x: KontoErgebnis, inhaberAbweichung: boolean): string | null {
  const konto = kontoAnzeige(x);
  const inhaber = inhaberAbweichung ? ', Inhaber laut Bank weicht ab (Wochencheck)' : '';
  if (x.status === 'ok') {
    const bezug = x.saldenprobeBezug ? ` (gegen Stand ${x.saldenprobeBezug.split('-').reverse().join('.')})` : '';
    const probe = x.saldenprobe === null ? 'Saldenprobe –' : x.saldenprobe === 0 ? `Saldenprobe ✓${bezug}` : `Saldenprobe ${euro(x.saldenprobe)}${bezug}`;
    const zeitraum = x.ab ? ` ab ${x.ab.split('-').reverse().join('.')}` : '';
    const luecke = x.abrufprobe ? `, Lieferung lückenhaft (${euro(x.abrufprobe)})` : '';
    return `${konto}: ${x.umsaetze} Umsätze${zeitraum}, ${x.neu} neu, ${probe}${luecke}${inhaber}`;
  }
  if (x.status === 'tan_noetig') return `${konto}: Bank verlangt weitere Freigabe — übersprungen`;
  if (x.status === 'uebersprungen') return `${konto}: nicht angefragt (Bank verlangt Freigaben)`;
  if (x.status === 'fehler') return `${konto}: Abruf fehlgeschlagen`;
  if (x.status === 'unbekannt') return `${konto}: neu gemeldetes Konto — nicht übernommen, bitte zuordnen`;
  if (x.status === 'neu') return `${konto}: neu – Zuordnung offen (ausgeblendet, nicht abgerufen, nicht in Summen)`;
  if (x.status === 'familie_fehler') return `${konto}: kein Umsatzabruf (Bereich Familie)`;
  if (x.status === 'familie' && inhaberAbweichung) return `${konto}: Bereich Familie${inhaber}`;
  return null;
}

/** Weicht das Konto so ab, dass der Owner die Kontozeile sehen muss? */
/** „…1234 (Familie)" → „…1234": Inhaberabweichungen kommen als reine Endziffern (Review 29.11.2026). */
const endziffern = (konto: string) => konto.slice(0, 5);

function istAbweichung(x: KontoErgebnis, inhaber: Set<string>): boolean {
  if (inhaber.has(endziffern(x.konto))) return true;
  if (x.status === 'ok') return (x.saldenprobe !== null && x.saldenprobe !== 0) || !!x.abrufprobe;
  return x.status !== 'familie';
}

/**
 * Telegram-Text — Kurzbezeichnung je Konto, volle IBAN nur bei Konten ohne Namen (Owner 24.12.2026).
 *
 * TELEGRAM-DIÄT (Owner-Freigabe 29.11.2026 22:05): Am 29.11. kamen je „Bank
 * verbinden" rund 20 Kontozeilen, davon 12 der Familie. Jetzt eine Zeile je
 * Bank, die Familie als eine Zeile; Kontozeilen nur für Konten mit Abweichung
 * (Saldenprobe/Lieferung nicht stimmig, neues Konto, Inhaberabweichung,
 * Fehler, weitere Freigabe nötig). Die Details stehen im Banking-Reiter und
 * im Audit `transactions.abruf_nach_verbinden`.
 *
 * `inhaberAbweichung`: Endziffern („…1234") mit neu festgestellter
 * Inhaberabweichung aus diesem Dialog (banking/inhaber.ts).
 */
export function abrufMeldung(institut: string, e: KontoErgebnis[] | null, inhaberAbweichung: string[] = []): string {
  if (e === null) return `ℹ️ ${institut}: Umsatzabruf nach dem Verbinden übersprungen — es lief gerade ein Abgleich.`;
  const inhaber = new Set(inhaberAbweichung);
  const ok = e.filter(x => x.status === 'ok');
  const familie = e.filter(x => x.status === 'familie' || x.status === 'familie_fehler');
  const abweichend = e.filter(x => istAbweichung(x, inhaber));
  const neu = ok.reduce((s, x) => s + x.neu, 0);
  const geprueft = ok.filter(x => x.saldenprobe !== null);
  const probeFalsch = ok.some(x => (x.saldenprobe !== null && x.saldenprobe !== 0) || !!x.abrufprobe);
  const probe = probeFalsch ? 'Saldenprobe abweichend ⚠️' : geprueft.length ? 'Saldenprobe ok' : 'Saldenprobe –';
  const kopf = ok.length
    ? `🏦 ${institut} verbunden ✓ · ${ok.length === 1 ? '1 Konto' : `${ok.length} Konten`} · ${neu === 1 ? '1 neuer Umsatz' : `${neu} neue Umsätze`} · ${probe}`
    : `🏦 ${institut} verbunden${familie.some(x => x.status === 'familie') ? ' ✓' : ' — kein Konto abgerufen ⚠️'}`;
  const zeilen = [kopf];
  const famOk = familie.filter(x => x.status === 'familie');
  if (famOk.length) {
    zeilen.push(`Familie: ${famOk.length === 1 ? '1 Konto' : `${famOk.length} Konten`}, ${famOk.reduce((s, x) => s + x.umsaetze, 0)} Umsätze, nur Bereich Familie`);
  }
  for (const x of abweichend) {
    const z = kontoZeile(x, inhaber.has(endziffern(x.konto)));
    if (z) zeilen.push(z);
  }
  return zeilen.join('\n');
}
