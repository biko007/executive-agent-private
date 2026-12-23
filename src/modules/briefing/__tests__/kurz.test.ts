/**
 * Telegram-Kurzfassung (Auftrag 15.11.2026, Owner-Rüge „Kanal überfrachtet").
 *
 * Fixture: Lage vom 15.11.2026 (Owner in Vancouver, Reise bis 25.11.) mit
 * vielen NK-, Fuhrpark- und Sekretariat-Fristen, wie sie die Vollfassung
 * täglich auflistete. Die echten Briefingtexte liegen nur in der Datenbank;
 * die Abnahme mit den echten Daten steht im Report (Probe-Route).
 */
import { describe, test, expect } from 'bun:test';
import {
  RUBRIK, alsTelegramHtml, abendZeilen,
  morgenKurzZeilen, abendKurzZeilen, handelnAbschnitt, zuordnungKurz, ccHeuteZeilen,
  zeilenZahl, etappenAm, ccLoginKurz, bankingHandlungZeilen, istNkFrist, istInfoFrist, istCcFrist,
  HANDELN_ZEILEN_MAX, FRISTEN_URL, SEKRETARIAT_URL, FUER_SIE_URL, DASHBOARD_URL, MORGEN_ZEILEN_ZIEL, ABEND_ZEILEN_ZIEL,
} from '../index.js';
import type { HandelnFrist, MorgenKurzDaten, AbendKurzDaten, CcReport, NkFrist, VorbriefingStand } from '../index.js';

/* NK-/Objektfristen der nächsten 30 Tage — die Liste, die bisher jeden Morgen kam. */
const NK_30: NkFrist[] = [
  { objekt: 'MG24', bezeichnung: 'NK-Abrechnung 2025 zustellen (§ 556 BGB)', termin: '2026-12-31', tage: 46 },
  { objekt: 'N24', bezeichnung: 'Wartung Heizung', termin: '2026-11-28', tage: 13 },
  { objekt: 'L19', bezeichnung: 'Rauchmelder-Prüfung', termin: '2026-12-05', tage: 20 },
  { objekt: 'S28', bezeichnung: 'Grundsteuer Q4', termin: '2026-11-15', tage: 0 },
  { objekt: 'I83', bezeichnung: 'Hausgeld-Abrechnung Antwort Verwaltung', termin: '2026-11-10', tage: -5 },
  { objekt: 'D4', bezeichnung: 'Versicherung Gebäude', termin: '2026-12-10', tage: 25 },
];

const FRISTEN: HandelnFrist[] = [
  ...NK_30.map(f => ({ bereich: f.objekt, titel: f.bezeichnung, termin: f.termin, tage: f.tage })),
  { bereich: 'Fuhrpark', titel: '🚗 Panamera TÜV', termin: '2027-03-01', tage: 106 },
  { bereich: 'Fuhrpark', titel: '⛵ Boot Versicherung', termin: '2026-11-16', tage: 1 },
  { bereich: 'ZZ5', titel: 'ZZ5 Soletausch 19.11.: Zugang Zelterweg und Uhrzeit geklärt?', termin: '2026-11-17', tage: 2 },
  { bereich: 'privat', titel: 'Banking-Prüfung: Kontoeingang 25 € Helly Hansen', termin: '2026-11-16', tage: 1 },
  { bereich: 'privat', titel: 'Abholtermin Porsche Zentrum 20.11.', termin: '2026-11-20', tage: 5 },
  { bereich: 'MG24', titel: 'Angebot Dach Antwort', termin: '2026-11-12', tage: -3, freigabe: 'Freigabe Vorgang MG24-Dach-Angebot' },
  { bereich: 'N24', titel: 'Alte Mahnung', termin: '2026-10-01', tage: -45, veraltet: true },
];

const VORBRIEFING: VorbriefingStand = {
  zeit: '2026-11-15T05:45:53Z', dauerSek: 44, kostenUsd: 0.2,
  quellen: [
    { name: 'juergen.bickel@', ok: true },
    { name: 'iCloud-Spiegel', ok: false, grund: 'iCloud-Spiegel ist seit 2026-10-27 09:49 UTC leer' },
  ],
  fragen: [
    { kurz: 'I83-Kaution-Doris', frage: 'Entwurf – Korrektur Kaution an Doris', freigabe: 'Freigabe Vorgang I83-Kaution-Doris' },
  ],
};

const SEGMENTE = [
  { type: 'flight', datetime_local: '2026-11-13 10:30', title: 'Seair 528 Victoria Harbour → Vancouver Harbour' },
  { type: 'flight', datetime_local: '2026-11-15 12:25', title: 'AC564 YVR → SFO' },
  { type: 'hotel', datetime_local: '2026-11-15 15:00', title: 'Hotel SF' },
  { type: 'flight', datetime_local: '2026-11-24 19:30', title: 'LX41 LAX → ZRH' },
];

const morgenDaten = (over: Partial<MorgenKurzDaten> = {}): MorgenKurzDaten => ({
  datumKurz: 'So 15.11.',
  ort: 'Vancouver (Ortszeit, MEZ −9 h)',
  astro: { sonneAuf: '07:21', sonneUnter: '16:35', mondIcon: '🌖', mondPhase: 'Abnehmender Mond', prozent: 60, mondAuf: '23:18', mondUnter: '12:45' },
  wetter: { jetztTemp: 8, jetztText: 'bewölkt ☁️', min: 5, max: 10, regenAb: 14 },
  termineHeute: [{ zeit: 'ganztägig', titel: 'QCon San Francisco' }, { zeit: '18:00–20:00', titel: 'Dinner QCon' }],
  termineMorgen: 3,
  etappenHeute: etappenAm(SEGMENTE, '2026-11-15'),
  fristen: FRISTEN,
  fristAusfall: [],
  zuordnung: { stand: VORBRIEFING, neu: 1 },
  banking: [],
  gesundheit: null,
  trading: null,
  ccLogin: null,
  ...over,
});

const cc = (statusRoh: string, titel: string): CcReport =>
  ({ datei: `report-${titel}.md`, strang: 'bikosoc', titel, statusRoh, aktion: 'keine', zeit: '2026-11-15T10:00:00Z' });

const abendDaten = (over: Partial<AbendKurzDaten> = {}): AbendKurzDaten => ({
  datumKurz: 'So 15.11.',
  ort: 'San Francisco (Ortszeit, MEZ −9 h)',
  termineMorgen: [{ zeit: '09:00–17:00', titel: 'QCon Tag 1' }],
  etappenMorgen: etappenAm(SEGMENTE, '2026-11-16'),
  fristen: FRISTEN,
  fristAusfall: [],
  ccReports: [cc('ok', 'a'), cc('hinweis', 'b'), cc('fehler', 'Kalender-Import'), cc('aktion', 'c')],
  zuordnung: { stand: { ...VORBRIEFING, fragen: [] }, neu: 0 },
  ccLogin: null,
  ...over,
});

describe('Kurzfassung Morgen', () => {
  const zeilen = morgenKurzZeilen(morgenDaten());
  const text = zeilen.join('\n');

  test(`höchstens ${MORGEN_ZEILEN_ZIEL} Zeilen`, () => {
    expect(zeilenZahl(zeilen)).toBeLessThanOrEqual(MORGEN_ZEILEN_ZIEL);
  });
  test('Kopf: Ort, Sonne/Mond-Zeile (Owner-Wunsch 29.11.2026), Wetter; Druck, Übermorgen entfallen', () => {
    expect(zeilen[1]).toBe('📍 Vancouver (Ortszeit, MEZ −9 h)');
    expect(zeilen[2]).toBe('🌅 07:21 🌇 16:35 · 🌖 Abnehmender Mond 60 % · Mond 23:18–12:45');
    expect(zeilen[3]).toBe('🌡 jetzt 8°C bewölkt ☁️ · heute 5–10°C · 🌧 ab 14:00');
    expect(text).not.toMatch(/Druck|Überm/);
  });
  test('Heute: Etappen und Termine des Tages, morgen nur als Zähler', () => {
    expect(text).toContain('✈️ 12:25 AC564 YVR → SFO');
    expect(text).not.toContain('Hotel SF');
    expect(text).not.toContain('LX41');
    expect(text).toContain('• 18:00–20:00 Dinner QCon');
    expect(text).toContain('morgen: 3 Termine');
  });
  test('keine NK-30-Tage-Liste, kein Fuhrpark jenseits von 2 Tagen', () => {
    expect(text).not.toContain('NK-Fristen (30 Tage)');
    expect(text).not.toContain('Fuhrpark — Fristen');
    expect(text).not.toContain('Wartung Heizung');           // 13 Tage
    expect(text).not.toContain('Panamera TÜV');              // 106 Tage
    expect(text).not.toContain('Abholtermin Porsche');       // 5 Tage
  });
  test('Jetzt handeln: NK nie einzeln, nur Zählerzeile mit Link (Nachtrag 22:50)', () => {
    const h = handelnAbschnitt(FRISTEN, []);
    const t = h.join('\n');
    // privat, Fuhrpark, ZZ5 (kein Mietobjekt) bleiben einzeln
    expect(h).toContain('• Fuhrpark — ⛵ Boot Versicherung: morgen (16.11.)');
    // cc-Prüffrist (Banking-Prüfung) erscheint nicht (Nachtrag 3)
    expect(t).not.toContain('Helly Hansen');
    expect(h).toContain('• ZZ5 — ZZ5 Soletausch 19.11.: Zugang Zelterweg und Uhrzeit geklärt?: übermorgen (17.11.)');
    // Mietobjekte MG24/N24/S28/I83: keine Einzelzeile, eine NK-Zeile
    expect(t).not.toMatch(/Grundsteuer|Hausgeld|Angebot Dach|Alte Mahnung/);
    expect(h[h.length - 1]).toBe(`🏠 NK: 4 offen (3 überfällig) → ${FRISTEN_URL}`);
    expect(FRISTEN_URL).toBe('https://app.bikobickel.de/dashboard/?tab=heute');
    expect(t).not.toContain('Nachfass');
  });
  test('NK-Tageslauf-Fristen (nk: true) und NK-Stichworte zählen als NK', () => {
    const h = handelnAbschnitt([
      { bereich: 'ZZ5', titel: 'Wartung Wärmepumpe', termin: '2026-11-15', tage: 0, nk: true },
      { bereich: 'abc-raum', titel: 'SWT EEG-Abrechnung prüfen', termin: '2026-11-14', tage: -1 },
      { bereich: 'privat', titel: 'Casameta-Eingabe korrigieren', termin: '2026-11-16', tage: 1 },
    ], []);
    expect(h).toEqual(['', `${RUBRIK}⚡ Jetzt handeln`, `🏠 NK: 3 offen (1 überfällig) → ${FRISTEN_URL}`]);
    expect(istNkFrist({ bereich: 'N24/MG24', titel: 'x' })).toBe(true);
    expect(istNkFrist({ bereich: 'ZZ5', titel: 'Soletausch' })).toBe(false);
  });
  test('Info-Fristen nie in Jetzt handeln; ohne NK keine NK-Zeile', () => {
    const h = handelnAbschnitt([
      { bereich: 'privat', titel: 'Info: Fertigstellung Panamera TUT-ZZ 2E (13.11. 15:00)', termin: '2026-11-13', tage: -2 },
      { bereich: 'privat', titel: 'Hinweis – Paket kommt', termin: '2026-11-15', tage: 0 },
      { bereich: 'privat', titel: 'Abholtermin Porsche', termin: '2026-11-16', tage: 1 },
    ], []);
    expect(h).toEqual(['', `${RUBRIK}⚡ Jetzt handeln`, '• privat — Abholtermin Porsche: morgen (16.11.)']);
    expect(istInfoFrist('Info: Fertigstellung')).toBe(true);
    expect(istInfoFrist('Informationspflicht Mieter')).toBe(false);
    expect(handelnAbschnitt([{ bereich: 'privat', titel: 'Info: x', termin: '2026-11-15', tage: 0 }], [])).toEqual([]);
  });
  test('nur Owner-Handlungen: cc-Prüffristen raus, „Owner …" bleibt (Nachtrag 3)', () => {
    const h = handelnAbschnitt([
      { bereich: 'privat', titel: 'Banking-Prüfung: Eingang Gutschrift G1965 (1.665,99 €) und Erstattung F3000', termin: '2026-11-16', tage: 0 },
      { bereich: 'privat', titel: 'AGI Summit: Eingang Erstattung 249 USD (02.11.) auf …9023 prüfen; Beleg weitergeleitet?', termin: '2026-11-16', tage: 0 },
      { bereich: 'privat', titel: 'Owner lädt Oktober-Statement im IB-Portal und legt es ab', termin: '2026-11-16', tage: 0 },
      { bereich: 'privat', titel: 'Owner an hbc: Fragebogen, Fotos, Bankverbindung; Kontoeingang später prüfen', termin: '2026-11-16', tage: 0 },
      { bereich: 'Fuhrpark', titel: '🚗 Tesla Model 3 TÜV', termin: '2026-10-28', tage: -18 },
    ], []);
    const t = h.join('\n');
    expect(t).not.toMatch(/G1965|AGI Summit/);
    expect(t).toContain('Owner lädt Oktober-Statement');
    expect(t).toContain('Owner an hbc');
    expect(t).toContain('Tesla Model 3 TÜV: 18 Tg. überfällig');
    expect(istCcFrist('Banking-Prüfung: Kontoeingang 25 € Helly Hansen')).toBe(true);
    expect(istCcFrist('ZZ5 Soletausch 19.11.: Zugang Zelterweg und Uhrzeit geklärt?')).toBe(false);
  });
  test('max. 5 Einzelzeilen + Zähler bleibt', () => {
    const viele = Array.from({ length: 8 }, (_, i) => ({ bereich: 'privat', titel: `Frist ${i}`, termin: '2026-11-15', tage: 0 }));
    const h = handelnAbschnitt(viele, []);
    expect(h.filter(z => z.startsWith('⚠️ ')).length).toBe(HANDELN_ZEILEN_MAX);
    expect(h[h.length - 1]).toBe(`+ 3 weitere → ${FUER_SIE_URL}`);
  });
  test('Zuordnungsfragen nur als Zähler, keine Einzelliste (Telegram-Diät 29.11.2026); Quellenausfall eine Zeile', () => {
    expect(text).toContain(`📋 1 Entscheidung offen (1 neu) → ${SEKRETARIAT_URL}`);
    expect(text).not.toContain('I83-Kaution-Doris');
    expect(text.match(/iCloud-Spiegel/g)?.length).toBe(1);
    expect(text).toContain('⚠️ Quellen nicht abrufbar: iCloud-Spiegel');
  });
  test('ohne Zuordnungsfragen keine Zeile; Zähler mit „neu"', () => {
    expect(zuordnungKurz({ stand: { ...VORBRIEFING, fragen: [] }, neu: 0 }).zeile).toBeNull();
    const viele = { ...VORBRIEFING, fragen: Array.from({ length: 19 }, (_, i) => ({ kurz: `K${i}`, frage: 'x', freigabe: 'y' })) };
    expect(zuordnungKurz({ stand: viele, neu: 3 }).zeile).toBe(`📋 19 Entscheidungen offen (3 neu) → ${SEKRETARIAT_URL}`);
    expect(zuordnungKurz({ stand: viele, neu: 3, faellig: 2 }).zeile).toBe(`📋 19 Entscheidungen offen (2 fällig, 3 neu) → ${SEKRETARIAT_URL}`);
    expect(zuordnungKurz({ stand: viele, neu: 0 }, true).zeile).toBeNull();
    expect(zuordnungKurz({ stand: viele, neu: 2 }, true).zeile).toBe(`📋 2 neue Entscheidungen seit dem Morgen (19 offen) → ${SEKRETARIAT_URL}`);
  });
  test('Für Sie aus dem Sekretariat (Owner 22.12.2026): Zahl wie im Dashboard, Vorlauf-Fragen zählen nicht', () => {
    const viele = { ...VORBRIEFING, fragen: Array.from({ length: 19 }, (_, i) => ({ kurz: `K${i}`, frage: 'x', freigabe: 'y' })) };
    expect(zuordnungKurz({ stand: viele, neu: 3, fuerSie: { offen: 13, faellig: 4, neu: 2 } }).zeile).toBe(`📋 Für Sie: 13 (4 fällig, 2 neu) → ${FUER_SIE_URL}`);
    expect(zuordnungKurz({ stand: null, neu: null, fuerSie: { offen: 13, faellig: 0, neu: 0 } }).zeile).toBe(`📋 Für Sie: 13 → ${FUER_SIE_URL}`);
    expect(zuordnungKurz({ stand: viele, neu: 3, fuerSie: { offen: 13, faellig: 4, neu: 0 } }, true).zeile).toBeNull();
    expect(zuordnungKurz({ stand: viele, neu: 3, fuerSie: { offen: 13, faellig: 4, neu: 1 } }, true).zeile).toBe(`📋 Für Sie: 1 neu seit dem Morgen (13 insgesamt) → ${FUER_SIE_URL}`);
    expect(zuordnungKurz({ stand: viele, neu: 0, fuerSie: { offen: 0, faellig: 0, neu: 0 } }).zeile).toBeNull();
  });
  test('Sekretariat-Punkte: einzeln, auch mit Objekt- oder NK-Stichwort, kein NK-Zähler', () => {
    const h = handelnAbschnitt([
      { bereich: 'N24', titel: 'N24 Kundenanlage PV energiekonzept', termin: '2026-12-23', tage: 1, sek: true, freigabe: 'Freigabe Vorgang N24-Kundenanlage' },
      { bereich: 'Sekretariat', titel: 'Info: nur zur Kenntnis', termin: '2026-12-22', tage: 0, sek: true },
    ], []);
    expect(h.join('\n')).toContain('• N24 — N24 Kundenanlage PV energiekonzept: morgen (23.12.) → Freigabe Vorgang N24-Kundenanlage');
    expect(h.join('\n')).toContain('⚠️ Sekretariat — Info: nur zur Kenntnis: heute');
    expect(h.join('\n')).not.toContain('🏠 NK');
  });
  test('„Jetzt handeln“ entfernt (Owner 23.12.2026 12:35): kein Block, kein Zähler, keine Fristzeile im Morgenbriefing', () => {
    const t = morgenKurzZeilen(morgenDaten({ ruhend: 5 })).join('\n');
    expect(t).not.toContain('Jetzt handeln');
    expect(t).not.toContain('schon 3× gemeldet');
    expect(t).not.toContain('🏠 NK');
    expect(text).not.toContain('⚡');
  });
  test('kein Banking, keine Gesundheit, kein Trading, keine cc-Aufträge, kein Posteingang ohne Anlass', () => {
    expect(text).not.toMatch(/Kontensumme|Konten mit Saldo|Gewicht|HRV|Readiness|Trading|cc-Aufträge|Posteingang|Entwürfe/);
  });
  test('Fußzeile Vollansicht', () => {
    expect(zeilen[zeilen.length - 1]).toBe(`Vollansicht → ${DASHBOARD_URL}`);
  });
  test('Banking, Alert, Trading-Fehler und cc-Login erscheinen nur, wenn sie gesetzt sind', () => {
    const z = morgenKurzZeilen(morgenDaten({
      banking: ['🏦 Volksbank: Abruf fehlgeschlagen – 9050 Nachricht enthält Fehler → https://app.bikobickel.de/dashboard/?tab=banking-connect'],
      gesundheit: '❤️ Alert → "Ruhepuls erhöht"',
      trading: '📈 Trading (Paper): NICHT verbunden ⚠️',
      ccLogin: '⚠️ cc-Login: läuft ab in 9 Tagen (24.11.2026)',
    })).join('\n');
    expect(z).toContain('🏦 Volksbank: Abruf fehlgeschlagen');
    expect(z).toContain('❤️ Alert');
    expect(z).toContain('NICHT verbunden');
    expect(z.endsWith('⚠️ cc-Login: läuft ab in 9 Tagen (24.11.2026)')).toBe(true);
  });
  test('Flug aus dem Reise-Import steht nicht doppelt da', () => {
    const z = morgenKurzZeilen(morgenDaten({ termineHeute: [{ zeit: '12:25–14:20', titel: '✈ AC564 YVR → SFO' }] })).join('\n');
    expect(z.match(/AC564/g)?.length).toBe(1);
  });
  test('Zustellzeit im Kopf (Ortszeit-Zeitplan)', () => {
    expect(morgenKurzZeilen(morgenDaten({ zustellung: '07:00 San Francisco (16:00 Berlin)' }))[0])
      .toBe(`${RUBRIK}☀️ Morgenbriefing So 15.11. · 07:00 San Francisco (16:00 Berlin)`);
    expect(abendKurzZeilen(abendDaten({ zustellung: '21:00 San Francisco (06:00 Berlin)' }))[0])
      .toBe(`${RUBRIK}🌙 Abendbriefing So 15.11. · 21:00 San Francisco (06:00 Berlin)`);
  });
  test('Kalenderausfall bleibt sichtbar', () => {
    expect(morgenKurzZeilen(morgenDaten({ termineHeute: null })).join('\n')).toContain('⚠️ Kalender nicht abrufbar');
  });
  test('HTML: Rubriken fett, Inhalt maskiert, unter 4.096 Zeichen', () => {
    const html = alsTelegramHtml(zeilen);
    expect(html.startsWith('<b>☀️ Morgenbriefing So 15.11.</b>')).toBe(true);
    expect(html.length).toBeLessThan(4096);
    expect(zeilen.some(z => z.startsWith(RUBRIK + '⚡ Jetzt handeln'))).toBe(false);
  });
});

describe('Kurzfassung Abend', () => {
  const zeilen = abendKurzZeilen(abendDaten());
  const text = zeilen.join('\n');

  test(`höchstens ${ABEND_ZEILEN_ZIEL} Zeilen ohne Fristen-Überhang`, () => {
    const knapp = abendKurzZeilen(abendDaten({ fristen: FRISTEN.filter(f => f.tage >= 0 && f.tage <= 2) }));
    expect(zeilenZahl(knapp)).toBeLessThanOrEqual(ABEND_ZEILEN_ZIEL);
  });
  test('mit voller Fristenlage bleibt sie kurz (max. 5 Fristzeilen + Zähler)', () => {
    expect(zeilenZahl(zeilen)).toBeLessThanOrEqual(ABEND_ZEILEN_ZIEL + 3);
  });
  test('Morgen: Termine; cc nur als eine Zeile, Fehler mit Report', () => {
    expect(text).toContain('• 09:00–17:00 QCon Tag 1');
    expect(text).toContain('📋 cc heute: erledigt 2 / Fehler 1');
    expect(text).toContain('❌ Kalender-Import → report-Kalender-Import.md');
    expect(text).not.toMatch(/Vortage|ältere offene|Offen:/);
  });
  test('keine 14-Tage-Fristenliste, keine leeren Zuordnungsfragen', () => {
    expect(text).not.toContain('Fristen (14 Tage)');
    expect(text).not.toContain('Wartung Heizung');
    expect(text).not.toContain('Zuordnungsfragen');
    expect(text).not.toContain('Entscheidung');
    expect(text).not.toContain('iCloud');
  });
  test('cc-Zeile ohne Reportablage', () => {
    expect(ccHeuteZeilen(null)).toEqual(['⚠️ Reportablage nicht abrufbar']);
  });
});

describe('Vollfassung unverändert', () => {
  test('abendZeilen führt weiter die 14-Tage-Fristen und den cc-Rückblick', () => {
    const voll = abendZeilen({
      datumLang: 'Sonntag, 15. November 2026', ccReports: [cc('ok', 'a')], termineMorgen: ['• 09:00 QCon'],
      fuhrpark: ['• 🚗 Panamera — TÜV in 10 Tagen (25.11.2026) ⚠️'], nkFristen: NK_30,
    }).join('\n');
    expect(voll).toContain('⏳ Fristen (14 Tage)');
    expect(voll).toContain('N24 — Wartung Heizung: in 13 Tagen (28.11.)');
    expect(voll).toContain('Panamera');
    expect(voll).toContain('📋 cc-Aufträge heute');
  });
});

describe('Hilfen', () => {
  test('cc-Login nur bei < 14 Tagen oder Fehler', () => {
    expect(ccLoginKurz('🔑 cc-Login: ok (bis 31.12.2026)', '2026-12-31', '2026-11-15')).toBeNull();
    expect(ccLoginKurz('🔑 cc-Login: ok (bis 24.11.2026)', '2026-11-24', '2026-11-15')).toBe('⚠️ cc-Login: läuft ab in 9 Tagen (24.11.2026)');
    expect(ccLoginKurz('❌ cc-Login: Token-Datei fehlt', null, '2026-11-15')).toBe('❌ cc-Login: Token-Datei fehlt');
    expect(ccLoginKurz(null, null, '2026-11-15')).toBe('⚠️ cc-Login nicht abrufbar');
  });
  test('Banking nur bei Handlungsbedarf', () => {
    const jetzt = new Date('2026-11-17T06:00:00Z');
    expect(bankingHandlungZeilen([{ name: 'Kreissparkasse Tuttlingen', status: 'SUCCESS_FULL', grund: '' }], null, jetzt)).toEqual([]);
    const z = bankingHandlungZeilen([
      { name: 'Volksbank Schwarzwald', status: 'IMPORT_FAILED', grund: '9050 Nachricht enthält Fehler\nDetail' },
      { name: 'Volksbank Schwarzwald', status: 'REMINDER_SENT', grund: 'Erinnerung gesendet' },
    ], { letzterCheck: '2026-11-16T12:45:00Z', unklar: 3 }, jetzt);
    expect(z[0]).toBe('🏦 Volksbank: Abruf fehlgeschlagen – 9050 Nachricht enthält Fehler → https://app.bikobickel.de/dashboard/?tab=banking-connect');
    expect(z[1]).toContain('Bank verbinden');
    expect(z[2]).toBe('🏦 3 unklare Buchungen ab 25 € (Wochencheck) → Report Banking-Wochencheck');
    // Am übernächsten Tag nicht mehr
    expect(bankingHandlungZeilen([], { letzterCheck: '2026-11-16T12:45:00Z', unklar: 3 }, new Date('2026-11-18T06:00:00Z'))).toEqual([]);
  });
});
