/**
 * briefing/tageslicht-bild — die Dashboard-Karte „Tageslicht" (Tagesbogen mit
 * Sonne und Mond, Reiter Heute) als PNG für Morgen- und Abendbriefing.
 *
 * ANLASS (Owner-Freigabe „Telegram-Diät" 29.11.2026 22:05): Die Karte gefällt
 * dem Owner ausdrücklich; sie kommt jetzt als Telegram-Foto, der Briefingtext
 * als Bildunterschrift — eine Nachricht, nicht zwei. Abends die Karte des
 * Folgetags.
 *
 * GLEICHE KOMPONENTE: Gerendert wird nicht nachgebaut, sondern mit dem Code
 * des Dashboards (executive-dashboard/public/js/tagesuebersicht.js,
 * `heuteBriefingKopfKnoten`) und dessen Stylesheets, headless in Chromium
 * (Playwright, wie beim PDF-Druck). Die Eingabe sind dieselben Kopfzeilen, die
 * das Dashboard aus dem Morgenbriefing liest (Datum, Ort, Sonne, Mondphase,
 * Mond) — keine zusätzliche Datenquelle, keine zusätzliche API.
 *
 * Dunkles Design: Die Karte trägt immer die Nachtfarben des Dashboards
 * (`.tb.nacht`), auch wenn die Sonne zur Zustellzeit schon steht.
 *
 * Fällt das Rendern aus, liefert `rendereTageslicht` null; der Aufrufer
 * sendet dann den Text wie bisher — ohne Fehlermeldung an den Owner.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { AstroDaten, OrtsZeitzone } from './ortszeit.js';
import { linksAlsKnoepfe, sichtbareLaenge, CAPTION_MAX, type KnopfMarkup } from './kurz.js';

/** Dashboard-Quellen (Geschwister-Repo im Workspace). */
export const DASHBOARD_PUBLIC = path.join(os.homedir(), '.openclaw', 'workspace', '.openclaw', 'extensions', 'executive-dashboard', 'public');
/** Bildgröße: 600 × 450 CSS-Pixel bei Faktor 2 = 1200 × 900. */
export const BILD_BREITE = 600;
export const BILD_HOEHE = 450;
const RENDER_ZEITLIMIT_MS = 20_000;

/**
 * Kopfzeilen im Format, das das Dashboard aus dem Morgenbriefing gliedert
 * (heuteBriefingGliedern → g.kopf): erste Zeile Datum und Zustellzeit, dann
 * Ort, Sonne, Mondphase, Mondzeiten. Ohne Mondzeiten entfällt die Mondzeile
 * (die Karte nimmt sonst „Mond nicht sichtbar" nicht an).
 */
export function tageslichtKopf(p: { tag: string; zeit: string; ort: string; astro: AstroDaten }): string[] {
  const datum = new Intl.DateTimeFormat('de-DE', { timeZone: 'UTC', weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' })
    .format(new Date(`${p.tag}T12:00:00Z`));
  const kopf = [
    `${datum} — ${p.zeit} Uhr`,
    p.ort,
    `Sonne Aufgang ${p.astro.sunrise} · Untergang ${p.astro.sunset}`,
    `${p.astro.moonPhase} (${p.astro.illumination}%)`,
  ];
  const mond = [p.astro.moonrise ? `Aufgang ${p.astro.moonrise}` : '', p.astro.moonset ? `Untergang ${p.astro.moonset}` : ''].filter(Boolean);
  if (mond.length) kopf.push(`Mond ${mond.join(' · ')}`);
  return kopf;
}

const htmlSicher = (s: string) => s.replace(/<\/(script|style)/gi, '<\\/$1');

/**
 * Seite für den Druck: Stylesheets und Skript des Dashboards inline, dann
 * genau die Karte. `jetztMin` = Minuten seit Mitternacht Ortszeit (Stand der
 * Sonne/des Monds auf der Bahn).
 */
export function tageslichtHtml(kopf: string[], jetztMin: number, zone: OrtsZeitzone | null, dir = DASHBOARD_PUBLIC): string {
  const css = ['css/design.css', 'css/tagesuebersicht.css'].map((f) => fs.readFileSync(path.join(dir, f), 'utf-8')).join('\n');
  const js = fs.readFileSync(path.join(dir, 'js', 'tagesuebersicht.js'), 'utf-8');
  const daten = JSON.stringify({ kopf, jetztMin, zone }).replace(/</g, '\\u003c');
  return `<!doctype html><html lang="de"><head><meta charset="utf-8">
<style>${htmlSicher(css)}
html,body{margin:0;background:var(--night-bottom,#0F1A2E);}
body{width:${BILD_BREITE}px;height:${BILD_HOEHE}px;display:flex;align-items:center;justify-content:center;box-sizing:border-box;padding:18px;}
#karte{width:100%;}
#karte .tb{margin:0;grid-template-columns:1fr;}
*,*::before,*::after{transition:none!important;animation:none!important;}
</style></head><body><div id="karte"></div>
<script>${htmlSicher(js)}</script>
<script>
(function () {
  var d = ${daten};
  var k = heuteBriefingKopfKnoten(d.kopf, d.jetztMin, null, d.zone);
  if (!k.classList.contains('tb')) { document.title = 'fehler'; return; }
  /* Dunkles Design wie die Nachtansicht im Dashboard (Owner-Vorgabe). */
  k.classList.add('nacht');
  var sterne = k.querySelector('.tb-sterne'); if (sterne) sterne.style.display = '';
  document.getElementById('karte').appendChild(k);
  requestAnimationFrame(function () { requestAnimationFrame(function () { document.title = 'fertig'; }); });
})();
</script></body></html>`;
}

/** Ortszeit als Minuten seit Mitternacht für eine Uhrzeit „HH:MM". */
export function minutenVonUhrzeit(hhmm: string): number {
  const m = /^(\d{1,2}):(\d{2})$/.exec(hhmm);
  return m ? Number(m[1]) * 60 + Number(m[2]) : 7 * 60;
}

/** PNG-Datei der Karte, oder null bei jedem Fehler (Aufrufer fällt auf Text zurück). */
export async function rendereTageslicht(p: {
  kopf: string[]; jetztMin: number; zone: OrtsZeitzone | null; ziel: string; dir?: string;
  log?: (t: string) => void;
}): Promise<string | null> {
  /* Zeitlimit über die eigenen Timeouts von Playwright statt Promise.race: so bleibt kein
     Browser verwaist und keine Ablehnung unbehandelt (Review 29.11.2026). */
  let browser: any = null;
  try {
    const html = tageslichtHtml(p.kopf, p.jetztMin, p.zone, p.dir);
    const { chromium } = await import('playwright');
    browser = await chromium.launch({ headless: true, timeout: RENDER_ZEITLIMIT_MS });
    const seite = await browser.newPage({ viewport: { width: BILD_BREITE, height: BILD_HOEHE }, deviceScaleFactor: 2 });
    seite.setDefaultTimeout(RENDER_ZEITLIMIT_MS);
    await seite.setContent(html, { waitUntil: 'load' });
    await seite.waitForFunction(() => document.title === 'fertig' || document.title === 'fehler', null, { timeout: 10_000 });
    if (await seite.title() !== 'fertig') throw new Error('Karte nicht darstellbar (Kopfzeilen)');
    fs.mkdirSync(path.dirname(p.ziel), { recursive: true });
    await seite.screenshot({ path: p.ziel, type: 'png' });
    return p.ziel;
  } catch (e: any) {
    p.log?.(`[briefing] Tageslicht-Bild nicht gerendert: ${String(e?.message || e).slice(0, 160)}`);
    return null;
  } finally {
    if (browser) await browser.close().catch(() => {});
  }
}

/**
 * Zustellung eines Briefings (Telegram-Diät 29.11.2026): Karte als Foto mit
 * dem Briefing als Bildunterschrift — eine Nachricht. Rückfall auf Text ohne
 * Owner-Alarm, wenn kein Bild vorgesehen ist, die Unterschrift über 1024
 * sichtbare Zeichen hätte, das Rendern scheitert oder sendPhoto scheitert.
 * Die Telegram-Aufrufe kommen von außen (im Test eine Attrappe).
 */
export async function zustellenMitBild(p: {
  text: string;
  bild?: { kopf: string[]; jetztMin: number; zone: OrtsZeitzone | null };
  ziel: string;
  render: (a: { kopf: string[]; jetztMin: number; zone: OrtsZeitzone | null; ziel: string }) => Promise<string | null>;
  /** Foto mit Unterschrift; Dashboard-Links kommen als Inline-Knöpfe (Owner 01.12.2026). */
  sendeFoto: (png: string, unterschriftHtml: string, knoepfe: KnopfMarkup | null) => Promise<boolean>;
  sendeText: (html: string) => Promise<boolean>;
  log?: (t: string) => void;
}): Promise<{ ok: boolean; weg: 'foto' | 'text'; grund?: string }> {
  let grund: string | undefined;
  if (p.bild) {
    const { html: unterschrift, markup } = linksAlsKnoepfe(p.text);
    const laenge = sichtbareLaenge(unterschrift);
    if (laenge > CAPTION_MAX) grund = `Text ${laenge} Zeichen > ${CAPTION_MAX}`;
    else {
      const png = await p.render({ ...p.bild, ziel: p.ziel }).catch(() => null);
      if (!png) grund = 'Bild nicht gerendert';
      else if (await p.sendeFoto(png, unterschrift, markup).catch(() => false)) return { ok: true, weg: 'foto' };
      else grund = 'Foto nicht zugestellt';
    }
    p.log?.(`[briefing] ohne Bild: ${grund}`);
  }
  return { ok: await p.sendeText(p.text), weg: 'text', ...(grund ? { grund } : {}) };
}
