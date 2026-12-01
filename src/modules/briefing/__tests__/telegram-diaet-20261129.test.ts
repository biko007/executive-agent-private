/**
 * Telegram-Diät (Owner-Freigabe 29.11.2026 22:05): Zombies ruhen, Abend = Delta,
 * Zuordnungsfragen als Zähler, Tageslicht-Karte als Foto mit Bildunterschrift.
 * Dringend-Merker: sekretariat/__tests__/stumm.test.ts; Banking-Zusammenfassung:
 * banking/__tests__/abruf-nach-verbinden.test.ts.
 */
import { describe, expect, test } from 'bun:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  abendKurzZeilen, handelnSchluessel, zombieAuswahl, zaehleGezeigt, handelnGezeigt, ruhendeListe, zuordnungNeu,
  morgenVon, leseDiaet, schreibeDiaet, ZOMBIE_MAX, grundstandDiaet, zuordnungGezeigtNeu, bildunterschrift, linksAlsKnoepfe, KNOEPFE_MAX, sichtbareLaenge, CAPTION_MAX,
  tageslichtKopf, tageslichtHtml, zustellenMitBild, sonneMondZeile, wetterMorgenZeile, FRISTEN_URL,
  handelnZeile, type HandelnFrist, type DiaetStand, type AbendKurzDaten,
} from '../index.js';

const leer = (): DiaetStand => ({ handeln: {}, zuordnungGezeigt: [], morgen: null });
const frist = (titel: string, teil: Partial<HandelnFrist> = {}): HandelnFrist =>
  ({ bereich: 'privat', titel, termin: '2026-11-20', tage: -9, ...teil });
const jetzt = new Date('2026-11-29T06:00:00Z');

/** Simuliert n zugestellte Briefings mit denselben Fristen. */
function briefings(n: number, fristen: HandelnFrist[], start = leer()): DiaetStand {
  let st = start;
  for (let i = 0; i < n; i++) {
    const { aktiv } = zombieAuswahl(fristen, st);
    st = { ...st, handeln: zaehleGezeigt(st, fristen, handelnGezeigt(aktiv), jetzt) };
  }
  return st;
}

describe('Zombies ruhen', () => {
  const fristen = [frist('Steuer A'), frist('Antwort B', { tage: -5 })];

  test(`höchstens ${ZOMBIE_MAX}× gezeigt, danach ruhend`, () => {
    const st2 = briefings(2, fristen);
    expect(zombieAuswahl(fristen, st2).ruhend).toEqual([]);
    const st3 = briefings(3, fristen);
    const r = zombieAuswahl(fristen, st3);
    expect(r.ruhend.map(f => f.titel).sort()).toEqual(['Antwort B', 'Steuer A']);
    expect(r.aktiv).toEqual([]);
    expect(ruhendeListe(st3)).toHaveLength(2);
    expect(ruhendeListe(st3)[0].ruhendSeit).toBeTruthy();
  });

  test('neue Frist (anderer Termin) reaktiviert', () => {
    const st3 = briefings(3, fristen);
    const verschoben = [frist('Steuer A', { termin: '2026-12-01', tage: 2 }), fristen[1]];
    const r = zombieAuswahl(verschoben, st3);
    expect(r.aktiv.map(f => f.titel)).toEqual(['Steuer A']);
    const st4 = { ...st3, handeln: zaehleGezeigt(st3, verschoben, handelnGezeigt(r.aktiv), jetzt) };
    expect(st4.handeln[handelnSchluessel(verschoben[0])].anzahl).toBe(1);
    expect(st4.handeln[handelnSchluessel(verschoben[0])].ruhendSeit).toBeUndefined();
  });

  test('Statusänderung/Owner-Interaktion (anderer stand) reaktiviert', () => {
    const mitStand = [frist('Vorgang C', { stand: 'offen|2026-11-20T10:00:00Z' })];
    const st3 = briefings(3, mitStand);
    expect(zombieAuswahl(mitStand, st3).ruhend).toHaveLength(1);
    const bearbeitet = [frist('Vorgang C', { stand: 'offen|2026-11-29T09:00:00Z' })];
    expect(zombieAuswahl(bearbeitet, st3).aktiv).toHaveLength(1);
  });

  test('erledigt (nicht mehr fällig) → fällt aus dem Gedächtnis', () => {
    const st3 = briefings(3, fristen);
    const neu = zaehleGezeigt(st3, [fristen[1]], [], jetzt);
    expect(Object.keys(neu)).toEqual([handelnSchluessel(fristen[1])]);
  });

  test('Grundstand: Liste des 29.11. gilt als 2× gezeigt → noch einmal, dann ruhend', () => {
    const st0 = grundstandDiaet(fristen, jetzt);
    expect(Object.values(st0.handeln).map(e => e.anzahl)).toEqual([ZOMBIE_MAX - 1, ZOMBIE_MAX - 1]);
    expect(zombieAuswahl(fristen, st0).aktiv).toHaveLength(2);
    const st1 = briefings(1, fristen, st0);
    expect(zombieAuswahl(fristen, st1).ruhend).toHaveLength(2);
  });

  test('NK-Fristen zählen nicht (nur Zählerzeile)', () => {
    const nk = frist('NK 2025 Versand', { bereich: 'N24', nk: true });
    const st = briefings(5, [nk]);
    expect(st.handeln).toEqual({});
    expect(zombieAuswahl([nk], st).aktiv).toEqual([nk]);
  });
});

describe('Abend = Delta', () => {
  const morgenGezeigt = [frist('Steuer A'), frist('Antwort B', { tage: -5 })];
  const neuAbends = frist('Neue Frist D', { termin: '2026-11-30', tage: 1 });
  const nk = frist('NK 2025', { bereich: 'N24', nk: true });
  const basis = (over: Partial<AbendKurzDaten> = {}): AbendKurzDaten => ({
    datumKurz: 'So 29.11.', ort: 'Tuttlingen',
    astroMorgen: { sonneAuf: '07:53', sonneUnter: '16:36', mondIcon: '🌖', mondPhase: 'Abnehmender Mond', prozent: 60, mondAuf: '23:18', mondUnter: '12:45' },
    wetterMorgen: { fruehTemp: 2, fruehText: 'bedeckt', min: 1, max: 6, regenAb: 10 },
    termineMorgen: [{ zeit: '13:30', titel: 'Pilot Teil 2' }], etappenMorgen: [],
    fristen: [...morgenGezeigt, neuAbends, nk], fristAusfall: [],
    morgenGezeigt: morgenGezeigt.map(handelnSchluessel), nkMorgen: 1,
    erledigtSeitMorgen: { fristen: 2, vorgaenge: 1 },
    ccReports: [], ccSeitMorgen: true,
    zuordnung: { stand: { zeit: '', dauerSek: 0, kostenUsd: 0, quellen: [], fragen: [{ kurz: 'X', frage: 'f', freigabe: 'g' }] }, neu: 0 },
    ccLogin: null, ...over,
  });

  test('morgens Gezeigtes kommt nicht wieder, Neues schon; NK-Zeile nur bei Änderung', () => {
    const text = abendKurzZeilen(basis()).join('\n');
    expect(text).not.toContain('Steuer A');
    expect(text).not.toContain('Antwort B');
    expect(text).toContain('⚡ Neu seit dem Morgen');
    expect(text).toContain('Neue Frist D');
    expect(text).not.toContain('🏠 NK');
    expect(abendKurzZeilen(basis({ nkMorgen: 0 })).join('\n')).toContain('🏠 NK: 1 offen');
  });

  test('nichts Neues → kein „Jetzt handeln"-Abschnitt; Zuordnungsfragen nur bei neuen', () => {
    const text = abendKurzZeilen(basis({ fristen: [...morgenGezeigt, nk] })).join('\n');
    expect(text).not.toContain('Jetzt handeln');
    expect(text).not.toContain('Neu seit dem Morgen');
    expect(text).not.toContain('Zuordnungsfrage');
  });

  test('Wetter morgen früh und Sonne/Mond morgen stehen auch abends (Owner-Wunsch)', () => {
    const z = abendKurzZeilen(basis());
    expect(z[2]).toBe('🌅 morgen 07:53 🌇 16:36 · 🌖 Abnehmender Mond 60 % · Mond 23:18–12:45');
    expect(z[3]).toBe('🌡 morgen früh 2°C bedeckt · tagsüber 1–6°C · 🌧 ab 10:00');
  });

  test('erledigt und cc-Zähler seit dem Morgen', () => {
    const text = abendKurzZeilen(basis()).join('\n');
    expect(text).toContain('✅ Seit dem Morgen erledigt: 2 Fristen, 1 Vorgang');
    expect(text).toContain('📋 cc seit dem Morgen: erledigt 0 / Fehler 0');
  });

  test('Zuordnungsfragen: Bestand „offen" aus allen Vorgängen, abends nur bei neuen', () => {
    const text = abendKurzZeilen(basis({ zuordnung: { stand: basis().zuordnung!.stand, neu: 1, offen: 157 } })).join('\n');
    expect(text).toContain(`🧩 1 neue Zuordnungsfrage seit dem Morgen (157 offen) → ${FRISTEN_URL}`);
  });

  test('cc-Login-Ablaufwarnung nur morgens, Fehler auch abends', () => {
    expect(abendKurzZeilen(basis({ ccLogin: '⚠️ cc-Login: läuft ab in 9 Tagen (08.12.2026)' })).join('\n')).not.toContain('cc-Login');
    expect(abendKurzZeilen(basis({ ccLogin: '⚠️ cc-Login nicht abrufbar' })).join('\n')).toContain('cc-Login nicht abrufbar');
  });

  test('ohne Morgenstand: wie bisher alle Fristen', () => {
    const text = abendKurzZeilen(basis({ morgenGezeigt: null })).join('\n');
    expect(text).toContain('⚡ Jetzt handeln');
    expect(text).toContain('Steuer A');
  });

  test('morgenVon nur für denselben Briefingtag', () => {
    const st = { ...leer(), morgen: { datum: '2026-11-29', zeit: jetzt.toISOString(), handeln: ['a'], nk: 0 } };
    expect(morgenVon(st, '2026-11-29')?.handeln).toEqual(['a']);
    expect(morgenVon(st, '2026-11-30')).toBeNull();
  });
});

describe('Zuordnungsfragen „neu"', () => {
  test('zählt nur, was im letzten Briefing nicht stand', () => {
    expect(zuordnungNeu(['A', 'B', 'C'], { ...leer(), zuordnungGezeigt: ['A'] })).toBe(2);
    expect(zuordnungNeu(['A'], { ...leer(), zuordnungGezeigt: ['A'] })).toBe(0);
  });
  test('gezeigt wird fortgeschrieben (Vereinigung), nicht ersetzt', () => {
    const st = { ...leer(), zuordnungGezeigt: ['A', 'B'] };
    expect(zuordnungGezeigtNeu(st, ['B', 'C'])).toEqual(['A', 'B', 'C']);
    expect(zuordnungNeu(['A', 'C'], { ...leer(), zuordnungGezeigt: zuordnungGezeigtNeu(st, ['C']) })).toBe(0);
  });
});

describe('Gedächtnisdatei', () => {
  test('schreiben und lesen; kaputte Datei = leer', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'diaet-'));
    const datei = path.join(dir, 'telegram-diaet.json');
    const st = briefings(1, [frist('Steuer A')]);
    schreibeDiaet(st, datei);
    expect(leseDiaet(datei)).toEqual(st);
    fs.writeFileSync(datei, '{kaputt');
    expect(leseDiaet(datei)).toEqual(leer());
  });
});

describe('Bildunterschrift', () => {
  test('Dashboard-Links fallen aus dem Text (werden Knöpfe) und zählen nicht', () => {
    const html = `🧩 19 Zuordnungsfragen offen (3 neu) → ${FRISTEN_URL}`;
    const u = bildunterschrift(html);
    expect(u).toBe('🧩 19 Zuordnungsfragen offen (3 neu)');
    expect(u).not.toContain('<a ');
    expect(sichtbareLaenge(u)).toBeLessThan(sichtbareLaenge(html));
    expect(sichtbareLaenge('<b>a&amp;b</b>')).toBe(3);
    // UTF-16 wie Telegram: ein Emoji zählt 2 (Review 29.11.2026)
    expect(sichtbareLaenge('🌅')).toBe(2);
  });
  test('lange Titel unter „Jetzt handeln" gekürzt (Bildunterschrift ≤ 1024)', () => {
    const z = handelnZeile(frist('x'.repeat(150)));
    expect(z).toContain('x'.repeat(69) + '…: 9 Tg. überfällig');
  });
  test('fremde Links bleiben Text', () => {
    expect(bildunterschrift('x → https://example.org/a')).toBe('x → https://example.org/a');
  });
});

describe('Knöpfe statt Textlinks (Owner 01.12.2026)', () => {
  const D = 'https://app.bikobickel.de/dashboard/';
  const morgen = [
    '<b>☀️ Morgenbriefing Mi 02.12.</b>',
    '<b>⚡ Jetzt handeln</b>',
    `+ 3 weitere → ${D}?tab=heute`,
    `🏠 NK: 8 offen (8 überfällig) → ${D}?tab=heute`,
    `💤 5 ruhend → ${D}?tab=heute`,
    `🧩 188 Zuordnungsfragen offen → ${D}?tab=heute`,
    `🏦 3 unklare Buchungen ab 25 € (Wochencheck) → ${D}?tab=banking`,
    `❄️ Snow: Top Whistler (Travel 72) → ${D}?tab=snow`,
    '',
    `Vollansicht → ${D}`,
  ].join('\n');

  test('Aufbau: höchstens 2 Reihen à 3, Dashboard zuletzt, absolute https-Adressen', () => {
    const { html, markup } = linksAlsKnoepfe(morgen);
    const reihen = markup!.inline_keyboard;
    expect(reihen.length).toBeLessThanOrEqual(2);
    expect(reihen.every((r) => r.length <= 3)).toBe(true);
    const alle = reihen.flat();
    expect(alle.length).toBe(KNOEPFE_MAX);
    expect(alle.at(-1)).toEqual({ text: 'Dashboard', url: D });
    expect(alle.map((k) => k.text)).toEqual(['Heute', 'NK', 'Ruhend', 'Zuordnungsfragen', 'Banking', 'Dashboard']);
    expect(alle.every((k) => /^https:\/\/app\.bikobickel\.de\/dashboard\//.test(k.url))).toBe(true);
    expect(html).not.toContain('https://');
    expect(html).not.toContain('Vollansicht');
    expect(html).not.toContain('→ öffnen');
    expect(html.endsWith('\n')).toBe(false);
    expect(html).toContain('🏠 NK: 8 offen (8 überfällig)');
  });
  test('wenige Links → Snow bleibt erhalten, eine Reihe', () => {
    const { markup } = linksAlsKnoepfe(`❄️ Snow: x → ${D}?tab=snow\n\nVollansicht → ${D}`);
    expect(markup).toEqual({ inline_keyboard: [[{ text: 'Snow', url: `${D}?tab=snow` }, { text: 'Dashboard', url: D }]] });
  });
  test('ohne Dashboard-Links keine Knöpfe; Report-Verweis ist kein Text-Pfeil mehr', () => {
    expect(linksAlsKnoepfe('nur Text').markup).toBeNull();
    expect(morgen).not.toContain('Report Banking-Wochencheck');
  });
  test('Bildunterschrift eines vollen Morgenbriefings bleibt ≤ 1024', () => {
    const lang = [morgen, ...Array.from({ length: 12 }, (_, i) => `• Frist ${i}: ${'y'.repeat(60)}`)].join('\n');
    expect(sichtbareLaenge(linksAlsKnoepfe(lang).html)).toBeLessThan(sichtbareLaenge(lang));
    expect(sichtbareLaenge(linksAlsKnoepfe(morgen).html)).toBeLessThanOrEqual(CAPTION_MAX);
  });
});

describe('Tageslicht-Karte', () => {
  const astro = { sunrise: '07:53', sunset: '16:36', moonrise: '23:18', moonset: '12:45', moonIcon: '🌖', moonPhase: 'Abnehmender Mond', illumination: 60 };
  test('Kopfzeilen im Format des Dashboards', () => {
    expect(tageslichtKopf({ tag: '2026-11-30', zeit: '07:00', ort: 'Tuttlingen', astro })).toEqual([
      'Montag, 30. November 2026 — 07:00 Uhr', 'Tuttlingen', 'Sonne Aufgang 07:53 · Untergang 16:36',
      'Abnehmender Mond (60%)', 'Mond Aufgang 23:18 · Untergang 12:45',
    ]);
    expect(tageslichtKopf({ tag: '2026-11-30', zeit: '07:00', ort: 'X', astro: { ...astro, moonrise: null, moonset: null } })).toHaveLength(4);
  });
  test('Seite nutzt die Dashboard-Komponente, Daten ohne Skript-Ausbruch', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tb-'));
    fs.mkdirSync(path.join(dir, 'css')); fs.mkdirSync(path.join(dir, 'js'));
    fs.writeFileSync(path.join(dir, 'css', 'design.css'), ':root{}');
    fs.writeFileSync(path.join(dir, 'css', 'tagesuebersicht.css'), '.tb{}');
    fs.writeFileSync(path.join(dir, 'js', 'tagesuebersicht.js'), 'function heuteBriefingKopfKnoten(){}');
    const html = tageslichtHtml(['</script><script>alert(1)</script>'], 420, null, dir);
    expect(html).toContain('heuteBriefingKopfKnoten(d.kopf, d.jetztMin, null, d.zone)');
    expect(html).not.toContain('</script><script>alert(1)');
    expect(html).toContain("k.classList.add('nacht')");
  });
  test('Sonne/Mond- und Wetterzeile bei Ausfall', () => {
    expect(sonneMondZeile(null)).toBe('⚠️ Sonne/Mond nicht abrufbar');
    expect(wetterMorgenZeile(null)).toBe('⚠️ Wetter nicht abrufbar');
    expect(wetterMorgenZeile({ fruehTemp: null, fruehText: null, min: 1, max: 6, regenAb: null })).toBe('🌡 morgen 1–6°C');
  });
});

describe('Zustellung mit Bild (Attrappe)', () => {
  const bild = { kopf: ['k'], jetztMin: 420, zone: null };
  const attrappe = (o: { render?: string | null; foto?: boolean } = {}) => {
    const log = { render: 0, foto: [] as string[], knoepfe: [] as unknown[], text: [] as string[] };
    return {
      log,
      deps: {
        ziel: '/tmp/x.png',
        render: async () => { log.render++; return o.render === undefined ? '/tmp/x.png' : o.render; },
        sendeFoto: async (_png: string, u: string, k: unknown) => { log.foto.push(u); log.knoepfe.push(k); return o.foto ?? true; },
        sendeText: async (t: string) => { log.text.push(t); return true; },
      },
    };
  };

  test('Foto mit Bildunterschrift — eine Nachricht', async () => {
    const a = attrappe();
    const r = await zustellenMitBild({ text: `<b>☀️ Morgenbriefing</b>\nVollansicht → ${FRISTEN_URL}`, bild, ...a.deps });
    expect(r).toEqual({ ok: true, weg: 'foto' });
    expect(a.log.foto).toHaveLength(1);
    expect(a.log.foto[0]).not.toContain('Vollansicht');
    expect(a.log.knoepfe[0]).toEqual({ inline_keyboard: [[{ text: 'Dashboard', url: FRISTEN_URL }]] });
    expect(a.log.text).toEqual([]);
  });
  test('Rendern fällt aus → Text wie bisher, keine zweite Nachricht', async () => {
    const a = attrappe({ render: null });
    const r = await zustellenMitBild({ text: 'T', bild, ...a.deps });
    expect(r).toEqual({ ok: true, weg: 'text', grund: 'Bild nicht gerendert' });
    expect(a.log.foto).toEqual([]);
    expect(a.log.text).toEqual(['T']);
  });
  test('sendPhoto scheitert → Text', async () => {
    const a = attrappe({ foto: false });
    const r = await zustellenMitBild({ text: 'T', bild, ...a.deps });
    expect(r.weg).toBe('text');
    expect(a.log.text).toEqual(['T']);
  });
  test(`Unterschrift über ${CAPTION_MAX} Zeichen → Text ohne Rendern`, async () => {
    const a = attrappe();
    const r = await zustellenMitBild({ text: 'x'.repeat(CAPTION_MAX + 1), bild, ...a.deps });
    expect(r.weg).toBe('text');
    expect(a.log.render).toBe(0);
  });
  test('ohne Bild (z. B. Ort unbekannt) → Text', async () => {
    const a = attrappe();
    expect((await zustellenMitBild({ text: 'T', ...a.deps })).weg).toBe('text');
  });
});
