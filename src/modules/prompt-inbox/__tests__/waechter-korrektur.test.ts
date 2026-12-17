/**
 * Wächter-Korrektur (Owner-Freigabe „Freigabe Wächter-Korrektur“, 17.12.2026).
 *
 * Befund 17.12.2026: Der Leerlauf-Wächter tippte sechsmal „weiter mit …“ zu
 * Aufträgen, die längst einen Report hatten; cc hielt die Eingaben für den
 * Owner. Geprüft wird:
 *   1. erledigt = Report nach der Zustellung nennt Datei oder Kennung in quelle:/aufgabe:; Fenster 12 h,
 *   2. jeder Stups trägt „(Leerlauf-Wächter)“,
 *   3. eine gültige Merkdatei „läuft bis …“ hält den Stups zurück — mit Ablauf.
 * Dazu Missbrauchsfälle (C7): alte Reports, kurze Kennungen, Merkdatei mit
 * Dauer-Stille, unlesbare Merkdatei.
 */
import { describe, it, expect } from 'bun:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  leerlaufWaechter, offeneAuftraege, kopfNenntDatei, laufendeHintergrundarbeit, merkeHintergrund,
  STUPS_KENNZEICHEN, HINTERGRUND_MAX_STUNDEN,
} from '../index.js';
import type { TmuxRunner } from '../../cc-prompt-dispatch/index.js';

const PANE_RUHT = [
  '  ⎿  Fertig. Owner-Aktion: keine.', '',
  '────────────────────────────────────────────', '❯ ',
  '────────────────────────────────────────────',
  '  ⏵⏵ bypass permissions on · 1 shell · ← for agents · ↓ to manage',
].join('\n');
const KEIN_BEDARF = async () => ({ wartet: false });
const DATEI = '2026-12-14T18-19-40-018Z-dropbox-20261214-191845-20261214-1918-altbestand-wie-vorgeschlagen.txt';

function aufbau() {
  const homeDir = fs.mkdtempSync(path.join(os.tmpdir(), 'waechter-k-'));
  const inboxDir = path.join(homeDir, 'inbox');
  const doneDir = path.join(inboxDir, 'done');
  const reportDir = path.join(homeDir, 'bikosoc-spec');
  fs.mkdirSync(doneDir, { recursive: true });
  fs.mkdirSync(reportDir, { recursive: true });
  return { homeDir, inboxDir, doneDir, reportDir, zustandPfad: path.join(homeDir, 'waechter.json'),
    hintergrundPfad: path.join(homeDir, 'hintergrund.json') };
}
function lege(p: string, text: string, zeit: Date) { fs.writeFileSync(p, text); fs.utimesSync(p, zeit, zeit); }
function report(dir: string, name: string, kopf: string[], zeit: Date) {
  lege(path.join(dir, name), ['---', ...kopf, 'status: ok', '---', '# Text'].join('\n'), zeit);
}
function sammler() {
  const calls: { args: string[] }[] = [];
  const runner: TmuxRunner = (_f, args) => { calls.push({ args }); };
  return { calls, runner, getippt: () => calls.filter(c => c.args.includes('--')).map(c => c.args[c.args.length - 1]) };
}

describe('1. Erledigt-Erkennung über quelle:/aufgabe:', () => {
  const zustellung = new Date('2026-12-17T16:00:00Z');
  const jetzt = new Date('2026-12-17T18:00:00Z');

  it('Report nach der Zustellung nennt die Datei in quelle: → erledigt (Fall 17.12.2026)', () => {
    const a = aufbau();
    lege(path.join(a.doneDir, DATEI), 'Auftrag', zustellung);
    report(a.reportDir, 'report-altbestand-stand-20261217-1730.md',
      [`quelle: "Leerlauf-Wächter (weiter mit ${DATEI})"`], new Date('2026-12-17T16:30:00Z'));
    expect(offeneAuftraege({ doneDir: a.doneDir, reportDir: a.reportDir, now: jetzt })).toHaveLength(0);
  });

  it('Kennung in aufgabe: genügt ebenfalls', () => {
    const a = aufbau();
    lege(path.join(a.doneDir, DATEI), 'Auftrag', zustellung);
    report(a.reportDir, 'report-irgendwas-20261217-1730.md',
      ['aufgabe: Stand zu altbestand-wie-vorgeschlagen melden'], new Date('2026-12-17T16:30:00Z'));
    expect(offeneAuftraege({ doneDir: a.doneDir, reportDir: a.reportDir, now: jetzt })).toHaveLength(0);
  });

  it('Hans-Dampf-Auftrag: Kennung in auftrag: genügt (Stups-Fall 17.12.2026)', () => {
    const a = aufbau();
    const hd = '2026-12-17T16-00-00-000Z-20261217-1700-hansdampf-82b0a094.txt';
    lege(path.join(a.doneDir, hd), 'Hans-Dampf-Auftrag 82b0a094 – x', zustellung);
    report(a.reportDir, 'report-umbuchung-13852-heizung-20261217-1740.md',
      ['quelle: "Dashboard-Owner"', 'auftrag: hansdampf-82b0a094'], new Date('2026-12-17T16:40:00Z'));
    expect(offeneAuftraege({ doneDir: a.doneDir, reportDir: a.reportDir, now: jetzt })).toHaveLength(0);
  });

  it('Missbrauch: ein Report VOR der Zustellung zählt nicht', () => {
    const a = aufbau();
    lege(path.join(a.doneDir, DATEI), 'Auftrag', zustellung);
    report(a.reportDir, 'report-irgendwas-20261217-1500.md',
      [`quelle: ${DATEI}`], new Date('2026-12-17T15:00:00Z'));
    expect(offeneAuftraege({ doneDir: a.doneDir, reportDir: a.reportDir, now: jetzt })).toHaveLength(1);
  });

  it('Missbrauch: die Nennung im Fließtext statt im Kopfblock zählt nicht', () => {
    const a = aufbau();
    lege(path.join(a.doneDir, DATEI), 'Auftrag', zustellung);
    lege(path.join(a.reportDir, 'report-x-20261217-1700.md'),
      `---\ntitel: x\nstatus: ok\n---\nquelle: ${DATEI}\n`, new Date('2026-12-17T17:00:00Z'));
    expect(offeneAuftraege({ doneDir: a.doneDir, reportDir: a.reportDir, now: jetzt })).toHaveLength(1);
  });

  it('Missbrauch: eine kurze Kennung (< 8 Zeichen) in aufgabe: zählt nicht', () => {
    const a = aufbau();
    const kurz = '2026-12-17T16-00-00-000Z-dropbox-20261217-170000-pushen-20261217.txt';
    lege(path.join(a.doneDir, kurz), 'x', zustellung);
    report(a.reportDir, 'report-y-20261217-1700.md', ['aufgabe: pushen der Commits'], new Date('2026-12-17T17:00:00Z'));
    expect(kopfNenntDatei(a.reportDir, ['report-y-20261217-1700.md'], kurz, 'pushen', zustellung.getTime())).toBe(false);
  });

  it('Fenster 12 Stunden: ein Auftrag von vor 13 h wird nicht mehr gestupst', () => {
    const a = aufbau();
    lege(path.join(a.doneDir, DATEI), 'Auftrag', new Date('2026-12-17T05:00:00Z'));
    expect(offeneAuftraege({ doneDir: a.doneDir, reportDir: a.reportDir, now: jetzt })).toHaveLength(0);
    lege(path.join(a.doneDir, DATEI), 'Auftrag', new Date('2026-12-17T07:00:00Z'));
    expect(offeneAuftraege({ doneDir: a.doneDir, reportDir: a.reportDir, now: jetzt })).toHaveLength(1);
  });
});

describe('2. und 3. am Wächter', () => {
  const zustellung = new Date('2026-12-17T17:00:00Z');
  const t0 = new Date('2026-12-17T17:30:00Z');
  const t1 = new Date('2026-12-17T17:41:00Z');

  async function zweiLaeufe(a: ReturnType<typeof aufbau>, runner: TmuxRunner) {
    const o = { armBedarf: KEIN_BEDARF, ...a, runner, paneText: PANE_RUHT };
    await leerlaufWaechter({ ...o, now: t0 });
    return leerlaufWaechter({ ...o, now: t1 });
  }

  it('2. der Stups trägt das Kennzeichen „(Leerlauf-Wächter)“', async () => {
    const a = aufbau();
    lege(path.join(a.doneDir, DATEI), 'Auftrag', zustellung);
    const s = sammler();
    const w = await zweiLaeufe(a, s.runner);
    expect(w).toMatchObject({ versuch: 1 });
    expect(s.getippt()).toEqual([`weiter mit ${DATEI} ${STUPS_KENNZEICHEN}`]);
    expect(STUPS_KENNZEICHEN).toBe('(Leerlauf-Wächter)');
  });

  it('3. gültige Merkdatei: kein Stups, Grund nennt Auftrag', async () => {
    const a = aufbau();
    lege(path.join(a.doneDir, DATEI), 'Auftrag', zustellung);
    merkeHintergrund(a.hintergrundPfad, 'sekretariat-ki-first', new Date('2026-12-17T20:00:00Z'), new Date('2026-12-17T17:20:00Z'));
    const s = sammler();
    const w = await zweiLaeufe(a, s.runner);
    expect(w).toMatchObject({ ruht: expect.stringContaining('sekretariat-ki-first') });
    expect(s.getippt()).toHaveLength(0);
  });

  it('3. abgelaufene Merkdatei: der Stillstand wird wieder erkannt', async () => {
    const a = aufbau();
    lege(path.join(a.doneDir, DATEI), 'Auftrag', zustellung);
    fs.writeFileSync(a.hintergrundPfad, JSON.stringify([{ auftrag: 'alt', gesetzt: '2026-12-17T15:00:00Z', bis: '2026-12-17T17:35:00Z' }]));
    const s = sammler();
    await zweiLaeufe(a, s.runner);
    expect(s.getippt()).toHaveLength(1);
  });

  it('Missbrauch: Merkdatei mit Dauer-Stille (> 12 h nach dem Setzen) gilt nicht', async () => {
    const a = aufbau();
    lege(path.join(a.doneDir, DATEI), 'Auftrag', zustellung);
    fs.writeFileSync(a.hintergrundPfad, JSON.stringify([{ auftrag: 'ewig', gesetzt: '2026-12-17T17:00:00Z', bis: '2027-12-17T17:00:00Z' }]));
    const s = sammler();
    await zweiLaeufe(a, s.runner);
    expect(s.getippt()).toHaveLength(1);
  });

  it('Missbrauch: Merkdatei mit Setzzeit in der Zukunft gilt nicht', () => {
    expect(laufendeHintergrundarbeit([{ auftrag: 'x', gesetzt: '2026-12-18T10:00:00Z', bis: '2026-12-18T12:00:00Z' }],
      new Date('2026-12-17T18:00:00Z'))).toBeNull();
  });

  it('Missbrauch: unlesbare Merkdatei wird übergangen, der Wächter stupst', async () => {
    const a = aufbau();
    lege(path.join(a.doneDir, DATEI), 'Auftrag', zustellung);
    fs.writeFileSync(a.hintergrundPfad, '{kaputt');
    const s = sammler();
    await zweiLaeufe(a, s.runner);
    expect(s.getippt()).toHaveLength(1);
  });

  it('merkeHintergrund lehnt mehr als 12 h im Voraus ab und beendet per null', () => {
    const a = aufbau();
    const jetzt = new Date('2026-12-17T18:00:00Z');
    expect(() => merkeHintergrund(a.hintergrundPfad, 'x', new Date(jetzt.getTime() + (HINTERGRUND_MAX_STUNDEN + 1) * 3600000), jetzt)).toThrow();
    merkeHintergrund(a.hintergrundPfad, 'x', new Date('2026-12-17T19:00:00Z'), jetzt);
    expect(merkeHintergrund(a.hintergrundPfad, 'x', null, jetzt)).toHaveLength(0);
  });
});
