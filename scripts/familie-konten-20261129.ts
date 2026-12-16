/**
 * Datenskript 29.11.2026: Bereich Familie anlegen (Owner-Auftrag 18:13 „ja, außerdem go bikosoc“).
 *
 *   bun run scripts/familie-konten-20261129.ts --probe | --ausfuehren | --rueckweg
 *
 * 1. banking_accounts: die zehn Volksbank-Fremdkonten (bisher „Dritte – nicht auswerten“,
 *    archiviert, ohne Umsätze) bekommen account_type 'familie', owner_name „Familie: <Person>“
 *    und einen lesbaren Namen. status bleibt 'archived' — damit bleiben sie in JEDER
 *    Auswertung des Owners ausgeschlossen (Regel 28.10.2026); der Abruf nach „Bank verbinden“
 *    holt sie anhand von account_type mit und schreibt nur in die Familienablage.
 *    Claudias Kreditkarte (Konto 137) bleibt unverändert beim Owner.
 * 2. artifacts/personal/familie/familie.json mit Personen, Konten, Salden (Online-Banking
 *    29.11.2026 17:50) und Dauerposten aus /Austausch/privat/Bank/2026-11-29_Bankverbindungen-Familie-Volksbank.md.
 *
 * Sicherung: ~/backups/familie-konten-20261129/ (Zeilen vorher, alte familie.json falls vorhanden).
 * Audit „banking_account.familie“ je Konto. Vorher `bash scripts/cc-pre-backup.sh`.
 * Rückweg: Zeilen aus der Sicherung zurück (nur wenn seither unverändert), familie.json entfernen
 * bzw. die alte Fassung zurück.
 */
import { sicherungFuerSchalter } from '../src/shared/sicherung.js';
sicherungFuerSchalter(); // C2: Schreiben nur mit geprüfter Sicherung (cc-pre-backup.sh), Owner 16.12.2026
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { closePool, getClient } from '../src/shared/db/index.js';
import * as audit from '../src/shared/audit/index.js';
import { FAMILIE_DATEI, ladeFamilie, type FamilieDaten } from '../src/modules/familie/index.js';

const QUELLE = 'Owner-Auftrag 29.11.2026 18:13 („ja, außerdem go bikosoc“), Bereich Familie';
const ORDNER = path.join(os.homedir(), 'backups/familie-konten-20261129');
const STAND = '2026-11-29';
const OB = 'Online-Banking 29.11.2026 17:50 (Übersicht Chat, /Austausch/privat/Bank/2026-11-29_Bankverbindungen-Familie-Volksbank.md)';

/** DB-Zeile → Person, Art, Name; Endziffern werden gegen die IBAN geprüft. */
const ZUORDNUNG: Array<{ id: number; end: string; person: string; name: string; art: string; bezeichnung: string }> = [
  { id: 126, end: '6009', person: 'klaus', name: 'Klaus Bickel', art: 'giro', bezeichnung: 'VR-Giro M' },
  { id: 128, end: '6807', person: 'klaus', name: 'Klaus Bickel', art: 'termingeld', bezeichnung: 'VR-Termingeld' },
  { id: 127, end: '6700', person: 'klaus', name: 'Klaus Bickel', art: 'geschaeftsanteile', bezeichnung: 'Geschäftsanteile' },
  { id: 122, end: '2001', person: 'weinhold', name: 'Hans-Jürgen Weinhold', art: 'giro', bezeichnung: 'VR-Giro M (Hauptkonto)' },
  { id: 123, end: '2010', person: 'weinhold', name: 'Hans-Jürgen Weinhold', art: 'giro', bezeichnung: 'VR-Business-Smart (Haushaltskonto Maria Weinhold)' },
  { id: 125, end: '2800', person: 'weinhold', name: 'Hans-Jürgen Weinhold', art: 'termingeld', bezeichnung: 'VR-Termingeld' },
  { id: 124, end: '2702', person: 'weinhold', name: 'Hans-Jürgen Weinhold', art: 'geschaeftsanteile', bezeichnung: 'Geschäftsanteile' },
  { id: 138, end: '4228', person: 'claudia', name: 'Claudia Link', art: 'darlehen', bezeichnung: 'BFL IVD refinanziertes Darlehen' },
  { id: 139, end: '7006', person: 'otto', name: 'Otto Lukas Bickel', art: 'sparkonto', bezeichnung: 'VR MeinKonto Spar' },
  { id: 140, end: '7804', person: 'otto', name: 'Otto Lukas Bickel', art: 'termingeld', bezeichnung: 'VR-Termingeld' },
];

function familieDaten(): FamilieDaten {
  const fk = (id: number, saldo: number, extra: Record<string, unknown> = {}) => {
    const z = ZUORDNUNG.find((x) => x.id === id)!;
    return { kennung: `vb-${z.end}`, person: z.person, art: z.art as any, bezeichnung: z.bezeichnung, endziffern: z.end,
      quelle: 'fints' as const, bankAccountId: id, saldo, saldoDatum: STAND, saldoQuelle: OB, ...extra };
  };
  return {
    schema: 'familie-v1',
    stand: STAND,
    regel: 'Familienkonten zählen nicht in Burn, Liquidität, Privatausgaben oder Monatsabschluss des Owners (Owner 28.10. und 29.11.2026). Claudias Kreditkarte zahlt der Owner – sie bleibt in seinen Auswertungen und erscheint hier nur zur Ansicht.',
    personen: [
      { id: 'klaus', name: 'Klaus Bickel', rolle: 'Vater', kundennummer: '32766', status: 'verstorben Okt. 2026 – Umschreibung auf Waltraud Bickel läuft' },
      { id: 'weinhold', name: 'Hans-Jürgen Weinhold', rolle: 'Schwiegervater (inkl. Haushaltskonto Maria Weinhold)', kundennummer: '10012', status: 'aktiv' },
      { id: 'claudia', name: 'Claudia Link', rolle: 'Familie', kundennummer: '238664', status: 'aktiv' },
      { id: 'otto', name: 'Otto Lukas Bickel', rolle: 'Patenkind (nur Stammdaten)', kundennummer: '295877', status: 'aktiv' },
    ],
    konten: [
      fk(126, 4418.07, { dauerposten: [
        { text: 'DRV Rente Klaus Bickel (Rückforderung 15.10.2026, endet)', betrag: 2318.70, rhythmus: 'monatlich' },
        { text: 'RV-Rente Waltraud Bickel (Deutsche Post Renten Service)', betrag: 727.17, rhythmus: 'monatlich' },
        { text: 'Miete N24 an La Perla GmbH (DA-5)', betrag: -1360.00, rhythmus: 'monatlich' },
        { text: '„KABEL BW“ an Jürgen Bickel (DA-3)', betrag: -50.00, rhythmus: 'monatlich' },
        { text: 'Stadtwerke Tuttlingen', betrag: -341.00, rhythmus: 'monatlich' },
        { text: 'SVLFG', betrag: -159.25, rhythmus: 'regelmäßig' },
        { text: 'Schwäbischer Verlag Abo', betrag: -72.90, rhythmus: 'regelmäßig' },
      ], hinweis: 'Beerdigungskosten Okt. 2026 einmalig; DRV-Rückforderung 15.10., Vorschüsse 16./20.10.' }),
      fk(128, 10196.47),
      { kennung: 'vb-depot-6742', person: 'klaus', art: 'depot', bezeichnung: 'Depot (ETF)', endziffern: '6742', quelle: 'manuell', bankAccountId: null,
        saldo: 42474.61, saldoDatum: STAND, saldoQuelle: `manuell/${OB}`, hinweis: 'Von FinTS nicht geliefert; Übertrag/Erbauseinandersetzung offen' },
      fk(127, 1500.00),
      fk(122, 13692.93, { dauerposten: [
        { text: 'RV-Rente HJW (Deutsche Post, jeweils 30.)', betrag: 1501.54, rhythmus: 'monatlich' },
        { text: 'Übertrag auf Haushaltskonto …2010 (DA-2)', betrag: -750.00, rhythmus: 'monatlich' },
        { text: 'VW-Bank TUT-H 704 (Rate 34–36 von ?)', betrag: -300.00, rhythmus: 'monatlich' },
        { text: 'Stadtwerke Tuttlingen (4 Abschläge)', betrag: -278.00, rhythmus: 'monatlich' },
        { text: 'Grundsteuer B 2026', betrag: -581.79, rhythmus: 'jährlich' },
      ], hinweis: 'Finanzamt-Erstattungen 13.10. (4.144 + 2.912 €); Heizöl 23.11. 5.386,42 €' }),
      fk(123, 3211.30, { dauerposten: [
        { text: 'Übertrag von Hauptkonto …2001', betrag: 750.00, rhythmus: 'monatlich' },
        { text: 'RV-Rente Maria Weinhold', betrag: 485.74, rhythmus: 'monatlich' },
        { text: 'DAK Pflegegeld Maria Weinhold', betrag: 347.00, rhythmus: 'monatlich' },
      ], hinweis: 'Geschäftskontomodell (Business-Smart), Kontoführung 24–28 €/Monat' }),
      fk(125, 40000.00),
      fk(124, 350.00),
      fk(138, -24322.37, { dauerposten: [{ text: 'Rate (Zins + Tilgung) von KSK-Konto …1147', betrag: -1149.38, rhythmus: 'monatlich' }],
        hinweis: 'Ursprung 120.000 €, Sollzins 0,75 % fest bis 30.11.2030; Tilgung voraussichtlich ca. 08–09/2028' }),
      { kennung: 'jb-karte-2557', person: 'claudia', art: 'kreditkarte', bezeichnung: 'Kreditkarte …2557 (zahlt der Owner)', endziffern: '2557',
        quelle: 'jb-konto', bankAccountId: 137, saldo: -705.74, saldoDatum: STAND, saldoQuelle: OB,
        hinweis: 'Konto des Owners (zählt in seinen Auswertungen); hier nur Ansicht. Auffällig ab 2.000 € Belastung im Monat' },
      fk(139, 1423.75),
      fk(140, 16000.00),
    ],
  };
}

async function main(): Promise<void> {
  const probe = process.argv.includes('--probe');
  const ausfuehren = process.argv.includes('--ausfuehren');
  const rueckweg = process.argv.includes('--rueckweg');
  if (!probe && !ausfuehren && !rueckweg) throw new Error('--probe | --ausfuehren | --rueckweg');
  const c = await getClient();
  try {
    if (rueckweg) {
      const alt = JSON.parse(fs.readFileSync(path.join(ORDNER, 'banking_accounts-vorher.json'), 'utf-8')) as any[];
      await c.query('BEGIN');
      for (const a of alt) {
        const { rows: [jetzt] } = await c.query(`SELECT account_type, owner_name, display_name, status FROM banking_accounts WHERE id = $1 FOR UPDATE`, [a.id]);
        if (jetzt?.account_type !== 'familie') throw new Error(`Konto ${a.id} seither verändert — Rückweg abgebrochen`);
        await c.query(`UPDATE banking_accounts SET account_type = $2, owner_name = $3, display_name = $4, updated_at = now() WHERE id = $1`,
          [a.id, a.account_type, a.owner_name, a.display_name]);
      }
      await c.query('COMMIT');
      for (const a of alt) await audit.log({ actor: 'cc', module: 'banking', action: 'banking_account.familie.rueckweg', entityType: 'banking_account', entityId: String(a.id), before: { account_type: 'familie' }, after: { account_type: a.account_type, owner_name: a.owner_name }, source: QUELLE });
      const altDatei = path.join(ORDNER, 'familie.json.vorher');
      if (fs.existsSync(altDatei)) fs.copyFileSync(altDatei, FAMILIE_DATEI); else fs.rmSync(FAMILIE_DATEI, { force: true });
      console.log(JSON.stringify({ rueckweg: alt.map((a) => a.id) }));
      return;
    }

    await c.query('BEGIN');
    const { rows } = await c.query(`SELECT id, iban, account_type, owner_name, display_name, status, institution_id,
        (SELECT count(*)::int FROM banking_transactions t WHERE t.account_id = a.id) AS umsaetze
      FROM banking_accounts a WHERE id = ANY($1) ORDER BY id FOR UPDATE`, [ZUORDNUNG.map((z) => z.id)]);
    const fehler: string[] = [];
    for (const z of ZUORDNUNG) {
      const r = rows.find((x: any) => Number(x.id) === z.id);
      if (!r) { fehler.push(`${z.id} fehlt`); continue; }
      if (!String(r.iban ?? '').endsWith(z.end) && !String(r.iban ?? '').replace(/\s/g, '').endsWith(z.end)) fehler.push(`${z.id}: Endziffern passen nicht`);
      if (r.status !== 'archived') fehler.push(`${z.id}: Status ${r.status} statt archived`);
      if (Number(r.institution_id) !== 29) fehler.push(`${z.id}: nicht Volksbank`);
      if (r.umsaetze !== 0) fehler.push(`${z.id}: hat ${r.umsaetze} Umsätze in banking_transactions`);
    }
    console.log(JSON.stringify({ konten: rows.length, fehler, familieJson: fs.existsSync(FAMILIE_DATEI) ? 'vorhanden' : 'neu' }));
    if (fehler.length) throw new Error('Vorprüfung fehlgeschlagen — nichts geändert');
    for (const z of ZUORDNUNG) {
      await c.query(`UPDATE banking_accounts SET account_type = 'familie', owner_name = $2, display_name = $3, updated_at = now() WHERE id = $1`,
        [z.id, `Familie: ${z.name}`, `Familie ${z.name} – ${z.bezeichnung} (…${z.end})`]);
    }
    if (probe) { await c.query('ROLLBACK'); console.log('Probe: zurückgerollt, keine Datei geschrieben'); return; }
    fs.mkdirSync(ORDNER, { recursive: true });
    fs.writeFileSync(path.join(ORDNER, 'banking_accounts-vorher.json'), JSON.stringify(rows.map((r: any) => ({ id: Number(r.id), account_type: r.account_type, owner_name: r.owner_name, display_name: r.display_name, status: r.status })), null, 2));
    await c.query('COMMIT');
    for (const z of ZUORDNUNG) {
      const r = rows.find((x: any) => Number(x.id) === z.id);
      await audit.log({ actor: 'cc', module: 'banking', action: 'banking_account.familie', entityType: 'banking_account', entityId: String(z.id),
        before: { account_type: r.account_type, owner_name: r.owner_name, status: r.status }, after: { account_type: 'familie', owner_name: `Familie: ${z.name}`, status: 'archived' }, source: QUELLE });
    }
    if (fs.existsSync(FAMILIE_DATEI)) fs.copyFileSync(FAMILIE_DATEI, path.join(ORDNER, 'familie.json.vorher'));
    fs.mkdirSync(path.dirname(FAMILIE_DATEI), { recursive: true });
    fs.writeFileSync(FAMILIE_DATEI, JSON.stringify(familieDaten(), null, 2));
    const d = ladeFamilie();
    console.log(JSON.stringify({ geschrieben: FAMILIE_DATEI, personen: d?.personen.length, konten: d?.konten.length }));
  } catch (e) {
    await c.query('ROLLBACK').catch(() => {});
    throw e;
  } finally {
    c.release();
    await closePool();
  }
}

main().catch((e) => { console.error(e.message); process.exitCode = 1; });
