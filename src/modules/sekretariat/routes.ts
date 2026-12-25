/**
 * sekretariat/routes — Kern-Routen für den Dashboard-Reiter „Sekretariat“.
 *
 * Auth: Bearer CORE_SERVICE_TOKEN wie alle Core-Modulrouten. Das Dashboard
 * ruft über proxyToCore hinter seiner Sitzungsprüfung (Änderungen zusätzlich
 * hinter CSRF) und setzt X-Actor und X-Dashboard-Session-ID; nur damit lässt
 * sich eine Freigabe-Kennung einlösen (Sitzung und Akteur müssen passen).
 *
 *   GET  /api/sekretariat/vorgaenge?ansicht=&objekt=&mandant=&vorschlag=&frist_bis=&wartetage=&q=&sortierung=alt|neu
 *   GET  /api/sekretariat/vorgaenge/<kurz|kennung>
 *   POST /api/sekretariat/vorgaenge/<k>/ereignis              { art, text?, datum? }
 *   POST /api/sekretariat/vorgaenge/<k>/buchung-bestaetigen   Buchungsvorschlag der Belegautomatik buchen (Variante A, 14.12.2026)
 *   POST /api/sekretariat/vorgaenge/<k>/schritte/<id>/vorschau
 *   POST /api/sekretariat/vorgaenge/<k>/schritte/<id>/freigeben  Header X-Approval-Token, Body aus der Vorschau
 *   POST /api/sekretariat/vorgaenge/<k>/schritte/<id>/ablehnen   { grund }
 *   GET  /api/sekretariat/hans-dampf-kosten                      Kosten Hans Dampf: heute, 7 und 30 Tage, je Abrechnung (15.12.2026)
 *   POST /api/sekretariat/hans-dampf                             { text } Feld „Hans Dampf“ → Prompt-Inbox, QUELLE: Dashboard-Owner (13.12.2026)
 *   POST /api/sekretariat/vorgaenge/<k>/delegieren               { an: doris|matthias|thomas|null, benachrichtigen? }
 *   GET  /api/sekretariat/zahlungen                             Zahlungslauf: überweisen, abgebucht, Eingang, unklar, Konten
 *   GET  /api/sekretariat/bewegungen                            Bewegungen > 100 € ohne Vorgang (Punkt 2, 10.12.2026)
 *   GET  /api/sekretariat/nicht-zugeordnet                      Dateien, Rechnungsmails, gesendete Mails ohne Vorgang, 7 Tage (17.12.2026)
 *   GET  /api/sekretariat/nicht-zugeordnet/entschieden          „unwichtig“/„später“ der letzten 30 Tage (auffindbar, zurücknehmbar)
 *   GET  /api/sekretariat/nicht-zugeordnet/<element>/vorschlag  drei passende Vorgänge (Treffergrund), KI-Vorschlag, Vorbelegung „Neuer Vorgang“
 *   GET  /api/sekretariat/vorgang-suche?q=&familie=1            Suchfeld „Zu Vorgang …“ über alle Vorgänge inkl. ruhend/erledigt
 *   POST /api/sekretariat/nicht-zugeordnet/<element>/entscheiden  { art: vorgang|neu|unwichtig|spaeter, … } direkt wirksam (Owner 17.12.2026 23:27)
 *   POST /api/sekretariat/nicht-zugeordnet/<element>/zuruecknehmen  „unwichtig“/„später“ zurücknehmen
 *   GET  /api/sekretariat/stichprobe                            Stichprobe stiller Ablagen mit KI-Zweitprüfung, jüngste Woche zuerst (KI-first 17.12.2026)
 *   POST /api/sekretariat/stichprobe/<element>/urteil           { urteil: richtig|wichtig } Owner-Knopf, Lernschleife; „wichtig“ → Nicht zugeordnet (21.12.2026)
 *   POST /api/sekretariat/bewegungen/:id/zuordnen               { vorgang } oder { grund } = ohne Vorgang
 *   GET  /api/sekretariat/privatausgaben[?jahr=JJJJ]             Privatausgaben je Kategorie/Monat, Burn Rate (11.12.2026)
 *   POST /api/sekretariat/privatausgaben/regel                   { haendler, kategorie } Owner-Korrektur der Händlerregel
 *   GET  /api/sekretariat/elemente/<id>/original                 Mailtext + Anhänge bzw. Dateiangabe (nur lesend)
 *   GET  /api/sekretariat/elemente/<id>/datei[?anhang=n]          Datei bzw. Anhang n als Bytes
 *
 * Logik in akte.ts — dieselben Funktionen nutzt später das Sprachgespräch.
 */
import type { IncomingMessage, ServerResponse } from 'node:http';
import { ANSICHTEN, AkteFehler, liste, detail, ereignis, vorschau, freigeben, ablehnen, standardUmgebung, type Ansicht } from './akte.js';
import { aktiverSpeicher } from './speicher.js';
import { aktualisieren, laufStatus } from './aktualisieren.js';
import { objektNachziehen } from './einzelpruefung.js';
import { BezugFehler, bezugListe, bezugZuordnen, bezugEntfernen, bezugUmbenennen, bezugZusammenfuehren } from './bezug.js';
import { chronik, chronikMarkdown } from './chronik.js';
import { abschlussSetzen } from './abschluss.js';
import { autoBuchungen, rueckgaengig, vorschlagBuchen, autoSchluesse } from './belegautomatik.js';
import { zahlungsliste } from './zahlungslauf.js';
import { nichtZugeordnet } from './nicht-zugeordnet.js';
import { ladeStichproben } from './stichprobe.js';
import { zuordnungsVorschlag, vorgangSuche, elementEntscheiden, entscheidungZuruecknehmen, entschiedeneListe, stichprobeEntscheiden, keinSpam } from './zuordnen.js';
import { spamListeAnsicht } from './spam.js';
import { bewegungenOhneVorgang, bewegungZuordnen, vorschlagEntscheiden } from './bewegungen.js';
import { privatausgaben, regelSetzen } from './privatausgaben.js';
import { originalAnsicht, originalDatei, quelleVonPostfach, elementBekannt } from './original.js';
import { ladeOffeneEigene } from './gesendet.js';
import { delegieren, DELEGATION_SCHLUESSEL } from './delegation.js';
import { hansDampfAuftrag } from './hans-dampf.js';
import { log as auditLog } from '../../shared/audit/index.js';
import { rueckmeldungen, graphEntwurfSuche } from './rueckmeldung.js';
import { graphGet } from '../../shared/m365/index.js';
import os from 'node:os';
import path from 'node:path';
import { query } from '../../shared/db/index.js';

/* Rückmeldung auch beim Öffnen der Liste, höchstens alle 2 Minuten — so sieht der
   Owner ein fertiges Ergebnis, ohne auf den Stundenlauf zu warten. */
const RUECKMELDUNG_ABSTAND_MS = 120_000;
let letzteRueckmeldung = 0;
async function rueckmeldungAnstossen(zustand: string, log: (m: string) => void): Promise<void> {
  if (Date.now() - letzteRueckmeldung < RUECKMELDUNG_ABSTAND_MS) return;
  letzteRueckmeldung = Date.now();
  const env = (k: string) => process.env[k] ?? '';
  const graph = env('M365_TENANT_ID') && env('M365_CLIENT_ID') && env('M365_CLIENT_SECRET')
    ? graphEntwurfSuche((u) => graphGet(env('M365_TENANT_ID'), env('M365_CLIENT_ID'), env('M365_CLIENT_SECRET'), u)) : null;
  try {
    await rueckmeldungen({ specDir: path.join(os.homedir(), 'bikosoc-spec'), zustand, entwurfSuche: graph, log });
  } catch (e: any) { log(`[sekretariat] Rückmeldung: ${String(e?.message ?? e).slice(0, 200)}`); }
}

function json(res: ServerResponse, status: number, data: unknown) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(data));
}

async function leseKoerper(req: IncomingMessage, max = 20_000): Promise<any> {
  const teile: Buffer[] = [];
  let laenge = 0;
  for await (const c of req) {
    laenge += (c as Buffer).length;
    if (laenge > max) throw new AkteFehler(413, 'ZU_GROSS', 'Anfrage zu groß');
    teile.push(c as Buffer);
  }
  try { return JSON.parse(Buffer.concat(teile).toString('utf-8') || '{}'); } catch { throw new AkteFehler(400, 'JSON_UNGUELTIG', 'Kein gültiges JSON'); }
}

const SCHLUESSEL = '([A-Za-z0-9ÄÖÜäöüß_.-]{2,80})';
/** Bezug-Kennung art:schluessel (bezug.ts bezugId). */
const BEZUG = '([a-z]{4,10}:[a-z0-9-]{1,60})';

export function registerSekretariatHttpRoutes(api: any) {
  const coreServiceToken = process.env.CORE_SERVICE_TOKEN || '';

  api.registerHttpRoute({
    path: '/api/sekretariat',
    auth: 'plugin',
    match: 'prefix',
    handler: async (req: IncomingMessage, res: ServerResponse): Promise<boolean> => {
      const authHeader = req.headers?.authorization || '';
      if (!coreServiceToken || authHeader !== `Bearer ${coreServiceToken}`) { json(res, 401, { error: 'Unauthorized' }); return true; }
      const url = new URL(req.url ?? '/', 'http://localhost');
      const pfad = decodeURIComponent(url.pathname.replace(/\/+$/, ''));
      const methode = (req.method || 'GET').toUpperCase();
      const actor = (req.headers['x-actor'] as string) || '';
      const sessionId = (req.headers['x-dashboard-session-id'] as string) || '';
      const u = standardUmgebung();
      try {
        /* Vor der Übernahme gibt es keine Akte in der Datenbank — klar sagen statt leerer Liste. */
        if ((await aktiverSpeicher()) !== 'db') { json(res, 503, { error: 'Akte nicht verfügbar (Übernahme ausstehend oder Speicher=json)', code: 'AKTE_FEHLT' }); return true; }

        if (methode === 'GET' && pfad === '/api/sekretariat/vorgaenge') {
          await rueckmeldungAnstossen(u.zustand, (m) => api.logger?.info?.(m));
          const q = url.searchParams;
          const ansicht = (ANSICHTEN as readonly string[]).includes(q.get('ansicht') ?? '') ? q.get('ansicht') as Ansicht : 'fuer-sie';
          json(res, 200, await liste({
            ansicht, objekt: q.get('objekt') || undefined, mandant: q.get('mandant') || undefined, vorschlag: q.get('vorschlag') || undefined,
            fristBis: /^\d{4}-\d{2}-\d{2}$/.test(q.get('frist_bis') ?? '') ? q.get('frist_bis')! : undefined,
            minWartetage: Number(q.get('wartetage')) || undefined, suche: q.get('q')?.slice(0, 80) || undefined,
            delegiert: ['alle', 'keine', ...DELEGATION_SCHLUESSEL].includes(q.get('delegiert') ?? '') ? q.get('delegiert')! : undefined,
            sortierung: q.get('sortierung') === 'alt' || q.get('sortierung') === 'neu' ? q.get('sortierung') as 'alt' | 'neu' : undefined,
          }));
          return true;
        }
        /* Knopf „Aktualisieren“ (Owner 03.12.2026): Status des Stundenlaufs lesen. */
        if (methode === 'GET' && pfad === '/api/sekretariat/aktualisieren') { json(res, 200, await laufStatus()); return true; }
        /* Gedächtnis (Owner 03.12.2026): Akten je Bezug. */
        if (methode === 'GET' && pfad === '/api/sekretariat/bezuege') { json(res, 200, { bezuege: await bezugListe(url.searchParams.get('q')?.slice(0, 80)) }); return true; }
        const bm = pfad.match(new RegExp(`^/api/sekretariat/bezuege/${BEZUG}$`));
        if (methode === 'GET' && bm) {
          const c = await chronik(bm[1]);
          if (!c) { json(res, 404, { error: 'Bezug unbekannt' }); return true; }
          if (url.searchParams.get('format') === 'md') {
            res.writeHead(200, { 'Content-Type': 'text/markdown; charset=utf-8', 'Cache-Control': 'no-store',
              'Content-Disposition': `attachment; filename="akte-${bm[1].replace(':', '-')}.md"` });
            res.end(chronikMarkdown(c));
            return true;
          }
          json(res, 200, c);
          return true;
        }
        /* Original eines Elements öffnen (Owner 03.12.2026) — nur lesend aus der Quelle. */
        const om = pfad.match(/^\/api\/sekretariat\/elemente\/([md]-[0-9a-f]{6,16})\/(original|datei)$/);
        if (methode === 'GET' && om) {
          /* Gesendete Owner-Mails in „Nicht zugeordnet“ haben kein Element, nur einen Eintrag in gesendet-offen.json
             (Owner 25.12.2026, Mail-Vorschau): dann dieser Eintrag als Mail-Element, sonst wie bisher. */
          const g = ladeOffeneEigene(u.zustand).find((x) => x.element === om[1]);
          const q = g ? quelleVonPostfach(g.postfach) : null;
          const quelle: any = g && q && !(await elementBekannt(om[1])) ? { kennung: g.element, typ: 'mail', quelle: q, datum: g.zeit, titel: g.betreff,
            von: g.postfach, messageId: g.mailId } : om[1];
          if (om[2] === 'original') { json(res, 200, await originalAnsicht(quelle)); return true; }
          const d = await originalDatei(quelle, Number(url.searchParams.get('anhang')) || undefined);
          /* Dateiname nach RFC 5987; Fremdinhalt nie als HTML ausliefern. */
          const typ = /html|javascript|xml/i.test(d.typ) ? 'application/octet-stream' : d.typ;
          res.writeHead(200, { 'Content-Type': typ, 'Content-Length': String(d.inhalt.length), 'Cache-Control': 'no-store',
            'X-Content-Type-Options': 'nosniff', 'Content-Security-Policy': 'sandbox',
            'Content-Disposition': `inline; filename*=UTF-8''${encodeURIComponent(d.name)}` });
          res.end(d.inhalt);
          return true;
        }
        /* Belegautomatik (Owner-Plan 07.12.2026): automatisch gebuchte Rechnungen der letzten 60 Tage. */
        if (methode === 'GET' && pfad === '/api/sekretariat/buchungen-auto') { json(res, 200, { buchungen: await autoBuchungen(60), schluesse: await autoSchluesse(60) }); return true; }
        /* Hans Dampf (Bauauftrag 15.12.2026, Punkt 9): Kosten je Tag, selbst gerechnet (hd_kosten), nur lesend. */
        if (methode === 'GET' && pfad === '/api/sekretariat/hans-dampf-kosten') { json(res, 200, await hansDampfKosten()); return true; }
        /* Zahlungslauf (Owner 09.12.2026): zu leistende Zahlungen, nur lesend. */
        if (methode === 'GET' && pfad === '/api/sekretariat/zahlungen') { json(res, 200, await zahlungsliste()); return true; }
        /* Punkt 2 (Owner 10.12.2026): Bewegungen > 100 € der letzten 30 Tage ohne Vorgang. */
        if (methode === 'GET' && pfad === '/api/sekretariat/nicht-zugeordnet') { json(res, 200, { eintraege: await nichtZugeordnet(u.zustand) }); return true; }
        /* Owner-Knöpfe „Nicht zugeordnet“ (Owner-Freigabe 17.12.2026 23:27): lesende Teile. */
        if (methode === 'GET' && pfad === '/api/sekretariat/nicht-zugeordnet/entschieden') { json(res, 200, await entschiedeneListe()); return true; }
        /* Spam (Owner 22.12.2026 16:56): Spam-Liste mit Abmeldeergebnis, Spam-Ordner und „ignoriert Abmeldung“. */
        if (methode === 'GET' && pfad === '/api/sekretariat/spam') { json(res, 200, spamListeAnsicht(u.zustand)); return true; }
        if (methode === 'GET' && pfad === '/api/sekretariat/vorgang-suche') {
          json(res, 200, await vorgangSuche(url.searchParams.get('q') ?? '', { familie: url.searchParams.get('familie') === '1' })); return true;
        }
        const nzv = pfad.match(/^\/api\/sekretariat\/nicht-zugeordnet\/([A-Za-z0-9_-]{3,60})\/vorschlag$/);
        if (methode === 'GET' && nzv) {
          /* Vektor nur über den lokalen Einbettungsdienst; ohne ihn sucht die Kandidatensuche über Text und Nummern. */
          const { einbetten } = await import('../hans-dampf/einbettung.js');
          json(res, 200, await zuordnungsVorschlag(nzv[1], { zustand: u.zustand, vektor: async (t: string[]) => (await einbetten(t, 15_000).catch(() => null))?.vektoren ?? null }));
          return true;
        }
        if (methode === 'GET' && pfad === '/api/sekretariat/stichprobe') { json(res, 200, { stichproben: ladeStichproben(u.zustand).slice(0, 8) }); return true; }
        if (methode === 'GET' && pfad === '/api/sekretariat/bewegungen') { json(res, 200, await bewegungenOhneVorgang(u.zustand)); return true; }
        /* Privatausgaben (Owner 10./11.12.2026): Regelwerk Runde 3, Monatssummen je Kategorie, Burn Rate. */
        if (methode === 'GET' && pfad === '/api/sekretariat/privatausgaben') {
          const jahr = Number(url.searchParams.get('jahr')) || new Date().getUTCFullYear();
          if (jahr < 2020 || jahr > 2100) { json(res, 400, { error: 'Jahr ungültig' }); return true; }
          json(res, 200, await privatausgaben(u.zustand, jahr)); return true;
        }
        const dm = pfad.match(new RegExp(`^/api/sekretariat/vorgaenge/${SCHLUESSEL}$`));
        if (methode === 'GET' && dm) {
          const d = await detail(dm[1]);
          json(res, d ? 200 : 404, d ?? { error: 'Vorgang unbekannt' });
          return true;
        }
        if (methode !== 'POST') return false;

        /* Ab hier schreibend: Akteur und Sitzung kommen nur vom Dashboard-Proxy. */
        if (!actor || !sessionId) { json(res, 403, { error: 'Dashboard-Sitzung fehlt', code: 'SITZUNG_FEHLT' }); return true; }
        if (pfad === '/api/sekretariat/aktualisieren') { json(res, 200, await aktualisieren(actor)); return true; }
        /* Owner-Knöpfe „Nicht zugeordnet“: direkt wirksam (ohne Inbox/cc), Verlauf + Audit + Lernschleife in zuordnen.ts. */
        const nze = pfad.match(/^\/api\/sekretariat\/nicht-zugeordnet\/([A-Za-z0-9_-]{3,60})\/(entscheiden|zuruecknehmen)$/);
        /* Stichprobe stiller Ablagen: Owner-Knöpfe „Richtig abgelegt“ / „Doch wichtig“ (21.12.2026). */
        const spu = pfad.match(/^\/api\/sekretariat\/stichprobe\/([A-Za-z0-9_-]{3,60})\/urteil$/);
        if (spu) { json(res, 200, await stichprobeEntscheiden(u.zustand, spu[1], await leseKoerper(req), actor)); return true; }
        if (pfad === '/api/sekretariat/spam/kein-spam') { json(res, 200, await keinSpam(u.zustand, String((await leseKoerper(req))?.adresse ?? ''), actor)); return true; }
        if (nze) {
          const r = nze[2] === 'entscheiden' ? await elementEntscheiden(u.zustand, nze[1], await leseKoerper(req), actor)
            : await entscheidungZuruecknehmen(u.zustand, nze[1], actor);
          json(res, 200, r);
          return true;
        }
        /* Feld „Hans Dampf“ (Owner 13.12.2026): allgemeiner Owner-Auftrag ohne Vorgang → Prompt-Inbox. */
        if (pfad === '/api/sekretariat/hans-dampf') { json(res, 200, await hansDampfAuftrag(await leseKoerper(req), { actor, sessionId }, u)); return true; }
        /* Bezüge und Abschlussvermerk (Gedächtnis) — schreibend, mit Audit. */
        const vbm = pfad.match(new RegExp(`^/api/sekretariat/vorgaenge/${SCHLUESSEL}/bezuege(/entfernen)?$`));
        if (vbm) {
          const body = await leseKoerper(req);
          const r = vbm[2] ? await bezugEntfernen(vbm[1], String(body?.bezug ?? ''), actor) : await bezugZuordnen(vbm[1], body ?? {}, actor);
          /* Owner 14.12.2026 „a und b“ (b): Objektbezug geändert → Objektfeld, Titel, Kurzname mitziehen, Einzelprüfung. */
          await objektNachziehen(u.zustand, vbm[1], actor);
          await auditLog({ actor, module: 'sekretariat', action: vbm[2] ? 'bezug.entfernen' : 'bezug.zuordnen', entityType: 'vorgang', entityId: vbm[1],
            after: { bezug: (r as any).bezug ?? body?.bezug ?? null }, source: 'dashboard' });
          json(res, 200, r);
          return true;
        }
        const am = pfad.match(new RegExp(`^/api/sekretariat/vorgaenge/${SCHLUESSEL}/abschluss$`));
        if (am) {
          const r = await abschlussSetzen(am[1], (await leseKoerper(req))?.text, actor, u.zustand);
          await auditLog({ actor, module: 'sekretariat', action: 'vorgang.vermerk', entityType: 'vorgang', entityId: am[1], source: 'dashboard' });
          json(res, 200, r);
          return true;
        }
        /* Variante A (Stufe 7): Buchungsvorschlag am Vorgang bestätigen — gleiche Prüfungen wie die Automatik. */
        const bvm = pfad.match(new RegExp(`^/api/sekretariat/vorgaenge/${SCHLUESSEL}/buchung-bestaetigen$`));
        if (bvm) {
          const r = await vorschlagBuchen(u.zustand, bvm[1], actor);
          json(res, r.ok ? 200 : 409, r.ok ? r : { error: r.grund, code: 'VORSCHLAG_NICHT_BUCHBAR' });
          return true;
        }
        /* Automatische Buchung zurücknehmen: archiviert, löscht nicht; Audit in rueckgaengig(). */
        const rbm = pfad.match(/^\/api\/sekretariat\/buchungen\/(\d{1,9})\/rueckgaengig$/);
        if (rbm) {
          const ok = await rueckgaengig(u.zustand, Number(rbm[1]), actor);
          json(res, ok ? 200 : 404, ok ? { ok: true } : { error: 'Keine aktive automatische Buchung', code: 'BUCHUNG_UNBEKANNT' });
          return true;
        }
        const bam = pfad.match(new RegExp(`^/api/sekretariat/bezuege/${BEZUG}/(umbenennen|zusammenfuehren)$`));
        if (bam) {
          const body = await leseKoerper(req);
          const r = bam[2] === 'umbenennen' ? await bezugUmbenennen(bam[1], body?.titel) : await bezugZusammenfuehren(bam[1], String(body?.ziel ?? ''));
          await auditLog({ actor, module: 'sekretariat', action: `bezug.${bam[2]}`, entityType: 'bezug', entityId: bam[1],
            after: bam[2] === 'umbenennen' ? { titel: body?.titel } : { ziel: body?.ziel }, source: 'dashboard' });
          json(res, 200, r);
          return true;
        }
        const dgm = pfad.match(new RegExp(`^/api/sekretariat/vorgaenge/${SCHLUESSEL}/delegieren$`));
        if (dgm) {
          const body = await leseKoerper(req);
          json(res, 200, await delegieren(dgm[1], { an: body?.an ?? null, benachrichtigen: !!body?.benachrichtigen, termin: typeof body?.termin === 'string' ? body.termin : null }, actor, u.zustand));
          return true;
        }
        /* Baustein 3 (Owner 13.12.2026): „Zahlung gefunden? ja/nein“ zum Beinahe-Treffer eines Vorgangs. */
        const zvm = pfad.match(new RegExp(`^/api/sekretariat/vorgaenge/${SCHLUESSEL}/zahlungsvorschlag$`));
        if (zvm) {
          const body = await leseKoerper(req);
          if (typeof body?.ja !== 'boolean') { json(res, 400, { error: 'JA_FEHLT', message: '„ja“ muss true oder false sein' }); return true; }
          json(res, 200, await vorschlagEntscheiden(u.zustand, zvm[1], body.ja, actor));
          return true;
        }
        /* Punkt 2: Bewegung einem Vorgang zuordnen oder ausdrücklich „ohne Vorgang“ (mit Grund). */
        const bwm = pfad.match(/^\/api\/sekretariat\/bewegungen\/(\d{1,12})\/zuordnen$/);
        if (bwm) {
          const body = await leseKoerper(req);
          json(res, 200, await bewegungZuordnen(u.zustand, Number(bwm[1]), { vorgang: body?.vorgang ? String(body.vorgang) : undefined, grund: body?.grund ? String(body.grund) : undefined }, actor));
          return true;
        }
        if (pfad === '/api/sekretariat/privatausgaben/regel') {
          const body = await leseKoerper(req);
          json(res, 200, await regelSetzen(u.zustand, { haendler: body?.haendler, kategorie: body?.kategorie }, actor));
          return true;
        }
        const em = pfad.match(new RegExp(`^/api/sekretariat/vorgaenge/${SCHLUESSEL}/ereignis$`));
        if (em) { json(res, 200, await ereignis(em[1], await leseKoerper(req), actor, u)); return true; }
        const sm = pfad.match(new RegExp(`^/api/sekretariat/vorgaenge/${SCHLUESSEL}/schritte/(\\d{1,9})/(vorschau|freigeben|ablehnen)$`));
        if (sm) {
          const [, k, id, aktion] = sm;
          const s = { sessionId, actor };
          if (aktion === 'vorschau') { const vb = await leseKoerper(req); json(res, 200, await vorschau(k, Number(id), s, { kalender: vb?.kalender === true })); return true; }
          const body = await leseKoerper(req);
          if (aktion === 'freigeben') {
            json(res, 200, await freigeben(k, Number(id), String(req.headers['x-approval-token'] || ''), body, s, u));
            return true;
          }
          json(res, 200, await ablehnen(k, Number(id), body?.grund, s, u));
          return true;
        }
        return false;
      } catch (e: any) {
        if (e instanceof AkteFehler || e instanceof BezugFehler || (e?.status && e?.code)) { json(res, e.status, { error: e.message, code: e.code }); return true; }
        api.logger?.error?.(`[sekretariat] ${methode} ${pfad}: ${e?.message ?? e}`);
        json(res, 500, { error: 'Interner Fehler' });
        return true;
      }
    },
  });
  api.logger?.info?.('[sekretariat] HTTP routes registered');
}

/** Kosten des Gesprächsagenten (Tabelle aus Modul hans-dampf); fehlt die Tabelle noch, Nullen statt Fehler. */
export async function hansDampfKosten(): Promise<{ heute: number; tage7: number; tage30: number; aufrufe30: number; abrechnung: Record<string, number> }> {
  try {
    const { rows } = await query(`SELECT
        coalesce(sum(kosten_usd) FILTER (WHERE zeit >= date_trunc('day', now() AT TIME ZONE 'Europe/Berlin') AT TIME ZONE 'Europe/Berlin'), 0)::float heute,
        coalesce(sum(kosten_usd) FILTER (WHERE zeit > now() - interval '7 days'), 0)::float tage7,
        coalesce(sum(kosten_usd), 0)::float tage30, count(*)::int aufrufe30,
        coalesce(sum(kosten_usd) FILTER (WHERE abrechnung = 'api'), 0)::float api,
        coalesce(sum(kosten_usd) FILTER (WHERE abrechnung = 'abo'), 0)::float abo
      FROM hd_kosten WHERE zeit > now() - interval '30 days'`);
    const r = rows[0];
    return { heute: r.heute, tage7: r.tage7, tage30: r.tage30, aufrufe30: r.aufrufe30, abrechnung: { api: r.api, abo: r.abo } };
  } catch {
    return { heute: 0, tage7: 0, tage30: 0, aufrufe30: 0, abrechnung: { api: 0, abo: 0 } };
  }
}
