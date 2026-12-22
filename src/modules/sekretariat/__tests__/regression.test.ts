/** Punkt 7 (Owner 10.12.2026): Owner-Korrekturen werden Regressionsfälle; Gate je KI-Stand. Reine Regeln. */
import { describe, expect, test } from 'bun:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ausModelltest, faelleAusKorrekturen, faelleAusOwnerEntscheidungen, nurOwnerFaelle, ORIGINAL_WEG, pruefeAntwort, gate, kiStand, type Fall, type Lauf } from '../regression.js';

const s = {
  vorgaenge: [{ kennung: 'v-1', objekt: 'MG24', elemente: ['m-1', 'm-2', 'm-3'] }, { kennung: 'v-2', objekt: null, elemente: ['m-9'] }],
  elemente: {
    'm-1': { kennung: 'm-1', typ: 'mail', titel: 'Maurer Rechnung 26115621', bewertung: {}, datum: '2026-12-01' },
    'm-2': { kennung: 'm-2', typ: 'dokument', titel: 'x.pdf', bewertung: {}, datum: '2026-12-02' },
    'm-3': { kennung: 'm-3', typ: 'mail', titel: 'AW: Maurer', bewertung: {}, datum: '2026-12-03' },
    'm-9': { kennung: 'm-9', typ: 'mail', titel: 'Privat', bewertung: {}, datum: '2026-12-03' },
  },
};

test('61-Satz: Soll aus der heutigen Akte, erste Mail erkannt', () => {
  const f = ausModelltest([{ kennung: 'm-1', titel: 'T', soll: { vorgang: 'v-1', objekt: 'N24' } }], s, 'z');
  expect(f[0]).toMatchObject({ herkunft: '61-satz', soll: { vorgang: 'v-1', objekt: 'MG24', ersteMail: true } });
});

test('Korrektur am Vorgang → erste und letzte Mail als Fall, Dokumente nicht, keine Doppel', () => {
  const korr = [{ vorgang: 'v-1', herkunft: 'dashboard' as const, zeit: 'z', text: 'Objekt MG24 statt N24' }, { vorgang: 'v-1', herkunft: 'chat' as const, zeit: 'z', text: 'x' }];
  const f = faelleAusKorrekturen(korr, s, new Set());
  expect(f.map((x) => x.kennung)).toEqual(['m-1', 'm-3']);
  expect(f[1]).toMatchObject({ herkunft: 'dashboard', soll: { objekt: 'MG24', ersteMail: false }, korrektur: 'Objekt MG24 statt N24' });
  expect(faelleAusKorrekturen(korr, s, new Set(['m-1', 'm-3']))).toHaveLength(0);
});

describe('pruefeAntwort', () => {
  const f: Fall = { kennung: 'm-3', titel: '', herkunft: 'dashboard', zeit: '', soll: { vorgang: 'v-1', objekt: 'MG24', ersteMail: false } };
  test('Maurer-Fall: N24 statt MG24 ist falsch', () => {
    expect(pruefeAntwort(f, { objekt: 'N24', bestehend: 'v-1' })).toEqual({ objektOk: false, vorgangOk: true, relevanzOk: null });
  });
  test('neuer Vorgang nur richtig, wenn die Mail die erste ihres Vorgangs ist; privat = kein Objekt', () => {
    expect(pruefeAntwort(f, { objekt: 'MG24', bestehend: null }).vorgangOk).toBe(false);
    expect(pruefeAntwort({ ...f, soll: { ...f.soll, ersteMail: true, objekt: null } }, { objekt: 'privat', bestehend: null })).toEqual({ objektOk: true, vorgangOk: true, relevanzOk: null });
  });
});

describe('gate', () => {
  const l = (x: Partial<Lauf>): Lauf => ({ zeit: '2026-12-10T22:00:00Z', stand: 'S1', modell: 'm', faelle: 61, bewertet: 60, objektOk: 57, vorgangOk: 46, kostenUsd: 4, fehler: 1, ...x });
  test('ohne Lauf zum aktuellen Stand: rot mit Anleitung', () => {
    expect(gate([l({ stand: 'ALT' })], 'S1')).toMatchObject({ ok: false });
    expect(gate([], 'S1').grund).toContain('sekretariat-regression.ts');
  });
  test('Lauf über Schwelle: grün; darunter: rot; maßgeblich ist der letzte Lauf zum Stand', () => {
    expect(gate([l({})], 'S1').ok).toBe(true);
    expect(gate([l({}), l({ vorgangOk: 30 })], 'S1').ok).toBe(false);
    expect(gate([l({ objektOk: 40 })], 'S1').ok).toBe(false);
  });
});

test('kiStand ändert sich mit dem Prompt, sonst nicht', () => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'ki-'));
  fs.writeFileSync(path.join(d, 'ki.ts'), 'prompt A');
  const a = kiStand(d);
  expect(kiStand(d)).toBe(a);
  fs.writeFileSync(path.join(d, 'ki.ts'), 'prompt B');
  expect(kiStand(d)).not.toBe(a);
  fs.rmSync(d, { recursive: true, force: true });
});

/* Pflichtfälle (KI-first, Owner-Freigabe 17.12.2026 15:43, Punkt 9): Relevanz muss stimmen; das Gate fällt sonst. */
import { gate as gatePflicht, pruefeAntwort as pruefePflicht, PFLICHT } from '../regression.js';
describe('Pflichtfälle K12', () => {
  test('Soll-Relevanz wird geprüft', () => {
    const f: any = { kennung: 'm-1', titel: 't', herkunft: 'pflicht', zeit: 'x', soll: { vorgang: 'v-1', objekt: null, ersteMail: false, relevant: true } };
    expect(pruefePflicht(f, { objekt: null, bestehend: 'v-1', relevant: false }).relevanzOk).toBe(false);
    expect(pruefePflicht(f, { objekt: null, bestehend: 'v-1', relevant: true }).relevanzOk).toBe(true);
  });
  test('Gate fällt bei einer verfehlten Pflicht-Relevanz, auch wenn die Quoten stimmen', () => {
    const l: any = { zeit: '2026-12-17T16:00:00Z', stand: 's', modell: 'claude-sonnet-5-5', faelle: 100, bewertet: 100, objektOk: 100, vorgangOk: 100, kostenUsd: 1, fehler: 0, relevanzFaelle: 48, relevanzOk: 47 };
    expect(gatePflicht([l], 's', 'claude-sonnet-5-5').ok).toBe(false);
    expect(gatePflicht([{ ...l, relevanzOk: 48 }], 's', 'claude-sonnet-5-5').ok).toBe(true);
  });
  test('Gate fällt, wenn ein Pflichtfall nicht geprüft werden konnte (Befund 17.12.2026: 29 von 48)', () => {
    const l: any = { zeit: '2026-12-17T16:00:00Z', stand: 's', modell: 'claude-sonnet-5-5', faelle: 100, bewertet: 100, objektOk: 100, vorgangOk: 100, kostenUsd: 1, fehler: 19,
      relevanzFaelle: 29, relevanzOk: 29, pflichtSoll: 48 };
    expect(gatePflicht([l], 's', 'claude-sonnet-5-5')).toMatchObject({ ok: false, grund: expect.stringMatching(/29\/48 geprüft/) });
    expect(gatePflicht([{ ...l, relevanzFaelle: 48, relevanzOk: 48 }], 's', 'claude-sonnet-5-5').ok).toBe(true);
  });
  test('Gate zählt nur Läufe mit dem Produktionsmodell', () => {
    const l: any = { zeit: 'x', stand: 's', modell: 'claude-opus-5-5', faelle: 1, bewertet: 1, objektOk: 1, vorgangOk: 1, kostenUsd: 1, fehler: 0 };
    expect(gatePflicht([l], 's', 'claude-sonnet-5-5').ok).toBe(false);
  });
  test('Prüfsatz enthält 40 Rechnungen, 2 Newsletter, Krusche, Fehlweckung MG24, Q05', () => {
    expect(PFLICHT.filter((p) => p.was.startsWith('Rechnung'))).toHaveLength(40);
    expect(PFLICHT.filter((p) => !p.relevant)).toHaveLength(2);
    expect(PFLICHT.some((p) => p.was === 'Krusche')).toBe(true);
    expect(PFLICHT.some((p) => p.kennung === 'm-ac668ce7' && p.vorgang === 'v-cc9be6d1')).toBe(true);
    expect(PFLICHT.some((p) => p.was.startsWith('Q05'))).toBe(true);
  });
});

describe('Owner-Knöpfe „Nicht zugeordnet“ (17.12.2026): Fehlerbilder werden Prüffälle', () => {
  const korr = [
    { art: 'fehler', zeit: 'z1', befund: 'gehört zu v-1', element: 'm-1', entscheidung: 'vorgang', sollVorgang: 'v-1', sollObjekt: 'MG24' },
    { art: 'bestaetigt', zeit: 'z2', befund: 'unwichtig, KI hatte unwichtig', element: 'm-3', entscheidung: 'unwichtig' },
    { art: 'fehler', zeit: 'z3', befund: 'Datei', element: 'm-2', entscheidung: 'neu', sollVorgang: 'v-2', sollObjekt: null },
    { art: 'fehler', zeit: 'z4', befund: 'unwichtig, KI hatte relevant', element: 'm-9', entscheidung: 'unwichtig' },
  ];
  test('nur Fehlerbilder, nur Mails, Soll des Owners; unwichtig → nicht relevant', () => {
    const f = faelleAusOwnerEntscheidungen(korr, s as any, new Set());
    expect(f.map((x) => x.kennung)).toEqual(['m-1', 'm-9']);
    expect(f[0].soll).toEqual({ vorgang: 'v-1', objekt: 'MG24', ersteMail: false, relevant: true });
    expect(f[1].soll).toMatchObject({ relevant: false });
    expect(pruefeAntwort(f[1], { objekt: 'MG24', bestehend: 'v-1', relevant: false }).relevanzOk).toBe(true);
  });
  test('vorhandene Fälle werden nicht doppelt angelegt; jüngste Entscheidung je Element zählt', () => {
    expect(faelleAusOwnerEntscheidungen(korr, s as any, new Set(['m-1'])).map((x) => x.kennung)).toEqual(['m-9']);
    const spaeter = [...korr, { art: 'bestaetigt', zeit: 'z5', befund: 'doch bestätigt', element: 'm-1', entscheidung: 'vorgang', sollVorgang: 'v-1', sollObjekt: 'MG24' }];
    expect(faelleAusOwnerEntscheidungen(spaeter, s as any, new Set()).map((x) => x.kennung)).toEqual(['m-9']);
  });
});

describe('Nur Owner-Entscheidungen als Soll (22.12.2026)', () => {
  const fall = (kennung: string, herkunft: any): Fall => ({ kennung, titel: 't', herkunft, zeit: 'z', soll: { vorgang: 'v-1', objekt: 'privat', ersteMail: false, relevant: true } });
  test('Knopf-Fall mit cc-Entscheidung fällt heraus, Owner und andere Herkünfte bleiben', () => {
    const f = [fall('m-1', 'dashboard'), fall('m-2', 'dashboard'), fall('m-3', 'pflicht'), fall('m-4', 'dashboard')];
    const el = { 'm-1': { ownerEntscheidung: { von: 'cc-rueckstand' } }, 'm-2': { ownerEntscheidung: { von: 'dashboard:biko' } },
      'm-3': { ownerEntscheidung: { von: 'cc' } }, 'm-4': {} };
    expect(nurOwnerFaelle(f, el).map((x) => x.kennung)).toEqual(['m-2', 'm-3', 'm-4']);
  });
  test('nur „Mail nicht mehr gefunden“ lässt einen Pflichtfall entfallen', () => {
    expect(ORIGINAL_WEG.test('Original: Mail im Postfach nicht (mehr) gefunden')).toBe(true);
    expect(ORIGINAL_WEG.test('KI: Zeitüberschreitung')).toBe(false);
    expect(ORIGINAL_WEG.test('Original: IMAP-Fehler')).toBe(false);
  });
});

describe('Ergebnisspeicher je Fall (Prüfkosten, 22.12.2026)', () => {
  test('gleicher Stand, Modell und Inhalt → wiederverwendet; anderer Stand oder Titel → neu', async () => {
    const { ladeErgebnisse, merkeErgebnis, gespeichert, fallInhalt } = await import('../regression.js');
    const fs = await import('node:fs'); const os = await import('node:os'); const path = await import('node:path');
    const ablage = fs.mkdtempSync(path.join(os.tmpdir(), 'erg-'));
    const f = { kennung: 'm-1', titel: 'Rechnung 1' };
    merkeErgebnis({ stand: 's1', modell: 'm', kennung: 'm-1', inhalt: fallInhalt(f), objekt: 'N24', bestehend: 'v-1', relevant: true, zeit: 'z' }, ablage);
    expect(gespeichert(ladeErgebnisse('s1', 'm', ablage), f)?.objekt).toBe('N24');
    expect(gespeichert(ladeErgebnisse('s2', 'm', ablage), f)).toBeUndefined();
    expect(gespeichert(ladeErgebnisse('s1', 'anderes', ablage), f)).toBeUndefined();
    expect(gespeichert(ladeErgebnisse('s1', 'm', ablage), { kennung: 'm-1', titel: 'Rechnung 2' })).toBeUndefined();
  });
});

describe('Prüfkosten (22.12.2026): Gate-Umfang und Kostenausweis', () => {
  test('Gate nur Pflichtfälle (18:08); Rest im Hintergrund, 25 je Tag, stabil, ohne Doppel', async () => {
    const { imGateUmfang, hintergrundAuswahl, HINTERGRUND_JE_TAG, fallInhalt } = await import('../regression.js');
    expect(imGateUmfang({ kennung: 'm-x', soll: { relevant: false } } as any)).toBe(true);
    expect(imGateUmfang({ kennung: 'm-y', soll: {} } as any)).toBe(false);
    const faelle = [{ kennung: 'm-p', titel: 'P', soll: { relevant: true } }, ...Array.from({ length: 60 }, (_, i) => ({ kennung: `m-${i}`, titel: `T${i}`, soll: {} }))] as any[];
    const a = hintergrundAuswahl(faelle, new Map());
    expect(HINTERGRUND_JE_TAG).toBe(25);
    expect(a).toHaveLength(25);
    expect(a.some((f) => f.kennung === 'm-p')).toBe(false);
    expect(hintergrundAuswahl(faelle, new Map()).map((f) => f.kennung)).toEqual(a.map((f) => f.kennung));
    const speicher = new Map(a.map((f) => [`${f.kennung}|${fallInhalt(f)}`, {} as any]));
    const b = hintergrundAuswahl(faelle, speicher);
    expect(b.filter((f) => a.some((x) => x.kennung === f.kennung))).toEqual([]);
    expect(hintergrundAuswahl(faelle, speicher, 1000)).toHaveLength(35);
  });

  test('Prüfkosten: Ausweis je Tag und Auftrag, keine Sperre (Tagesbudget entfernt 22.12.2026 18:02)', async () => {
    const m = await import('../regression.js');
    const l = [{ zeit: 'z', datum: '2026-12-22', usd: 34.52, art: 'regression', auftrag: 'a' }, { zeit: 'z', datum: '2026-12-21', usd: 30, art: 'regression' }];
    expect(m.summePruefkosten(l, (k) => k.auftrag === 'a')).toBe(34.52);
    expect(m.summePruefkosten(l, (k) => k.datum === '2026-12-22')).toBe(34.52);
    expect((m as any).budgetFrei).toBeUndefined();
    expect((m as any).TAGESBUDGET_USD).toBeUndefined();
  });

});
