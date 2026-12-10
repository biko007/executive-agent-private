/**
 * Form der Telegram-Nachrichten. Owner-Vorgabe 14.10.2026: je Auftrag genau
 * zwei Nachrichten, klar, kurz, aus einem festen Kopfblock statt aus Prosa.
 */
import { describe, test, expect } from 'bun:test';
import {
  kopfblockLesen, kopfblockFallback, uebernahmeNachricht, ergebnisNachricht,
  statusSymbol, htmlEscape, dateiKlartext, kuerzen, ERGEBNIS_MAX,
  ergebnisKnoepfe, goBefehl, CLAUDE_URL, titelAusAuftrag, NACHLAUF,
} from '../index.js';

const KOPF = `---
titel: MG24 Pelletbestand umgebucht
status: aktion
aufgabe: Brennstoffbestand 2025 auf die hergeleiteten Werte umbuchen
ergebnis: [ "Anfangsbestand 6,60 t", "Endbestand 3,20 t", "Kosten 6.273,49 EUR" ]
aktion: "Entwurf prüfen und absenden"
tests: ok
rote_zone: nein
dauer_min: 12
---

# Irgendein Report
`;

describe('Kopfblock lesen', () => {
  test('liest alle Felder', () => {
    const k = kopfblockLesen(KOPF)!;
    expect(k.typ).toBe('ergebnis');
    expect(k.titel).toBe('MG24 Pelletbestand umgebucht');
    expect(k.status).toBe('aktion');
    expect(k.ergebnis).toEqual(['Anfangsbestand 6,60 t', 'Endbestand 3,20 t', 'Kosten 6.273,49 EUR']);
    expect(k.aktion).toBe('Entwurf prüfen und absenden');
    expect(k.tests).toBe('ok');
    expect(k.roteZone).toBe(false);
    expect(k.dauerMin).toBe(12);
  });

  test('Liste auch als Spiegelstriche', () => {
    const k = kopfblockLesen('---\ntitel: T\nergebnis:\n  - erste\n  - zweite\nstatus: ok\n---\n')!;
    expect(k.ergebnis).toEqual(['erste', 'zweite']);
  });

  test('ohne Kopfblock null', () => {
    expect(kopfblockLesen('# Report ohne Block\n\nText')).toBeNull();
    expect(kopfblockLesen('')).toBeNull();
    expect(kopfblockLesen('---\ntitel: offen')).toBeNull();   // kein Abschluss
  });

  test('unbekannter Status wird zu hinweis, nicht zu ok', () => {
    const k = kopfblockLesen('---\nstatus: quatsch\n---\n')!;
    expect(k.status).toBe('hinweis');
  });

  test('rote_zone: ja wird erkannt', () => {
    expect(kopfblockLesen('---\nrote_zone: ja\n---\n')!.roteZone).toBe(true);
    expect(kopfblockLesen('---\nrote_zone: nein\n---\n')!.roteZone).toBe(false);
  });
});

describe('Statussymbole', () => {
  test('alle fuenf', () => {
    expect(statusSymbol('ok')).toBe('✅');
    expect(statusSymbol('aktion')).toBe('👉');
    expect(statusSymbol('hinweis')).toBe('⚠️');
    expect(statusSymbol('fehler')).toBe('❌');
    expect(statusSymbol('wartet')).toBe('⏸');
  });
});

describe('Dateiname in Klartext', () => {
  test('Zeitstempel und dropbox-Praefix fallen weg', () => {
    expect(dateiKlartext('2026-10-13T12-10-20-922Z-dropbox-20261013-140920-mg24-pellet.txt'))
      .toBe('mg24-pellet.txt');
    expect(dateiKlartext('20261014-084520-mg24-pelletbestand.txt')).toBe('mg24-pelletbestand.txt');
    expect(dateiKlartext('report-mg24-w3-20261014.md')).toBe('report-mg24-w3-20261014.md');
  });
});

describe('HTML', () => {
  test('maskiert genau drei Zeichen', () => {
    expect(htmlEscape('a & b < c > d')).toBe('a &amp; b &lt; c &gt; d');
    expect(htmlEscape('6,60 t · 2.238,52 €')).toBe('6,60 t · 2.238,52 €');
  });
  test('keine Markdown-Sternchen in der Ausgabe', () => {
    const k = kopfblockLesen(KOPF)!;
    expect(ergebnisNachricht(k, 'report-x.md')).not.toContain('**');
  });
});

describe('Quelle in Quittung und Ergebnis (10.12.2026)', () => {
  test('Übernahme zeigt die Quelle', () => {
    const k = kopfblockLesen('---\ntyp: uebernahme\ntitel: T\ndatei: x.txt\nquelle: Claude-Chat nk\nzeit: "11:26"\nstatus: ok\n---\n')!;
    expect(k.quelle).toBe('Claude-Chat nk');
    expect(uebernahmeNachricht(k)).toContain('🔖 Quelle: Claude-Chat nk');
  });
  test('Ergebnis zeigt die Quelle, ohne Feld keine Zeile', () => {
    const mit = kopfblockLesen('---\ntitel: T\nstatus: ok\nquelle: Dashboard-Freigabe\n---\n')!;
    expect(ergebnisNachricht(mit, 'report-t.md')).toContain('🔖 Quelle: Dashboard-Freigabe');
    const ohne = kopfblockLesen('---\ntitel: T\nstatus: ok\n---\n')!;
    expect(ergebnisNachricht(ohne, 'report-t.md')).not.toContain('Quelle');
  });
  test('NEGATIV: HTML in der Quelle wird maskiert', () => {
    const k = kopfblockLesen('---\ntyp: uebernahme\ndatei: x.txt\nquelle: <b>x</b>\nstatus: ok\n---\n')!;
    expect(uebernahmeNachricht(k)).toContain('&lt;b&gt;x&lt;/b&gt;');
  });
});

describe('Nachricht 1: Aufgabe uebernommen', () => {
  const k = kopfblockLesen(
    '---\ntyp: uebernahme\ntitel: Pelletbestand MG24\n'
    + 'datei: 2026-10-14T09-00-00-000Z-dropbox-20261014-110000-mg24-pellet.txt\n'
    + 'zeit: "11:26"\nwarteschlange: leer\nstatus: ok\n---\n')!;

  test('vier Zeilen, Dateiname ohne Praefix, genau einmal', () => {
    const n = uebernahmeNachricht(k);
    const zeilen = n.split('\n');
    expect(zeilen).toHaveLength(4);
    expect(zeilen[0]).toBe('📥 <b>Aufgabe übernommen</b>');
    expect(zeilen[1]).toBe('Pelletbestand MG24');
    expect(zeilen[2]).toBe('📄 mg24-pellet.txt');
    expect(zeilen[3]).toBe('🕐 11:26 · Warteschlange: leer');
    expect((n.match(/mg24-pellet\.txt/g) || []).length).toBe(1);
  });

  test('kein Pfad, kein done-Hinweis, kein Nutzungsblock', () => {
    const n = uebernahmeNachricht(k);
    for (const weg of ['/home/', 'done', 'Status:', 'Nutzung', '/do ']) {
      expect(n).not.toContain(weg);
    }
  });

  test('Warteschlange mit Zahl', () => {
    const w = { ...k, warteschlange: '2 wartend' };
    expect(uebernahmeNachricht(w)).toContain('Warteschlange: 2 wartend');
  });
});

describe('Nachricht 2: Ergebnis', () => {
  test('Grundgeruest', () => {
    const n = ergebnisNachricht(kopfblockLesen(KOPF)!, 'report-mg24.md');
    expect(n).toContain('👉 <b>Ergebnis</b> · MG24 Pelletbestand umgebucht');
    expect(n).toContain('<b>Aufgabe:</b>');
    expect(n).toContain('• Anfangsbestand 6,60 t');
    expect(n).toContain('⚙️ Tests ✓ · Rote Zone: nein · 12 Min.');
  });

  test('bei Status aktion steht die Aktion direkt unter dem Titel', () => {
    const z = ergebnisNachricht(kopfblockLesen(KOPF)!, 'report-x.md').split('\n');
    expect(z[1]).toContain('<b>Ihre Aktion:</b>');
  });

  test('sonst steht die Aktion vor der Fusszeile', () => {
    const k = { ...kopfblockLesen(KOPF)!, status: 'ok' as const, aktion: 'keine' };
    const z = ergebnisNachricht(k, 'report-x.md').split('\n');
    expect(z[1]).not.toContain('Ihre Aktion');
    // Reihenfolge am Ende: … · Ihre Aktion · Fusszeile · Link · Fuellzeile
    expect(z[z.length - 1]).toBe('\u2800');
    expect(z[z.length - 2]).toBe(CLAUDE_URL);
    expect(z[z.length - 3]).toStartWith('⚙️');
    expect(z[z.length - 4]).toContain('<b>Ihre Aktion:</b> keine');
    expect(z[0]).toStartWith('✅');
  });

  test('hoechstens drei Spiegelstriche', () => {
    const k = { ...kopfblockLesen(KOPF)!, ergebnis: ['a', 'b', 'c', 'd', 'e'] };
    expect((ergebnisNachricht(k, 'x.md').match(/^• /gm) || []).length).toBe(3);
  });

  test('laenger als 800 Zeichen wird gekuerzt, der Link bleibt', () => {
    const k = { ...kopfblockLesen(KOPF)!, aufgabe: 'x'.repeat(2000) };
    const n = ergebnisNachricht(k, 'x.md');
    expect(n.length).toBeLessThanOrEqual(ERGEBNIS_MAX);
    expect(n).toContain('…');
    expect(n).toContain(`\n${CLAUDE_URL}`);
  });

  test('Tests ✗ und Rote Zone ja', () => {
    const k = { ...kopfblockLesen(KOPF)!, tests: 'fehler' as const, roteZone: true, dauerMin: null };
    const n = ergebnisNachricht(k, 'x.md');
    expect(n).toContain('⚙️ Tests ✗ · Rote Zone: ja');
    expect(n).not.toContain('Min.');
  });
});

describe('Fallback ohne Kopfblock', () => {
  test('Titel aus Dateiname, Status Hinweis', () => {
    const k = kopfblockFallback('report-mg24-w3-20261014.md');
    expect(k.titel).toBe('mg24-w3-20261014');
    expect(k.status).toBe('hinweis');
    expect(k.fehlt).toBe(true);
    const n = ergebnisNachricht(k, 'report-mg24-w3-20261014.md');
    expect(n).toStartWith('⚠️');
    expect(n).toContain('Kopfblock fehlt');
  });
});

describe('kuerzen', () => {
  test('laesst Kurzes unberuehrt', () => {
    expect(kuerzen('kurz', 10)).toBe('kurz');
  });
  test('kuerzt mit Auslassungszeichen', () => {
    expect(kuerzen('abcdefghij', 5)).toBe('abcd…');
  });
});

describe('Knoepfe unter der Ergebnisnachricht', () => {
  // Owner-Korrektur 14.10.2026: Der Link https://claude.ai/new war mit der
  // alten Go-Nachricht entfallen und wird gebraucht.
  const k = ergebnisKnoepfe('report-mg24-pelletbestand-20261014.md') as any;

  test('genau ein Knopf — der Link steht im Text', () => {
    // Als URL-Knopf fragte Telegram vor dem Oeffnen jedes Mal nach.
    expect(k.inline_keyboard).toHaveLength(1);
    expect(k.inline_keyboard[0]).toHaveLength(1);
    expect(k.inline_keyboard[0][0].text).toBe('go bikosoc kopieren');
    expect(k.inline_keyboard[0][0].copy_text.text)
      .toBe('go bikosoc report-mg24-pelletbestand-20261014.md');
  });

  test('kein URL-Knopf mehr', () => {
    const flach = JSON.stringify(k);
    expect(flach).not.toContain('url');
    expect(flach).not.toContain('claude.ai');
  });

  test('der Link steht blank als letzte Zeile, nicht als Anker', () => {
    const n = ergebnisNachricht(kopfblockLesen(KOPF)!, 'report-x.md');
    expect(n).toContain(`\n${CLAUDE_URL}`);
    expect(CLAUDE_URL).toBe('https://claude.ai/new');
    expect(n).not.toContain('<a ');   // ein Anker loest dieselbe Rueckfrage aus
  });

  /* Der Nachtrag vom 14.10.2026 verlangte den Link ausdruecklich "fuer alle
     Status". Er haengt am Nachrichtenaufbau und nicht am Status, aber genau das
     soll gepruefte Zusage sein und nicht Annahme: Wer spaeter einen Status
     gesondert behandelt, faellt hier auf. */
  test('der Link steht in allen fuenf Statusfaellen', () => {
    for (const status of ['ok', 'aktion', 'hinweis', 'fehler', 'wartet'] as const) {
      const n = ergebnisNachricht({ ...kopfblockLesen(KOPF)!, status }, 'report-x.md');
      const z = n.split('\n');
      expect(z[z.length - 2], status).toBe(CLAUDE_URL);
      expect(z[z.length - 1], status).toBe('\u2800');
      expect(z[0], status).toStartWith(statusSymbol(status));
    }
  });

  test('der Link bleibt auch bei langem Text erhalten', () => {
    const lang = { ...kopfblockLesen(KOPF)!, aufgabe: 'x'.repeat(3000) };
    const n = ergebnisNachricht(lang, 'report-x.md');
    expect(n).toContain(`\n${CLAUDE_URL}`);
    expect(n.length).toBeLessThanOrEqual(ERGEBNIS_MAX);
  });

  test('Pfad wird auf den Dateinamen reduziert', () => {
    expect(goBefehl('/home/biko/bikosoc-spec/report-x.md')).toBe('go bikosoc report-x.md');
    expect(goBefehl('')).toBe('go bikosoc');
  });
});

describe('Maskierte Anfuehrungszeichen im Kopfblock', () => {
  // Aufgefallen an der eigenen Testnachricht vom 14.10.2026: Rueckstriche
  // standen sichtbar in der Telegram-Nachricht.
  test('im Listeneintrag', () => {
    const k = kopfblockLesen(
      '---\nstatus: ok\nergebnis: [ "Knopf \\"claude.ai\\" neben dem Kopierknopf", "zweiter" ]\n---\n')!;
    expect(k.ergebnis).toEqual(['Knopf "claude.ai" neben dem Kopierknopf', 'zweiter']);
    expect(k.ergebnis[0]).not.toContain('\\');
  });

  test('im einfachen Feld', () => {
    const k = kopfblockLesen('---\nstatus: ok\naktion: "Datei \\"x.md\\" prüfen"\n---\n')!;
    expect(k.aktion).toBe('Datei "x.md" prüfen');
  });

  test('ein Komma im Eintrag trennt nicht', () => {
    const k = kopfblockLesen('---\nstatus: ok\nergebnis: [ "a, b und c", "zwei" ]\n---\n')!;
    expect(k.ergebnis).toEqual(['a, b und c', 'zwei']);
  });
});

describe('Titel aus dem Auftragstext', () => {
  // Owner 14.10.2026: Titel und Dateizeile waren fast immer identisch, weil der
  // Titel aus dem Dateinamen kam.
  const faelle: [string, string | null][] = [
    ['Auftrag (Owner-Freigabe 14.10.2026 11:39, "testen"): Telegram-Nachrichten der '
     + 'Report-/Inbox-Pipeline (Gruppe bikosoc-dev) neu gestalten. Ziel: je Auftrag zwei.',
     'Telegram-Nachrichten der Report-/Inbox-Pipeline neu gestalten'],
    ['Nachtrag zu telegram-design-20261014 (Owner 14.10.2026 11:52: Design gut, eine Korrektur):',
     'Nachtrag · Design gut, eine Korrektur'],
    ['Folgeauftrag zu report-x.md — Owner-Entscheidung 14.10.2026, 09:40: § 9a jetzt umsetzen.',
     'Folgeauftrag · § 9a jetzt umsetzen'],
    ['STOPP zu mail-entwurf-20261014: Entwurf NICHT im Postfach anlegen bzw., falls schon '
     + 'angelegt, unverändert lassen.',
     'Stopp · Entwurf NICHT im Postfach anlegen'],
    ['AUFTRAG cc bikosoc: Casameta-Portal-Agent (Playwright) — Infrastruktur + Pilot MG24',
     'Casameta-Portal-Agent'],
    // Nur ein Verweis, keine Sache: kein Titel, die Dateizeile genuegt.
    ['Folgeauftrag zu report-mg24-pelletbestand-20261014.md (nach Abschluss ausführen)', null],
    // Nur eine Verwaltungsangabe: ebenfalls kein Titel.
    ['Folgeauftrag zu report-x.md — Owner-Freigabe 14.10.2026 ("go bikosoc" auf den Report)', null],
    // Nur der Auftragsname: steht schon in der Dateizeile.
    ['Auftrag: n24-weishaupt-wp-zuordnung-20261013', null],
    ['', null],
  ];
  for (const [eingabe, erwartet] of faelle) {
    test(`"${eingabe.slice(0, 48)}…"`, () => {
      expect(titelAusAuftrag(eingabe)).toBe(erwartet as any);
    });
  }

  test('Uhrzeiten zerschneiden den Titel nicht', () => {
    // Erste Fassung lieferte hier "52: Design gut".
    const t = titelAusAuftrag('Nachtrag zu x-20261014 (Owner 14.10.2026 11:52: Design gut):');
    expect(t).not.toContain('52');
    expect(t).toBe('Nachtrag · Design gut');
  });
});

describe('Keine Dublette zwischen Titel und Dateizeile', () => {
  const bauen = (titel: string, datei: string) => kopfblockLesen(
    ['---', 'typ: uebernahme', `titel: ${titel}`, 'status: ok',
     `datei: ${datei}`, 'zeit: "11:45"', 'warteschlange: leer', '---', ''].join('\n'))!;

  test('Titel gleich Dateiname — Titelzeile entfaellt', () => {
    const z = uebernahmeNachricht(bauen('mg24-pellet-20261014', 'mg24-pellet-20261014.txt')).split('\n');
    expect(z).toHaveLength(3);
    expect(z[1]).toBe('📄 mg24-pellet-20261014.txt');
  });

  test('Titel sagt mehr — beide Zeilen', () => {
    const z = uebernahmeNachricht(bauen('§ 9a jetzt umsetzen', 'mg24-w3-9a-20261014.txt')).split('\n');
    expect(z).toHaveLength(4);
    expect(z[1]).toBe('§ 9a jetzt umsetzen');
    expect(z[2]).toBe('📄 mg24-w3-9a-20261014.txt');
  });

  test('ohne Titel nur die Dateizeile', () => {
    const z = uebernahmeNachricht(bauen('', 'mg24-pellet-20261014.txt')).split('\n');
    expect(z).toHaveLength(3);
  });
});

describe('Leerzeile unter dem Link', () => {
  // Owner 14.10.2026. Eine echte Leerzeile schneidet Telegram am Ende weg;
  // U+2800 ist kein Whitespace und bleibt stehen.
  test('die Nachricht endet mit der unsichtbaren Fuellzeile', () => {
    const n = ergebnisNachricht(kopfblockLesen(KOPF)!, 'report-x.md');
    expect(n).toEndWith(NACHLAUF);
    expect(NACHLAUF).toBe('\n\u2800');
    expect(n.split('\n').pop()).toBe('\u2800');
  });

  test('U+2800 ist kein Whitespace — sonst wuerde es getrimmt', () => {
    expect('\u2800'.trim()).toBe('\u2800');
    expect('\u2800'.trim().length).toBe(1);
  });

  test('der Link steht in der vorletzten Zeile', () => {
    const z = ergebnisNachricht(kopfblockLesen(KOPF)!, 'report-x.md').split('\n');
    expect(z[z.length - 2]).toBe(CLAUDE_URL);
  });

  test('auch bei gekuerzter Nachricht bleibt alles stehen', () => {
    const lang = { ...kopfblockLesen(KOPF)!, aufgabe: 'x'.repeat(3000) };
    const n = ergebnisNachricht(lang, 'report-x.md');
    expect(n.length).toBeLessThanOrEqual(ERGEBNIS_MAX);
    expect(n).toEndWith(NACHLAUF);
    expect(n.split('\n').slice(-2)[0]).toBe(CLAUDE_URL);
  });
});

describe('Kopfblock steht in Zeile 1', () => {
  // Nachzug 14.10.2026: Der Dropbox-Upload stellte einen "## DIGEST"-Block
  // voran. Dadurch begann die Datei nicht mehr mit dem Kopfblock, und der
  // Leser fand ihn nicht — er verlangt "---" in der ERSTEN Zeile.
  test('gelesen, wenn --- die erste Zeile ist', () => {
    const k = kopfblockLesen('---\ntitel: T\nstatus: ok\n---\n\n# Report\n')!;
    expect(k).not.toBeNull();
    expect(k.titel).toBe('T');
  });

  test('NICHT gelesen, wenn etwas davor steht — genau der Fehlerfall', () => {
    const mitDigest = ['## DIGEST', '**Modus:** AUTO', '', '---', '',
      '---', 'titel: T', 'status: ok', '---', '', '# Report'].join('\n');
    expect(kopfblockLesen(mitDigest)).toBeNull();
  });

  test('auch eine Leerzeile davor verhindert das Lesen', () => {
    expect(kopfblockLesen('\n---\ntitel: T\nstatus: ok\n---\n')).toBeNull();
  });

  test('ohne Kopfblock greift der Fallback und der Report wird angehaengt', () => {
    const name = 'report-ohne-kopf-20261014.md';
    expect(kopfblockLesen('# Nur Prosa\n\nText')).toBeNull();
    const k = kopfblockFallback(name);
    expect(k.fehlt).toBe(true);
    expect(k.status).toBe('hinweis');
    const n = ergebnisNachricht(k, name);
    expect(n).toStartWith('⚠️');
    expect(n).toContain('Kopfblock fehlt');
    expect(n).toContain('Report im Anhang lesen');
  });

  test('ein Report mit Kopfblock enthaelt keinen DIGEST-Block mehr', () => {
    // Die Regel: der Report beginnt mit dem Kopfblock, sonst nichts davor.
    const roh = '---\ntitel: T\nstatus: ok\n---\n\n# Report\n\nText\n';
    expect(roh.startsWith('---')).toBe(true);
    expect(roh).not.toContain('## DIGEST');
  });
});

/* ── Vorschlag 4b (07.11.2026): Kopfzeile betreff: bei „Entwurf … senden“ ── */
import { betreffFehlt, kopfblockLesen as kopfLesen4b, ergebnisNachricht as nachricht4b } from '../index.js';

describe('4b: betreff-Pflicht im Kopfblock', () => {
  const kopf = (zusatz: string) => kopfLesen4b(`---\ntitel: T\nstatus: aktion\naufgabe: a\nergebnis: [ "x" ]\naktion: "Entwurf in Outlook prüfen und senden."\n${zusatz}tests: n/a\nrote_zone: nein\ndauer_min: 3\n---\n# T`)!;
  test('fehlender Betreff → Warnzeile, Nachricht bleibt', () => {
    const k = kopf('');
    expect(betreffFehlt(k)).toBe(true);
    expect(nachricht4b(k, 'report-x.md')).toContain('Kopfzeile „betreff:“ fehlt');
  });
  test('mit Betreff → keine Warnung', () => {
    const k = kopf('betreff: "RE: Einspruch"\n');
    expect(k.betreff).toBe('RE: Einspruch');
    expect(betreffFehlt(k)).toBe(false);
    expect(nachricht4b(k, 'report-x.md')).not.toContain('betreff:');
  });
  test('andere Aktion → keine Warnung', () => {
    const k = { ...kopf(''), aktion: 'keine' };
    expect(betreffFehlt(k)).toBe(false);
  });
});
