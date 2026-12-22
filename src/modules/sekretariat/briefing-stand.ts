/**
 * sekretariat/briefing-stand — „Jetzt handeln“ und „Für Sie“ im Briefing aus dem Sekretariat.
 *
 * ANLASS (Owner 22.12.2026 07:26 zum Morgenbriefing): „Sowohl das Jetzt handeln als auch die offenen Entscheidungen
 * sind doch weitestgehend falsch … Mir scheint hier der Zusammenhang mit dem Sekretariat irgendwo verloren gegangen
 * zu sein.“ Befund: Das Briefing las Fristen aus dem Datei-Abbild `vorgaenge.json` (jede nicht erledigte Frist,
 * auch bei Vorgängen, die auf Dritte warten), dazu NK-/Objektfristen, Fuhrpark und Integrationen aus eigenen
 * Tabellen. Die Sekretariat-Regeln „wartet mit Termin“ und „Nachfrist“ (warten.ts) galten dort nicht.
 *
 * Jetzt: dieselbe Quelle und dieselbe Einteilung wie der Reiter Sekretariat im Dashboard (`akte.liste`, Ansicht
 * je Vorgang über `ansichtVon`). Ins Briefing kommt nur
 *   - „Für Sie“ mit Frist heute, überfällig oder in höchstens HANDELN_TAGE Tagen;
 *   - „Wartet“, wenn der Wartetermin (bei angekündigter Zahlung plus Nachfrist) erreicht ist und der Stundenlauf
 *     den Vorgang noch nicht geweckt hat;
 *   - „Ruhend“, wenn das Wiedervorlagedatum erreicht ist, oder eine Frist VOR dem Wiedervorlagedatum fällig wird
 *     („ruht, aber Frist“, Owner-Freigabe 15.12.2026 23:01, Punkt 4);
 *   - nie Erledigtes, „In Arbeit“ (cc arbeitet), „Kenntnis“ oder „Weitere offen“.
 * Die Zählerzeile nennt die Zahl „Für Sie“ wie das Dashboard.
 *
 * Reine Auswahl in `briefingAuswahl` (getestet), Abruf in `briefingStand`.
 */
import { query } from '../../shared/db/index.js';
import { liste, type ListenZeile } from './akte.js';

/** Fällig heißt: heute, überfällig oder in höchstens so vielen Tagen (wie „Jetzt handeln“ bisher). */
export const BRIEFING_HANDELN_TAGE = 2;
/** Überfällig seit mehr als so vielen Tagen: rückt in der Liste nach hinten (wie VERALTET_TAGE im Briefing). */
export const BRIEFING_VERALTET_TAGE = 14;
/** „neu“ in der Zählerzeile: in den letzten so vielen Stunden angelegt. */
export const BRIEFING_NEU_STUNDEN = 24;

/** Ein Punkt unter „Jetzt handeln“ — Form wie `HandelnFrist` (briefing/kurz.ts). */
export interface BriefingPunkt {
  kennung: string;
  /** Objektkürzel oder „Sekretariat“ */
  bereich: string;
  titel: string;
  /** JJJJ-MM-TT */
  termin: string;
  /** Tage bis zum Termin, negativ = überfällig */
  tage: number;
  freigabe?: string;
  veraltet?: boolean;
  /** Fingerabdruck für die Telegram-Diät (Änderung weckt einen ruhenden Punkt) */
  stand: string;
  /** woher der Punkt kommt — für Bericht und Test */
  grund: 'fuer-sie' | 'wartet-termin' | 'wiedervorlage' | 'ruht-aber-frist';
}

export interface BriefingStand {
  punkte: BriefingPunkt[];
  /** Zahl „Für Sie“ — dieselbe wie im Dashboard */
  fuerSie: number;
  /** davon mit Frist heute, überfällig oder in ≤ BRIEFING_HANDELN_TAGE Tagen */
  faellig: number;
  /** davon in den letzten BRIEFING_NEU_STUNDEN Stunden angelegt */
  neu: number;
  /** alle Zähler des Dashboards, für den Bericht */
  zaehler: Record<string, number>;
}

/** Zusatzangaben für wartende und ruhende Vorgänge, die `liste` nicht mitliefert. */
export interface WarteRuheDaten {
  kennung: string;
  fristen: Array<{ termin?: string; was?: string; erledigt?: unknown }>;
  warten: { termin?: string; art?: string; nachfristTage?: number; worauf?: string } | null;
  ruhen: { wiedervorlage?: string; bedingung?: string } | null;
}

const TAG_MS = 86_400_000;
const istTag = (s: unknown): s is string => /^\d{4}-\d{2}-\d{2}$/.test(String(s ?? ''));

export function tageBis(termin: string, heute: string): number {
  return Math.round((Date.parse(`${termin}T00:00:00Z`) - Date.parse(`${heute}T00:00:00Z`)) / TAG_MS);
}

export function plusTageTag(tag: string, n: number): string {
  return new Date(Date.parse(`${tag}T00:00:00Z`) + n * TAG_MS).toISOString().slice(0, 10);
}

const dm = (t: string) => `${t.slice(8, 10)}.${t.slice(5, 7)}.`;

/**
 * Wählt aus der Dashboard-Liste (alle Ansichten) die Punkte für „Jetzt handeln“ und zählt „Für Sie“.
 * `jetzt` nur für „neu“; `heute` ist der Kalendertag des Briefings (Berlin).
 */
export function briefingAuswahl(zeilen: ListenZeile[], zusatz: WarteRuheDaten[], heute: string, jetzt: Date, neuSeit?: Date): BriefingStand {
  const grenze = plusTageTag(heute, BRIEFING_HANDELN_TAGE);
  const zu = new Map(zusatz.map((z) => [z.kennung, z]));
  const punkte: BriefingPunkt[] = [];
  const punkt = (z: ListenZeile, termin: string, grund: BriefingPunkt['grund'], titel: string, freigabe?: string) => {
    const tage = tageBis(termin, heute);
    punkte.push({
      kennung: z.kennung, bereich: z.objekt || 'Sekretariat', titel, termin, tage, grund,
      stand: `${z.ansicht}|${z.schritt?.id ?? ''}|${z.schritt?.status ?? ''}|${termin}`,
      ...(freigabe ? { freigabe } : {}),
      ...(tage < -BRIEFING_VERALTET_TAGE ? { veraltet: true } : {}),
    });
  };

  const fuerSie = zeilen.filter((z) => z.ansicht === 'fuer-sie');
  let faellig = 0;
  for (const z of fuerSie) {
    const termin = z.frist ?? z.fristAbgelaufen;
    if (!istTag(termin) || termin > grenze) continue;
    faellig++;
    /* Freigabewort nur, wenn wirklich eine Freigabe offen ist (nicht bei „Ergebnis prüfen“ oder „Entwurf senden“). */
    const freigabe = z.schritt?.art === 'freigabe' && z.schritt?.status === 'offen' ? `Freigabe Vorgang ${z.kurz || z.kennung}` : undefined;
    punkt(z, termin, 'fuer-sie', z.titel, freigabe);
  }

  for (const z of zeilen) {
    const d = zu.get(z.kennung);
    if (z.ansicht === 'wartet' && d?.warten && istTag(d.warten.termin)) {
      /* Angekündigte Zahlung/Lastschrift: überfällig erst nach der Nachfrist (warten.ts, „go Lastschrift-Wartelogik“). */
      const faelligAb = d.warten.art ? plusTageTag(d.warten.termin, Number(d.warten.nachfristTage ?? 0)) : d.warten.termin;
      if (faelligAb <= heute) punkt(z, faelligAb, 'wartet-termin', `Nicht eingetroffen: ${d.warten.worauf || z.titel}`);
    }
    if (z.ansicht === 'ruhend' && d?.ruhen) {
      const bis = istTag(d.ruhen.wiedervorlage) ? d.ruhen.wiedervorlage : null;
      if (bis && bis <= heute) { punkt(z, bis, 'wiedervorlage', `Wiedervorlage: ${z.titel}`); continue; }
      /* „ruht, aber Frist“: nur eine Frist VOR dem Wiedervorlagedatum, nur die nächste, ab Fälligkeitsfenster. */
      const fr = (d.fristen ?? [])
        .filter((f) => !f?.erledigt && istTag(f?.termin) && (!bis || f.termin! < bis) && !/^wiedervorlage/i.test(String(f.was ?? '')))
        .sort((a, b) => a.termin!.localeCompare(b.termin!))[0];
      if (fr && fr.termin! <= grenze) punkt(z, fr.termin!, 'ruht-aber-frist', `ruht, aber Frist ${dm(fr.termin!)}: ${fr.was || z.titel}`);
    }
  }

  /* „neu“: seit `neuSeit` (abends: seit dem Morgenbriefing), sonst in den letzten BRIEFING_NEU_STUNDEN Stunden. */
  const ab = neuSeit ? neuSeit.getTime() : jetzt.getTime() - BRIEFING_NEU_STUNDEN * 3_600_000;
  const neu = fuerSie.filter((z) => Date.parse(z.erstellt) >= ab).length;
  return { punkte, fuerSie: fuerSie.length, faellig, neu, zaehler: {} };
}

/** Abruf: Dashboard-Liste (alle Ansichten) plus Warte-/Ruhedaten. Wirft bei DB-Ausfall. */
export async function briefingStand(heute: string, jetzt = new Date(), neuSeit?: Date): Promise<BriefingStand> {
  const l = await liste({ ansicht: 'alle' }, jetzt);
  const { rows } = await query<{ kennung: string; fristen: any; warten: any; ruhen: any }>(
    `SELECT daten->>'kennung' AS kennung, daten->'fristen' AS fristen, daten->'warten' AS warten, daten->'ruhen' AS ruhen
       FROM sek_vorgaenge WHERE status IN ('wartet', 'ruhend')`);
  const zusatz: WarteRuheDaten[] = rows.map((r) => ({
    kennung: r.kennung, fristen: Array.isArray(r.fristen) ? r.fristen : [],
    warten: r.warten && typeof r.warten === 'object' ? r.warten : null,
    ruhen: r.ruhen && typeof r.ruhen === 'object' ? r.ruhen : null,
  }));
  const stand = briefingAuswahl(l.vorgaenge as ListenZeile[], zusatz, heute, jetzt, neuSeit);
  return { ...stand, zaehler: l.zaehler };
}
