/**
 * sekretariat/zuordnen — Knöpfe an der Liste „❓ Nicht zugeordnet“ (Owner-Freigabe 17.12.2026 23:27:
 * „Freigegeben, bauen – Nicht zugeordnet mit Knöpfen (zu Vorgang, neuer Vorgang, unwichtig, später), direkt und mit
 * Lernschleife“; Anlass: „Wie soll ich die nicht zugeordneten Elemente/Vorgänge prüfen? Ich kann nichts einstellen/rückmelden“).
 *
 * Vier Owner-Entscheidungen je Eintrag, direkt wirksam (ohne Prompt-Inbox, ohne cc):
 *   1. vorgang   — Element einem bestehenden Vorgang zuordnen (auch ruhend/erledigt). Owner-Grundsatz 15.12.2026:
 *                  ein neuer Fakt zum Vorgang weckt (ruhend, Wiedervorlage, wartet, erledigt → offen; während eines
 *                  cc-Auftrags nur vermerkt wie im Stundenlauf). Der Owner kann „nur ablegen, nicht wecken“ wählen.
 *   2. neu       — neuer Vorgang aus genau diesem Element (Titel, Objekt, nächster Schritt vorbelegt mit dem KI-Vorschlag).
 *   3. unwichtig — still abgelegt mit Grund (Auswahl + Freitext), bleibt auffindbar (Element behält alles, Status abgelegt).
 *   4. spaeter   — bis zu einem Datum aus der Liste; danach erscheint der Eintrag von selbst wieder.
 *
 * Gleicher Schreibweg wie der Rest des Sekretariats: eine Transaktion, Vorgangs- und Elementzeile über die Speicherschicht
 * (`schreibeVorgangZeile`/`schreibeElementZeile`), Übergangstabelle (`pruefeVorSchreiben`, Quelle verbindlich), Verlauf
 * (`sek_ereignisse`, Akteur = Dashboard-Akteur) und Audit. Mandantgrenze hart wie im Lauf (Familienpost nie in eine Akte
 * des Owners und umgekehrt).
 *
 * Lernschleife: Jede Entscheidung steht in `entscheidungen.jsonl` (Element, KI-Vorschlag, Owner-Entscheidung, Grund).
 * Zuordnung, Neuanlage und „unwichtig“ werden zusätzlich Owner-Korrekturen (`korrekturen.jsonl`): `passendeKorrekturen`
 * zieht sie bei ähnlicher Post in die Bewertung, und das Regressionsskript macht Fehlerbilder (KI lag daneben) zu Prüffällen.
 * „Später“ sagt nichts über die Bewertung und lernt deshalb nicht.
 */
import fs from 'node:fs';
import path from 'node:path';
import { query, getClient } from '../../shared/db/index.js';
import { log as auditLog } from '../../shared/audit/index.js';
import { schreibeAbbild, schreibeVorgangZeileIn, schreibeElementZeileIn } from './speicher.js';
import { pruefeVorSchreiben } from './uebergaenge.js';
import { speichereKorrektur, type Korrektur } from './korrektur.js';
import { sucheKandidaten, VektorSpeicher, vektorDatei, type Vektorisierer } from './kandidatensuche.js';
import { istWiedervorlage, postWecktWiedervorlage, faktGrund } from './ruhen.js';
import { beendeWarten } from './warten.js';
import { vergibKurz } from './kurz.js';
import { VORSCHLAEGE, VORSCHLAG_TEXT, type Vorschlag } from './schema.js';
import { vorgangKennung, type ElementStand, type Vorgang } from './lauf.js';
import { originalAnsicht } from './original.js';
import { ladeOffeneEigene } from './gesendet.js';
import { vermerkeOwnerUrteil } from './stichprobe.js';
import { ladeRegeln } from '../mail-register/relevanz.js';
import { absenderAdresse, istEigenesPostfach, ladeSpam, speichereSpam, abmeldeWeg, abmelden, spamSatz, umfangVon, istMassenversand, type SpamEintrag, type AbmeldeVariante, type SpamUmfang } from './spam.js';
import { sendeAbmeldeMail, type AbmeldeMailErgebnis } from './abmelde-mail.js';
import { abmeldeKopf, type AbmeldeKopf } from './original.js';
import { spamOrdner } from './spam-postfach.js';

export class ZuordnenFehler extends Error { constructor(public status: number, public code: string, msg: string) { super(msg); } }

/** Gründe für „unwichtig“ (Auswahl im Dashboard); Freitext ergänzt oder ersetzt sie. */
export const UNWICHTIG_GRUENDE = ['Werbung/Newsletter', 'nur zur Kenntnis', 'schon erledigt', 'Kopie/doppelt', 'betrifft mich nicht'] as const;

export type Entscheidung =
  | { art: 'vorgang'; vorgang: string; wecken?: boolean }
  | { art: 'neu'; titel: string; objekt?: string | null; naechsterSchritt: string; vorschlag?: Vorschlag }
  | { art: 'unwichtig'; grund: string; text?: string }
  | { art: 'spaeter'; bis: string }
  /* Persönlich (Owner 19.12.2026 06:27, „Greetings“): Freund/Familie, kein Handlungsbedarf; still ablegen, Lernschleife:
     Absender (eingehend) bzw. Empfänger (gesendet) werden persönlicher Kontakt in relevanz.json. */
  | { art: 'persoenlich'; text?: string }
  /* Spam (Owner 22.12.2026 16:56): gilt für den Absender — Abmeldung versuchen, Spam-Liste, Spam-Ordner (spam.ts). */
  | { art: 'spam' };

/** Am Element vermerkt; die Liste blendet „unwichtig“ aus und „später“ bis zum Datum. */
export interface OwnerEntscheidung {
  art: Entscheidung['art'];
  zeit: string;
  von: string;
  grund?: string;
  bis?: string;
  vorgang?: string;
}

/** Ist die Entscheidung noch wirksam (rein)? „später“ endet am Datum; „unwichtig“ gilt, bis sie zurückgenommen wird. */
export function entscheidungAktiv(oe: OwnerEntscheidung | null | undefined, heute: string): boolean {
  if (!oe) return false;
  if (oe.art === 'spaeter') return !!oe.bis && oe.bis > heute;
  return oe.art === 'unwichtig' || oe.art === 'persoenlich' || oe.art === 'spam';
}

/** Kandidatenwert, unter dem ein Treffer als schwach gilt (Probe 17.12.2026: Zufallstreffer liegen bei 0,29–0,32). */
export const SCHWACH_UNTER = 0.5;
const OBJEKT = /^(privat|[A-Z0-9]{2,6})$/;
const DATUM = /^\d{4}-\d{2}-\d{2}$/;

/** Eingabe prüfen und glätten (rein). Wirft ZuordnenFehler 400 mit dem, was fehlt. */
export function pruefeEingabe(roh: any, heute: string): Entscheidung {
  const art = String(roh?.art ?? '');
  if (art === 'vorgang') {
    const vorgang = String(roh.vorgang ?? '').trim();
    if (!vorgang) throw new ZuordnenFehler(400, 'VORGANG_FEHLT', 'Vorgang fehlt');
    return { art, vorgang, wecken: roh.wecken !== false };
  }
  if (art === 'neu') {
    const titel = String(roh.titel ?? '').replace(/\s+/g, ' ').trim().slice(0, 140);
    const naechsterSchritt = String(roh.naechsterSchritt ?? '').trim().slice(0, 1000);
    if (titel.length < 3) throw new ZuordnenFehler(400, 'TITEL_FEHLT', 'Titel fehlt');
    if (naechsterSchritt.length < 3) throw new ZuordnenFehler(400, 'SCHRITT_FEHLT', 'Nächster Schritt fehlt');
    const o = roh.objekt == null || String(roh.objekt).trim() === '' ? null : String(roh.objekt).trim();
    const objekt = o && /^privat$/i.test(o) ? 'privat' : o?.toUpperCase() ?? null;
    if (objekt && !OBJEKT.test(objekt)) throw new ZuordnenFehler(400, 'OBJEKT_UNGUELTIG', `Objekt „${o}“ ist kein Kürzel`);
    const vorschlag = (VORSCHLAEGE as readonly string[]).includes(roh.vorschlag) ? roh.vorschlag as Vorschlag : undefined;
    return { art, titel, objekt, naechsterSchritt, vorschlag };
  }
  if (art === 'unwichtig') {
    const grund = String(roh.grund ?? '').trim().slice(0, 80);
    const text = String(roh.text ?? '').trim().slice(0, 300);
    if (!grund && text.length < 3) throw new ZuordnenFehler(400, 'GRUND_FEHLT', '„Unwichtig“ braucht einen kurzen Grund');
    return { art, grund: grund || 'sonstiges', ...(text ? { text } : {}) };
  }
  if (art === 'persoenlich') {
    const text = String(roh.text ?? '').trim().slice(0, 300);
    return { art, ...(text ? { text } : {}) };
  }
  if (art === 'spam') return { art };
  if (art === 'spaeter') {
    const bis = String(roh.bis ?? '');
    if (!DATUM.test(bis) || Number.isNaN(Date.parse(bis))) throw new ZuordnenFehler(400, 'DATUM_FEHLT', 'Datum JJJJ-MM-TT fehlt');
    if (bis <= heute) throw new ZuordnenFehler(400, 'DATUM_VERGANGEN', '„Später“ braucht ein Datum nach heute');
    return { art, bis };
  }
  throw new ZuordnenFehler(400, 'ART_UNBEKANNT', `Art unbekannt: ${art}`);
}

const istFamilie = (e: Pick<ElementStand, 'quelle'>) => e.quelle === 'gmx';

/** Text der Post für die Suche: was das Element ohne Postfachzugriff hergibt. */
function suchText(e: ElementStand): string {
  const b = e.bewertung;
  return [e.wartend?.text?.slice(0, 1500), b?.begruendung, b?.naechsterSchritt, b?.vorgang?.titel, ...(b?.fakten?.nummern ?? [])].filter(Boolean).join('\n');
}

/** Vorschlag der KI aus der gespeicherten Bewertung (kein neuer Modellaufruf) — für den Dialog „Neuer Vorgang“. */
export function neuVorschlag(e: ElementStand): { titel: string; objekt: string | null; naechsterSchritt: string; vorschlag: Vorschlag; ausKi: boolean } {
  const b = e.bewertung;
  if (b) {
    return { titel: b.vorgang?.titel || e.titel.slice(0, 120), objekt: istFamilie(e) ? null : b.objekt ?? null,
      naechsterSchritt: b.naechsterSchritt || 'Post sichten und nächsten Schritt festlegen.', vorschlag: b.vorschlag ?? 'f', ausKi: true };
  }
  return { titel: e.titel.slice(0, 120), objekt: null, naechsterSchritt: 'Post sichten und nächsten Schritt festlegen.', vorschlag: 'f', ausKi: false };
}

async function ladeElement(kennung: string, zustand?: string): Promise<ElementStand> {
  const { rows } = await query<{ daten: ElementStand; vorgang: string | null }>(`SELECT daten, vorgang FROM sek_elemente WHERE id = $1`, [kennung]);
  const eigen = !rows[0] && zustand ? eigeneMailElement(zustand, kennung, new Date().toISOString()) : null;
  if (!rows[0] && !eigen) throw new ZuordnenFehler(404, 'ELEMENT_UNBEKANNT', 'Element unbekannt');
  return rows[0]?.daten ?? eigen!;
}

/**
 * Gesendete Owner-Mail ohne Vorgang (Owner 19.12.2026: auch dort Knöpfe). Hat sie noch kein Element in der Akte, entsteht es
 * aus der Gesendet-Liste (gesendet.ts) — gleiche Felder wie bei der Zuordnung über den Mailverlauf, dazu die Empfänger.
 */
export function eigeneMailElement(zustand: string, kennung: string, zeit: string): ElementStand | null {
  const m = ladeOffeneEigene(zustand).find((x) => x.element === kennung);
  if (!m) return null;
  return {
    kennung, typ: 'mail', quelle: /yahoo/i.test(m.postfach) ? 'yahoo' : 'm365', datum: m.zeit, titel: m.betreff, von: m.postfach,
    messageId: m.mailId, threadIds: [], status: 'abgelegt', kette: { abgelegt: zeit }, netz: [], richtung: 'gesendet',
    begruendung: `Eigene Mail aus ${m.postfach} an ${m.an.join(', ') || '—'} — ohne erkennbaren Vorgang`, beleg: m.mailId, an: m.an,
  } as ElementStand;
}

/**
 * Für den Dialog „Zu Vorgang …“: die drei passendsten Vorgänge aus der Kandidatensuche (mit Treffergrund), dazu der
 * KI-Vorschlag des Elements und die Vorbelegung für „Neuer Vorgang“. Nur lesend.
 */
export async function zuordnungsVorschlag(kennung: string, o: { zustand: string; vektor?: Vektorisierer | null; zeitMs?: number }) {
  const e = await ladeElement(kennung, o.zustand);
  const familie = istFamilie(e);
  const [vr, er] = await Promise.all([
    query<{ daten: Vorgang }>(`SELECT daten FROM sek_vorgaenge`),
    query<{ daten: ElementStand }>(`SELECT daten FROM sek_elemente WHERE coalesce(vorgang, '') <> ''`),
  ]);
  const vorgaenge = vr.rows.map((r) => r.daten);
  const elemente: Record<string, ElementStand> = {};
  for (const r of er.rows) elemente[r.daten.kennung] = r.daten;
  /* Wie im Stundenlauf der Originaltext (Mail bzw. Datei) — ohne ihn findet die Suche nur über den Betreff (Probe
     17.12.2026: nur „Text ähnlich 0.30“). Gesundheitspost ohne Sonderweg (22.12.2026). */
  let text = suchText(e);
  const original = await Promise.race([originalAnsicht(e as any).catch(() => null), new Promise<null>((r) => setTimeout(() => r(null), o.zeitMs ?? 5000))]);
  if (original?.text) text = `${String(original.text).slice(0, 2000)}\n${text}`;
  const kandidaten = await sucheKandidaten({ typ: e.typ, quelle: e.quelle, familie, titel: e.titel, von: e.von,
    text, nummern: e.bewertung?.fakten?.nummern },
    vorgaenge as any, elemente as any, { vektor: o.vektor ?? null, speicher: new VektorSpeicher(vektorDatei(o.zustand)), max: 3 }).catch(() => []);
  const nach = new Map(vorgaenge.map((v) => [v.kennung, v]));
  const ki = e.bewertung ? {
    relevant: e.bewertung.relevant, begruendung: e.bewertung.begruendung, bestehend: e.bewertung.vorgang?.bestehend ?? null,
  } : null;
  return {
    element: { kennung: e.kennung, typ: e.typ, titel: e.titel, von: e.von, datum: e.datum, familie, grund: e.begruendung ?? '' },
    ki,
    kandidaten: kandidaten.slice(0, 3).map((k) => {
      const v = nach.get(k.kennung)!;
      /* „schwach“: nur Textähnlichkeit unter 0,5 — der Owner soll dann eher suchen als einen Zufallstreffer nehmen. */
      return { kennung: v.kennung, kurz: v.kurz ?? null, titel: v.titel, status: v.status, objekt: v.objekt ?? null, gruende: k.gruende, schwach: k.wert < SCHWACH_UNTER };
    }),
    neu: neuVorschlag(e),
    unwichtigGruende: UNWICHTIG_GRUENDE,
  };
}

/** Suchfeld „Zu Vorgang …“: alle Vorgänge inkl. ruhend und erledigt (ohne abgelegt), Mandantgrenze wie beim Zuordnen. */
export async function vorgangSuche(q: string, o: { familie?: boolean } = {}) {
  const t = String(q ?? '').trim().slice(0, 80);
  if (t.length < 2) return { treffer: [] };
  const muster = `%${t.replace(/[%_\\]/g, (c) => `\\${c}`)}%`;
  const { rows } = await query<{ id: string; kurz: string | null; status: string; objekt: string | null; titel: string }>(
    `SELECT id, kurz, status, objekt, daten->>'titel' AS titel FROM sek_vorgaenge
      WHERE status <> 'abgelegt' AND (coalesce(mandant, '') = 'familie') = $2
        AND (id ILIKE $1 OR kurz ILIKE $1 OR daten->>'titel' ILIKE $1 OR coalesce(objekt, '') ILIKE $1)
      ORDER BY (status IN ('offen','wartet','freigegeben')) DESC, updated_at DESC LIMIT 20`, [muster, !!o.familie]);
  return { treffer: rows.map((r) => ({ kennung: r.id, kurz: r.kurz, titel: r.titel, status: r.status, objekt: r.objekt })) };
}

/**
 * Wecken nach Owner-Grundsatz (rein, getestet): Ein neuer Fakt zum Vorgang weckt — wie im Stundenlauf für relevante Post.
 * Liefert den Klartext für den Verlauf oder null (nichts geweckt).
 */
export function weckeDurchOwner(v: Vorgang, e: Pick<ElementStand, 'kennung' | 'titel' | 'datum'>, zeit: string): string | null {
  const was = `Ihre Zuordnung „${e.titel.slice(0, 60)}“`;
  if (istWiedervorlage(v)) { postWecktWiedervorlage(v, { titel: e.titel, datum: zeit }, true, zeit); return 'Wiedervorlage beendet (neuer Fakt)'; }
  if (v.status === 'ruhend') {
    v.status = 'offen';
    if (v.ruhen) { v.geweckt = { zeit, grund: faktGrund(was, zeit, 'ruhen'), bedingung: v.ruhen.bedingung }; delete v.ruhen; }
    return 'Ruhen beendet (neuer Fakt)';
  }
  if (v.status === 'wartet') {
    beendeWarten(v, `${was} (${e.kennung})`, zeit, false);
    return 'Warten beendet (neuer Fakt)';
  }
  if (v.status === 'erledigt') {
    v.wiedereroeffnet = { zeit, element: e.kennung, vorherVerweis: v.verweis ?? null };
    v.status = 'offen';
    return 'wieder geöffnet (neuer Fakt)';
  }
  if (v.status === 'freigegeben') {
    /* Wie im Stundenlauf (Umbau Stufe 2): Post während eines laufenden cc-Auftrags öffnet nicht, sie wird vermerkt. */
    const liste = v.waehrendAuftrag ?? [];
    if (!liste.some((x) => x.element === e.kennung)) liste.push({ zeit, element: e.kennung, titel: e.titel.slice(0, 120) });
    v.waehrendAuftrag = liste.slice(-20);
    return 'am laufenden Auftrag vermerkt';
  }
  return null;
}

const entscheidungenDatei = (zustand: string) => path.join(zustand, 'entscheidungen.jsonl');

/** Lernschleife: alle Entscheidungen (auch „später“), eine JSON-Zeile je Entscheidung. */
export function ladeEntscheidungen(zustand: string): any[] {
  try { return fs.readFileSync(entscheidungenDatei(zustand), 'utf-8').split('\n').filter(Boolean).map((z) => JSON.parse(z)); } catch { return []; }
}

/**
 * Korrektur für die Lernschleife (rein, getestet). `art`: `fehler`, wenn die KI etwas anderes vorgeschlagen hatte
 * (Fehlerbild → Prüffall im Gate), sonst `bestaetigt`. Null bei „später“.
 */
export function korrekturAus(e: ElementStand, ent: Entscheidung, ziel: { kennung: string; titel: string; objekt?: string | null } | null, zeit: string): Korrektur | null {
  if (ent.art === 'spaeter') return null;
  const b = e.bewertung;
  const post = `Post „${e.titel.slice(0, 100)}“ von ${e.von || 'unbekannt'}`;
  let fehler: boolean;
  let befund: string;
  if (ent.art === 'persoenlich') {
    /* Fehlerbild auch ohne KI-Urteil, wenn die Post als Prüfposition/„nicht bewertbar“ vor dem Owner lag. */
    fehler = !!b?.relevant || (e as any).ownerVorher?.status === 'netz';
    befund = `${post} ist persönlich (Freund/Familie) – kein Handlungsbedarf, still ablegen${ent.text ? `: ${ent.text}` : ''}${b ? ` — KI hatte ${b.relevant ? 'relevant' : 'unwichtig'}` : ''}.`;
  } else if (ent.art === 'spam') {
    fehler = !!b?.relevant || (e as any).ownerVorher?.status === 'netz';
    befund = `${post} ist Spam (Absender gesperrt)${b ? ` — KI hatte ${b.relevant ? 'relevant' : 'unwichtig'}` : ''}.`;
  } else if (ent.art === 'unwichtig') {
    fehler = !!b?.relevant;
    befund = `${post} ist für den Owner unwichtig (${ent.grund}${ent.text ? `: ${ent.text}` : ''})${b ? ` — KI hatte ${b.relevant ? 'relevant' : 'unwichtig'}` : ''}.`;
  } else {
    const kiZiel = b?.vorgang?.bestehend ?? null;
    fehler = !b || !b.relevant || (ent.art === 'vorgang' ? kiZiel !== ziel!.kennung : kiZiel != null);
    befund = `${post} gehört ${ent.art === 'neu' ? 'in einen NEUEN Vorgang' : 'zum Vorgang'} ${ziel!.kennung} „${ziel!.titel.slice(0, 80)}“`
      + `${ziel!.objekt ? ` (Objekt ${ziel!.objekt})` : ''}${b ? ` — KI hatte ${!b.relevant ? 'unwichtig' : kiZiel ? `Vorgang ${kiZiel}` : 'neuen Vorgang'}` : ''}.`;
  }
  return { zeit, quelle: 'dashboard nicht-zugeordnet', art: fehler ? 'fehler' : 'bestaetigt', bezug: [e.kennung, ...(ziel ? [ziel.kennung] : [])], befund,
    element: e.kennung, entscheidung: ent.art === 'unwichtig' || ent.art === 'persoenlich' || ent.art === 'spam' ? 'unwichtig' : ent.art === 'neu' ? 'neu' : 'vorgang',
    ...(ziel ? { sollVorgang: ziel.kennung, sollObjekt: ziel.objekt ?? null } : {}) };
}

/**
 * Owner-Entscheidung zu einem Eintrag der Liste „Nicht zugeordnet“ ausführen. Eine Transaktion; Verlauf, Audit, Lernschleife.
 */
export async function elementEntscheiden(zustand: string, kennung: string, roh: unknown, actor: string, jetzt = new Date(),
  deps: { kopf?: (e: ElementStand) => Promise<AbmeldeKopf> } = {}) {
  const zeit = jetzt.toISOString();
  const ent = pruefeEingabe(roh, zeit.slice(0, 10));
  /* Spam (Owner 22.12.2026 18:00): vor der Transaktion nur lesend den Abmelde-Kopf der geklickten Mail und weiterer offener
     Post desselben Absenders holen. Mit Kopf → nur Werbung sperren; ohne → ganz. Unlesbar → nur Werbung (Belege schützen). */
  const spamVorab = ent.art === 'spam' ? await spamKoepfeHolen(kennung, deps.kopf ?? abmeldeKopf) : null;
  const c = await getClient();
  let e: ElementStand;
  let ziel: Vorgang | null = null;
  let hinweis: string | null = null;
  let adresse: string | null = null;
  const mitElemente: string[] = [];
  try {
    await c.query('BEGIN');
    const { rows: er } = await c.query(`SELECT daten, vorgang FROM sek_elemente WHERE id = $1 FOR UPDATE`, [kennung]);
    const eigen = eigeneMailElement(zustand, kennung, zeit);
    if (!er[0] && !eigen) throw new ZuordnenFehler(404, 'ELEMENT_UNBEKANNT', 'Element unbekannt');
    e = er[0] ? er[0].daten as ElementStand : eigen!;
    /* Vorhandenes gesendetes Element (Vorfilter „eigene Mail“) bekommt die Empfänger aus der Gesendet-Liste. */
    if (eigen && !(e as any).an) (e as any).an = (eigen as any).an;
    if (er[0]?.vorgang || e.vorgang) throw new ZuordnenFehler(409, 'SCHON_ZUGEORDNET', `Das Element gehört schon zu ${er[0]?.vorgang ?? e.vorgang}`);
    const oe: OwnerEntscheidung = { art: ent.art, zeit, von: actor };
    const vorherElement = { status: e.status, begruendung: e.begruendung };

    if (ent.art === 'vorgang') {
      const { rows } = await c.query(
        `SELECT daten FROM sek_vorgaenge WHERE id = $1 OR kurz = $1 OR daten->'kurzFrueher' ? $1 ORDER BY (id = $1 OR kurz = $1) DESC LIMIT 1 FOR UPDATE`, [ent.vorgang]);
      if (!rows[0]) throw new ZuordnenFehler(404, 'VORGANG_UNBEKANNT', 'Vorgang unbekannt');
      ziel = rows[0].daten as Vorgang;
      if (ziel.status === 'abgelegt') throw new ZuordnenFehler(409, 'VORGANG_ABGELEGT', 'Ein abgelegter Vorgang nimmt keine Post an');
      /* Mandantgrenze hart (Owner 08.12.2026), wie im Stundenlauf. */
      if ((ziel.mandant === 'familie') !== istFamilie(e)) throw new ZuordnenFehler(409, 'MANDANTGRENZE', istFamilie(e) ? 'Familienpost gehört nur in einen Familienvorgang' : 'Diese Post gehört nicht in einen Familienvorgang');
      const vorher = ziel.status;
      if (!ziel.elemente.includes(e.kennung)) ziel.elemente.push(e.kennung);
      ziel.aktualisiert = zeit;
      if (ent.wecken !== false) hinweis = weckeDurchOwner(ziel, e, zeit);
      const r = await pruefeVorSchreiben(c as any, { kennung: ziel.kennung, von: vorher, nach: ziel.status, akteur: 'owner', quelle: 'nicht-zugeordnet.zuordnen', v: ziel, jetzt: zeit, inTransaktion: true });
      if (r?.abgewiesen) {
        await c.query('ROLLBACK');
        await r.protokolliere({ nachRollback: true });
        throw new ZuordnenFehler(409, 'UEBERGANG_UNZULAESSIG', `${vorher} → ${ziel.status} ist nicht zulässig: ${r.pruefung.verstoesse.join('; ')}`);
      }
      await schreibeVorgangZeileIn(c as any, ziel);
      await r?.protokolliere();
      oe.vorgang = ziel.kennung;
      Object.assign(e, { status: 'vorschlag', vorgang: ziel.kennung, wartend: undefined, begruendung: `Owner-Zuordnung zu ${ziel.kennung} (Dashboard)` });
      e.kette = { ...e.kette, vorschlag: zeit };
      await c.query(`INSERT INTO sek_ereignisse (vorgang, art, kanal, akteur, text, daten, zeit) VALUES ($1,'bezug','dashboard',$2,$3,$4::jsonb,$5)`,
        [ziel.kennung, actor, `Post zugeordnet (Nicht zugeordnet): ${e.titel.slice(0, 120)}${hinweis ? ` — ${hinweis}` : ''}`,
          JSON.stringify({ eingabe: 'nicht-zugeordnet', aktion: 'zuordnen', element: e.kennung, ...(vorher !== ziel.status ? { von: vorher, nach: ziel.status } : {}) }), zeit]);
    } else if (ent.art === 'neu') {
      const { rows: alle } = await c.query(`SELECT kurz, daten->>'titel' AS titel, objekt FROM sek_vorgaenge`);
      const objekt = istFamilie(e) ? null : ent.objekt && ent.objekt !== 'privat' ? ent.objekt : ent.objekt === 'privat' ? 'privat' : null;
      const vorschlag: Vorschlag = ent.vorschlag ?? e.bewertung?.vorschlag ?? 'f';
      ziel = {
        kennung: vorgangKennung(ent.titel, `${zeit}|${e.kennung}`),
        kurz: vergibKurz({ titel: ent.titel, objekt }, e.bewertung?.vorgang?.kurz ?? null, alle as any),
        titel: ent.titel, objekt, status: 'offen', erstellt: zeit, aktualisiert: zeit, frist: null, vorschlag,
        naechsterSchritt: ent.naechsterSchritt, kurzfassung: null, elemente: [e.kennung],
        begruendung: `Vom Owner aus nicht zugeordneter Post angelegt (${VORSCHLAG_TEXT[vorschlag]}).`,
        ...(istFamilie(e) ? { mandant: 'familie' } : {}),
      } as Vorgang;
      const r = await pruefeVorSchreiben(c as any, { kennung: ziel.kennung, von: 'neu', nach: 'offen', akteur: 'owner', quelle: 'nicht-zugeordnet.neu', v: ziel, jetzt: zeit, inTransaktion: true });
      if (r?.abgewiesen) {
        await c.query('ROLLBACK');
        await r.protokolliere({ nachRollback: true });
        throw new ZuordnenFehler(409, 'UEBERGANG_UNZULAESSIG', `Neuanlage nicht zulässig: ${r.pruefung.verstoesse.join('; ')}`);
      }
      await schreibeVorgangZeileIn(c as any, ziel);
      await r?.protokolliere();
      oe.vorgang = ziel.kennung;
      Object.assign(e, { status: 'vorschlag', vorgang: ziel.kennung, wartend: undefined, begruendung: `Owner legte Vorgang ${ziel.kennung} an (Dashboard)` });
      e.kette = { ...e.kette, vorschlag: zeit };
      await c.query(`INSERT INTO sek_ereignisse (vorgang, art, kanal, akteur, text, daten, zeit) VALUES ($1,'bezug','dashboard',$2,$3,$4::jsonb,$5)`,
        [ziel.kennung, actor, `Vorgang aus nicht zugeordneter Post angelegt: ${e.titel.slice(0, 120)}`,
          JSON.stringify({ eingabe: 'nicht-zugeordnet', aktion: 'neu', element: e.kennung, von: 'neu', nach: 'offen' }), zeit]);
    } else if (ent.art === 'unwichtig') {
      oe.grund = `${ent.grund}${ent.text ? `: ${ent.text}` : ''}`;
      /* Still abgelegt, auffindbar: Element bleibt mit Bewertung, Netz-Treffern und Grund in der Akte. */
      Object.assign(e, { status: 'abgelegt', wartend: undefined, begruendung: `Owner: unwichtig – ${oe.grund}` });
      e.kette = { ...e.kette, abgelegt: zeit };
    } else if (ent.art === 'spam') {
      adresse = absenderAdresse(e.von);
      if (e.typ !== 'mail' || (e as any).richtung === 'gesendet' || !adresse) throw new ZuordnenFehler(400, 'KEIN_ABSENDER', '„Spam“ gilt nur für eingehende Mail mit Absenderadresse');
      oe.grund = adresse;
      const umfang = spamVorab!.umfang;
      Object.assign(e, { status: 'abgelegt', wartend: undefined, begruendung: `Owner: Spam – Absender ${adresse} gesperrt (${umfang === 'ganz' ? 'ganz' : 'nur Werbung'})` });
      e.kette = { ...e.kette, abgelegt: zeit };
      /* Weitere offene Post desselben Absenders ohne Vorgang verschwindet mit (sonst klickt der Owner jede einzeln). */
      const { rows: mit } = await c.query(`SELECT daten FROM sek_elemente WHERE id <> $1 AND coalesce(vorgang, '') = '' AND daten->>'von' ILIKE $2
          AND daten->>'status' IN ('netz','wartet','erfasst','fehler') FOR UPDATE`, [kennung, `%${adresse.replace(/[%_\\]/g, (x) => `\\${x}`)}%`]);
      for (const r of mit) {
        const x = r.daten as any;
        if (absenderAdresse(x.von) !== adresse || x.vorgang) continue;
        /* Nur Werbung gesperrt: nur Post mit nachweislich gelesenem Abmelde-Kopf verschwindet mit. */
        if (umfang === 'werbung' && !spamVorab!.massen.has(x.kennung)) continue;
        x.ownerVorher = { status: x.status, begruendung: x.begruendung };
        Object.assign(x, { status: 'abgelegt', vorfilter: 'Spam', spamVon: kennung, begruendung: `Spam: Absender ${adresse} gesperrt (Owner)` });
        x.kette = { ...x.kette, abgelegt: zeit };
        await schreibeElementZeileIn(c as any, x);
        mitElemente.push(x.kennung);
      }
    } else if (ent.art === 'persoenlich') {
      oe.grund = `persönlich – kein Handlungsbedarf${ent.text ? `: ${ent.text}` : ''}`;
      Object.assign(e, { status: 'abgelegt', wartend: undefined, begruendung: `Owner: ${oe.grund}` });
      e.kette = { ...e.kette, abgelegt: zeit };
    } else {
      oe.bis = ent.bis;
    }
    (e as any).ownerEntscheidung = oe;
    (e as any).ownerVorher = vorherElement;
    await schreibeElementZeileIn(c as any, e);
    await c.query('COMMIT');
  } catch (err) {
    await c.query('ROLLBACK').catch(() => {});
    throw err;
  } finally { c.release(); }

  await auditLog({ actor, module: 'sekretariat', action: `element.${ent.art}`, entityType: 'element', entityId: kennung,
    before: { status: (e as any).ownerVorher?.status ?? null }, after: { status: e.status, vorgang: ziel?.kennung ?? null, ...(ent.art === 'spaeter' ? { bis: ent.bis } : {}) }, source: 'dashboard' });
  /* Lernschleife: Datei nach dem Festschreiben — ein Fehler hier macht die Entscheidung nicht ungeschehen. */
  try {
    fs.mkdirSync(zustand, { recursive: true });
    const b = e.bewertung;
    fs.appendFileSync(entscheidungenDatei(zustand), JSON.stringify({ zeit, element: kennung, von: actor, entscheidung: ent,
      vorgang: ziel?.kennung ?? null, ki: b ? { relevant: b.relevant, bestehend: b.vorgang?.bestehend ?? null, titel: b.vorgang?.titel ?? null, objekt: b.objekt ?? null } : null }) + '\n');
    const k = korrekturAus(e, ent, ziel ? { kennung: ziel.kennung, titel: ziel.titel, objekt: ziel.objekt ?? null } : null, zeit);
    if (k) speichereKorrektur(zustand, k);
  } catch (err: any) { console.error(`[sekretariat] Lernschleife ${kennung}: ${String(err?.message ?? err).slice(0, 120)}`); }
  /* Lernschleife „persönlich“: Absender bzw. Empfänger als persönlicher Kontakt (relevanz.json neben dem Zustand). */
  let kontakt: string[] = [];
  if (ent.art === 'persoenlich') {
    try { kontakt = persoenlicheKontakteMerken(relevanzPfad(zustand), persoenlicheAdressen(e), (e as any).vonName ?? null); }
    catch (err: any) { console.error(`[sekretariat] Kontakt persönlich ${kennung}: ${String(err?.message ?? err).slice(0, 120)}`); }
  }
  /* Spam: nach dem Festschreiben Abmeldung und Spam-Ordner (Netz, Postfach) — der Eintrag ist schon erledigt. */
  let spam: { satz: string; eintrag: SpamEintrag } | null = null;
  if (ent.art === 'spam' && adresse) {
    const k = spamVorab!.kopf;
    spam = await spamAusfuehren(zustand, e, adresse, actor, zeit, { umfang: spamVorab!.umfang, ...(k ? { kopf: async () => k } : deps.kopf ? { kopf: deps.kopf } : {}) });
  }
  await schreibeAbbild(zustand);
  return { ok: true, art: ent.art, element: kennung, ...(spam ? { satz: spam.satz, abmeldung: spam.eintrag.abmeldung, verschoben: spam.eintrag.verschoben, mitAbgelegt: mitElemente.length, mitElemente } : {}), ...(kontakt.length ? { kontakt } : {}), ...(ziel ? { vorgang: ziel.kennung, kurz: ziel.kurz ?? null, status: ziel.status } : {}), ...(hinweis ? { hinweis } : {}) };
}

/** „Unwichtig“ oder „später“ zurücknehmen: der Eintrag steht wieder in der Liste. Zuordnungen nimmt der Vorgang zurück, nicht dies. */
export async function entscheidungZuruecknehmen(zustand: string, kennung: string, actor: string, jetzt = new Date()) {
  const c = await getClient();
  let e: ElementStand;
  try {
    await c.query('BEGIN');
    const { rows } = await c.query(`SELECT daten FROM sek_elemente WHERE id = $1 FOR UPDATE`, [kennung]);
    if (!rows[0]) throw new ZuordnenFehler(404, 'ELEMENT_UNBEKANNT', 'Element unbekannt');
    e = rows[0].daten as ElementStand;
    const oe = (e as any).ownerEntscheidung as OwnerEntscheidung | undefined;
    if (!oe || !['unwichtig', 'spaeter', 'persoenlich'].includes(oe.art)) throw new ZuordnenFehler(409, 'NICHTS_ZURUECKZUNEHMEN', 'Keine Entscheidung „unwichtig“ oder „später“ am Element');
    const vorher = (e as any).ownerVorher as { status: ElementStand['status']; begruendung: string } | undefined;
    if ((oe.art === 'unwichtig' || oe.art === 'persoenlich') && vorher) Object.assign(e, { status: vorher.status, begruendung: vorher.begruendung });
    (e as any).ownerFrueher = [...((e as any).ownerFrueher ?? []), { ...oe, zurueck: jetzt.toISOString(), durch: actor }].slice(-10);
    delete (e as any).ownerEntscheidung;
    delete (e as any).ownerVorher;
    await schreibeElementZeileIn(c as any, e);
    await c.query('COMMIT');
  } catch (err) {
    await c.query('ROLLBACK').catch(() => {});
    throw err;
  } finally { c.release(); }
  await auditLog({ actor, module: 'sekretariat', action: 'element.zuruecknehmen', entityType: 'element', entityId: kennung, after: { status: e.status }, source: 'dashboard' });
  fs.appendFileSync(entscheidungenDatei(zustand), JSON.stringify({ zeit: jetzt.toISOString(), element: kennung, von: actor, entscheidung: { art: 'zurueck' } }) + '\n');
  await schreibeAbbild(zustand);
  return { ok: true, element: kennung, status: e.status };
}

/** Auffindbar: Owner-Entscheidungen „unwichtig“/„später“ der letzten `tage` Tage, jüngste zuerst. */
export async function entschiedeneListe(tage = 30, jetzt = new Date()) {
  const seit = new Date(jetzt.getTime() - tage * 86_400_000).toISOString();
  const { rows } = await query<{ id: string; titel: string; von: string; datum: string; oe: OwnerEntscheidung; typ: string }>(
    `SELECT id, daten->>'titel' AS titel, daten->>'von' AS von, daten->>'datum' AS datum, daten->>'typ' AS typ, daten->'ownerEntscheidung' AS oe
       FROM sek_elemente WHERE daten->'ownerEntscheidung'->>'art' IN ('unwichtig','spaeter','persoenlich') AND daten->'ownerEntscheidung'->>'zeit' >= $1
      ORDER BY daten->'ownerEntscheidung'->>'zeit' DESC LIMIT 200`, [seit]);
  return { eintraege: rows.map((r) => ({ element: r.id, typ: r.typ, titel: r.titel, wo: r.von, zeit: r.datum, art: r.oe.art, grund: r.oe.grund ?? null, bis: r.oe.bis ?? null, entschieden: r.oe.zeit })) };
}

// ── Persönliche Kontakte (Owner 19.12.2026 06:27, Knopf „Persönlich“) ─────────────────────────────

/** relevanz.json liegt neben dem Sekretariat-Zustand (artifacts/personal/mail-register). */
export const relevanzPfad = (zustand: string) => path.join(zustand, '..', 'mail-register', 'relevanz.json');

/** Wer ist die persönliche Gegenseite? Gesendet: die Empfänger; eingehend: der Absender. */
export function persoenlicheAdressen(e: Pick<ElementStand, 'von'> & { richtung?: string; an?: string[] }): string[] {
  /* Gesendet (auch ein älteres Element ohne `richtung`, dem die Gesendet-Liste die Empfänger gab): die Empfänger. */
  const roh = e.richtung === 'gesendet' || e.an?.length ? (e.an ?? []) : [e.von ?? ''];
  return [...new Set(roh.map((a) => String(/<([^>]+)>/.exec(a)?.[1] ?? a).trim().toLowerCase()).filter((a) => /^[^@\s]+@[^@\s]+\.[a-z]{2,}$/.test(a)))];
}

const regexText = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * Adressen als persönliche Kontakte in relevanz.json eintragen (still, ohne Überschreiben): nie eigene Adressen, nie eine
 * Adresse, die schon ein Kontaktmuster trifft (ein Geschäftskontakt bleibt Geschäftskontakt). Liefert die neu eingetragenen.
 */
export function persoenlicheKontakteMerken(pfad: string, adressen: string[], name: string | null): string[] {
  if (!adressen.length) return [];
  const roh = fs.existsSync(pfad) ? JSON.parse(fs.readFileSync(pfad, 'utf-8')) : { version: 1, kontakte: [] };
  const { regeln } = ladeRegeln(pfad);
  const eigen = new Set(regeln.ownerAdressen.map((a) => a.toLowerCase()));
  const kontakte: Array<{ name: string; absender: string; persoenlich?: boolean }> = Array.isArray(roh.kontakte) ? roh.kontakte : [];
  const trifft = (a: string) => kontakte.some((k) => { try { return new RegExp(k.absender, 'i').test(a); } catch { return false; } });
  const neu: string[] = [];
  for (const a of adressen) {
    if (eigen.has(a) || /@bikolino\.com$/i.test(a) || trifft(a)) continue;
    kontakte.push({ name: `${name && adressen.length === 1 ? name : a.split('@')[0]} (persönlich)`, absender: `^${regexText(a)}$`, persoenlich: true });
    neu.push(a);
  }
  if (!neu.length) return [];
  roh.kontakte = kontakte;
  fs.mkdirSync(path.dirname(pfad), { recursive: true });
  const tmp = `${pfad}.tmp-${process.pid}`;
  fs.writeFileSync(tmp, JSON.stringify(roh, null, 2));
  fs.renameSync(tmp, pfad);
  return neu;
}

/**
 * Owner-Knöpfe an der Stichprobe stiller Ablagen (Owner-Screenshot 21.12.2026): „Richtig abgelegt“ bestätigt die stille Ablage,
 * „Doch wichtig“ holt den Eintrag zurück in „Nicht zugeordnet“ (Status netz). Beides geht als Korrektur in die Lernschleife
 * Rücknahme: „Doch wichtig“ → in der Liste „Unwichtig“ wählen.
 */
export async function stichprobeEntscheiden(zustand: string, kennung: string, roh: any, actor: string, jetzt = new Date()) {
  const urteil = roh?.urteil === 'richtig' || roh?.urteil === 'wichtig' ? roh.urteil as 'richtig' | 'wichtig' : null;
  if (!urteil) throw new ZuordnenFehler(400, 'URTEIL_FEHLT', 'Urteil „richtig“ oder „wichtig“ fehlt');
  const zeit = jetzt.toISOString();
  const c = await getClient();
  let e: any = null;
  let zurueck = false;
  try {
    await c.query('BEGIN');
    const { rows } = await c.query(`SELECT daten, vorgang FROM sek_elemente WHERE id = $1 FOR UPDATE`, [kennung]);
    if (!rows[0]) throw new ZuordnenFehler(404, 'ELEMENT_UNBEKANNT', 'Element unbekannt');
    e = rows[0].daten;
    const v = vermerkeOwnerUrteil(zustand, kennung, urteil, actor, zeit);
    if (!v) throw new ZuordnenFehler(404, 'NICHT_IN_STICHPROBE', 'Eintrag ist nicht in der Stichprobe');
    if (urteil === 'wichtig' && !rows[0].vorgang && !e.vorgang && e.status === 'abgelegt') {
      e.ownerVorher = { status: e.status, begruendung: e.begruendung };
      e.stichprobeOwner = { urteil, zeit, von: actor, woche: v.woche };
      e.status = 'netz';
      e.begruendung = `Owner: doch wichtig (Stichprobe ${v.woche}) – vorher still: ${String(e.ownerVorher.begruendung ?? '').slice(0, 200)}`;
      await schreibeElementZeileIn(c as any, e);
      zurueck = true;
    }
    await c.query('COMMIT');
  } catch (err) {
    await c.query('ROLLBACK').catch(() => {});
    throw err;
  } finally { c.release(); }
  await auditLog({ actor, module: 'sekretariat', action: `stichprobe.${urteil}`, entityType: 'element', entityId: kennung,
    before: { status: zurueck ? 'abgelegt' : e?.status ?? null }, after: { status: e?.status ?? null }, source: 'dashboard' });
  {
    try {
      speichereKorrektur(zustand, { zeit, quelle: 'dashboard stichprobe', art: urteil === 'wichtig' ? 'fehler' : 'bestaetigt', bezug: [kennung], element: kennung,
        befund: `Post „${String(e.titel ?? '').slice(0, 100)}“ von ${e.von || 'unbekannt'} ${urteil === 'wichtig' ? 'wurde zu Unrecht still abgelegt (Owner: doch wichtig)' : 'ist zu Recht still abgelegt (Owner bestätigt)'}.`,
        ...(urteil === 'richtig' ? { entscheidung: 'unwichtig' as const } : {}) });
    } catch (err: any) { console.error(`[sekretariat] Lernschleife Stichprobe ${kennung}: ${String(err?.message ?? err).slice(0, 120)}`); }
  }
  if (zurueck) await schreibeAbbild(zustand);
  return { ok: true, element: kennung, urteil, inListe: zurueck };
}

// ── Spam (Owner 22.12.2026 16:56/16:57) ───────────────────────────────────────────────────────────────

/** Höchstdauer der Netz- und Postfachschritte nach dem Klick; danach gilt der Schritt als nicht erledigt. */
const SPAM_ZEIT_MS = 40_000;
const mitFrist = <T>(p: Promise<T>, ersatz: T, ms = SPAM_ZEIT_MS): Promise<T> =>
  Promise.race([p.catch(() => ersatz), new Promise<T>((r) => setTimeout(() => r(ersatz), ms))]);

/**
 * Abmelden (eigene Postfächer), Spam-Liste schreiben, Mail in den Spam-Ordner. Wirft nicht.
 * Wege der Reihe nach (Owner 22.12.2026 16:59): a) Ein-Klick-HTTPS, c) Abmelde-Mail an die mailto-Adresse (abmelde-mail.ts,
 * einzige Sendefunktion), b) HTTPS ohne Ein-Klick; der erste Erfolg zählt. Danach in jedem Fall Sperre.
 */
/** Köpfe vor der Spam-Entscheidung lesen (nur lesend, mit Frist): geklickte Mail und bis zu 25 offene Mails desselben Absenders. */
async function spamKoepfeHolen(kennung: string, holen: (e: ElementStand) => Promise<AbmeldeKopf>): Promise<{ umfang: SpamUmfang; kopf: AbmeldeKopf | null; massen: Set<string> }> {
  const { rows } = await query<{ daten: ElementStand }>('SELECT daten FROM sek_elemente WHERE id = $1', [kennung]);
  const e = rows[0]?.daten as any;
  const adresse = e ? absenderAdresse(e.von) : null;
  if (!e || e.typ !== 'mail' || !adresse) return { umfang: 'werbung', kopf: null, massen: new Set() };
  const lies = (x: ElementStand) => mitFrist(holen(x).catch(() => null), null as AbmeldeKopf | null);
  const { rows: mit } = await query<{ daten: ElementStand }>(`SELECT daten FROM sek_elemente WHERE id <> $1 AND coalesce(vorgang, '') = '' AND daten->>'von' ILIKE $2
      AND daten->>'status' IN ('netz','wartet','erfasst','fehler') AND daten->>'typ' = 'mail' LIMIT 25`, [kennung, `%${adresse.replace(/[%_\\]/g, (x) => `\\${x}`)}%`]);
  const andere = mit.map((r) => r.daten).filter((x: any) => absenderAdresse(x.von) === adresse);
  const [kopf, ...koepfe] = await Promise.all([lies(e), ...andere.map(lies)]);
  const massen = new Set(andere.filter((_, i) => istMassenversand(koepfe[i] ? { 'list-unsubscribe': koepfe[i]!.listUnsubscribe ?? '' } : null)).map((x) => x.kennung));
  /* Kopf gelesen und ohne Abmelde-Kopf → ganz; mit Abmelde-Kopf oder unlesbar → nur Werbung. */
  const umfang: SpamUmfang = kopf && !String(kopf.listUnsubscribe ?? '').trim() ? 'ganz' : 'werbung';
  return { umfang, kopf, massen };
}

export async function spamAusfuehren(zustand: string, e: ElementStand, adresse: string, actor: string, zeit: string,
  o: { kopf?: typeof abmeldeKopf; abmelden?: typeof abmelden; ordner?: typeof spamOrdner; abmeldeMail?: typeof sendeAbmeldeMail; umfang?: SpamUmfang } = {}): Promise<{ satz: string; eintrag: SpamEintrag }> {
  const eigen = istEigenesPostfach(e.quelle);
  let abmeldung: SpamEintrag['abmeldung'] = { ergebnis: 'fremdes-postfach', variante: null, zeit };
  let verschoben = 'fremdes Postfach';
  let abmeldeMail: SpamEintrag['abmeldeMail'];
  if (eigen) {
    const kopfHolen = o.kopf ?? abmeldeKopf;
    const [kopf, ordner] = await Promise.all([
      mitFrist(kopfHolen(e).then((k) => ({ k, fehler: null as string | null })), { k: null, fehler: 'Zeitüberschreitung' } as any)
        .catch((x: any) => ({ k: null, fehler: String(x?.message ?? x).slice(0, 80) })),
      mitFrist((o.ordner ?? spamOrdner)(e, 'hin'), 'nicht möglich: Zeitüberschreitung'),
    ]);
    verschoben = ordner;
    if (!kopf.k) abmeldung = { ergebnis: 'nicht-moeglich', variante: null, zeit, hinweis: `Kopf nicht lesbar: ${kopf.fehler ?? 'unbekannt'}` };
    else {
      const weg = abmeldeWeg(kopf.k);
      const versuche: AbmeldeVariante[] = weg.variante === 'd' ? [] : [
        ...(weg.variante === 'a' ? ['a' as const] : []), ...(weg.mailto ? ['c' as const] : []), ...(weg.url ? ['b' as const] : [])];
      abmeldung = { ergebnis: 'nicht-moeglich', variante: 'd', zeit, hinweis: 'kein Abmelde-Kopf' };
      const gruende: string[] = [];
      for (const v of versuche) {
        if (v === 'c') {
          const m: AbmeldeMailErgebnis = await mitFrist((o.abmeldeMail ?? sendeAbmeldeMail)(zustand, e.kennung, actor, { kopf: async () => kopf.k! }),
            { gesendet: false, grund: 'Zeitüberschreitung' }).catch((x: any) => ({ gesendet: false, grund: String(x?.message ?? x).slice(0, 80) }));
          if (m.gesendet) {
            abmeldeMail = { zeit: new Date().toISOString(), an: m.an!, postfach: m.postfach! };
            abmeldung = { ergebnis: 'mail-gesendet', variante: 'c', zeit: abmeldeMail.zeit, hinweis: `Abmelde-Mail an ${m.an} aus ${m.postfach}` };
            break;
          }
          gruende.push(`Mail: ${m.grund}`);
          abmeldung = { ergebnis: 'nur-mail', variante: 'c', zeit, hinweis: gruende.join('; ') };
          continue;
        }
        const a = await mitFrist((o.abmelden ?? abmelden)({ variante: v, url: weg.url }), { ergebnis: 'fehlgeschlagen' as const, hinweis: 'Zeitüberschreitung' });
        abmeldung = { ergebnis: a.ergebnis, variante: v, zeit: new Date().toISOString(), ...(a.code ? { code: a.code } : {}),
          ...(a.hinweis || gruende.length ? { hinweis: [...gruende, a.hinweis].filter(Boolean).join('; ') } : {}) };
        if (a.ergebnis === 'abgemeldet') break;
        gruende.push(`${v === 'a' ? 'Ein-Klick' : 'HTTPS'}: ${a.hinweis ?? a.ergebnis}`);
      }
    }
  }
  const frueher = ladeSpam(zustand).find((x) => x.adresse === adresse);
  /* Einmal „ganz“ bleibt ganz (der Owner hat schon Post ohne Abmelde-Kopf als Spam markiert). */
  const umfang: SpamUmfang = frueher && umfangVon(frueher) === 'ganz' ? 'ganz' : o.umfang ?? 'werbung';
  const eintrag: SpamEintrag = { adresse, seit: zeit, von: actor, element: e.kennung, quelle: e.quelle, titel: e.titel.slice(0, 140), eigenesPostfach: eigen, abmeldung, verschoben,
    umfang, ...(abmeldeMail ? { abmeldeMail } : {}) };
  const liste = ladeSpam(zustand).filter((x) => x.adresse !== adresse);
  speichereSpam(zustand, [eintrag, ...liste]);
  await auditLog({ actor, module: 'sekretariat', action: 'spam.sperren', entityType: 'absender', entityId: adresse,
    after: { umfang, abmeldung: abmeldung.ergebnis, variante: abmeldung.variante, code: abmeldung.code ?? null, verschoben, abmeldeMail: abmeldeMail ?? null }, source: 'dashboard' }).catch(() => {});
  return { satz: spamSatz(eintrag), eintrag };
}

/**
 * „Kein Spam“: Absender von der Liste, seine Post zurück in die normale Bewertung — die geklickte Mail und die mit ihr
 * abgelegte Post auf den Stand davor, still abgelegte Post des Stundenlaufs (noch ohne KI) wartet auf die nächste Bewertung.
 * Die geklickte Mail kommt aus dem Spam-Ordner zurück in den Posteingang, wenn sie dorthin verschoben worden war.
 */
export async function keinSpam(zustand: string, adresseRoh: string, actor: string, jetzt = new Date(), o: { ordner?: typeof spamOrdner } = {}) {
  const adresse = absenderAdresse(adresseRoh);
  if (!adresse) throw new ZuordnenFehler(400, 'ADRESSE_FEHLT', 'Absenderadresse fehlt');
  const liste = ladeSpam(zustand);
  const eintrag = liste.find((x) => x.adresse === adresse);
  if (!eintrag) throw new ZuordnenFehler(404, 'NICHT_GESPERRT', 'Absender steht nicht auf der Spam-Liste');
  const zeit = jetzt.toISOString();
  const c = await getClient();
  let zurueck = 0;
  let geklickt: ElementStand | null = null;
  try {
    await c.query('BEGIN');
    const { rows } = await c.query(`SELECT daten FROM sek_elemente WHERE daten->>'von' ILIKE $1
        AND (daten->'ownerEntscheidung'->>'art' = 'spam' OR daten->>'vorfilter' = 'Spam') FOR UPDATE`, [`%${adresse.replace(/[%_\\]/g, (x) => `\\${x}`)}%`]);
    for (const r of rows) {
      const x = r.daten as any;
      if (absenderAdresse(x.von) !== adresse) continue;
      const vorher = x.ownerVorher as { status: ElementStand['status']; begruendung: string } | undefined;
      if (x.ownerEntscheidung?.art === 'spam') {
        x.ownerFrueher = [...(x.ownerFrueher ?? []), { ...x.ownerEntscheidung, zurueck: zeit, durch: actor }].slice(-10);
        delete x.ownerEntscheidung;
        if (x.kennung === eintrag.element) geklickt = x;
      }
      if (vorher) Object.assign(x, { status: vorher.status, begruendung: vorher.begruendung });
      else if (x.wartend) Object.assign(x, { status: 'wartet', begruendung: 'Kein Spam (Owner) – wartet auf Bewertung' });
      else Object.assign(x, { status: 'netz', begruendung: 'Kein Spam (Owner) – bitte prüfen' });
      delete x.ownerVorher; delete x.vorfilter; delete x.spamVon;
      await schreibeElementZeileIn(c as any, x);
      zurueck++;
    }
    await c.query('COMMIT');
  } catch (err) {
    await c.query('ROLLBACK').catch(() => {});
    throw err;
  } finally { c.release(); }
  speichereSpam(zustand, ladeSpam(zustand).filter((x) => x.adresse !== adresse));
  let postfach: string | null = null;
  if (geklickt && eintrag.verschoben === 'ja') postfach = await mitFrist((o.ordner ?? spamOrdner)(geklickt, 'zurueck'), 'nicht möglich: Zeitüberschreitung');
  await auditLog({ actor, module: 'sekretariat', action: 'spam.aufheben', entityType: 'absender', entityId: adresse, after: { zurueck, postfach }, source: 'dashboard' }).catch(() => {});
  try {
    fs.mkdirSync(zustand, { recursive: true });
    fs.appendFileSync(entscheidungenDatei(zustand), JSON.stringify({ zeit, element: eintrag.element, von: actor, entscheidung: { art: 'kein-spam', adresse } }) + '\n');
    speichereKorrektur(zustand, { zeit, quelle: 'dashboard spam', art: 'fehler', bezug: [eintrag.element], element: eintrag.element,
      befund: `Post von ${adresse} ist kein Spam (Owner nahm die Sperre zurück).` });
  } catch (err: any) { console.error(`[sekretariat] Lernschleife kein Spam ${adresse}: ${String(err?.message ?? err).slice(0, 120)}`); }
  await schreibeAbbild(zustand);
  return { ok: true, adresse, zurueck, ...(postfach ? { postfach } : {}) };
}
