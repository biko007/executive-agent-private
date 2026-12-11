/**
 * sekretariat/kalender — Frist, Termin oder Wiedervorlage zusätzlich im M365-Kalender, nur per Häkchen
 * (Owner 11.12.2026 10:42: „Ich möchte nicht generell ein Termin im Kalender anlegen. Aber gut wäre es ein
 * Häkchen zu haben, um es auch im M365-Kalender anzulegen.“).
 *
 * Regeln:
 *   - Ohne Häkchen kein Eintrag. Das Häkchen steht im Freigabefenster (Art d, an den Auftrag gebunden) und
 *     neben „Wiedervorlage“/„Ruhen lassen“ (sofort, serverseitig).
 *   - Kalender juergen.bickel@ (M365_USER), Schreibweg wie beim Reise-Import (Owner-Freigabe 07.11.2026).
 *   - Jeder Eintrag trägt die Markerzeile `bikosoc:sek:<vorgang>:<datum>`. Gibt es am Tag schon einen
 *     Eintrag mit diesem Marker, wird kein zweiter angelegt (Doppelklick, zweiter Auftrag).
 *   - Angefasst werden nur eigene Einträge mit Marker; dieses Modul löscht und ändert nichts.
 */
import { graphRequest } from '../../shared/m365/index.js';

export const MARKER_PRAEFIX = 'bikosoc:sek:';
export const DASHBOARD_LINK = 'https://app.bikobickel.de/dashboard/?tab=sekretariat&vorgang=';
/** Outlook-Erinnerung des Eintrags: einen Tag vorher. */
export const ERINNERUNG_MIN = 24 * 60;

export interface KalenderEingabe {
  kennung: string;
  kurz: string | null;
  titel: string;
  /** Text des Eintrags: nächster Schritt bzw. Wiedervorlage-Grund */
  text: string;
  /** JJJJ-MM-TT */
  datum: string;
  /** HH:MM Ortszeit Berlin; fehlt → ganztägig */
  uhrzeit?: string | null;
  /** Frist | Termin | Wiedervorlage */
  art: string;
}

export class KalenderFehler extends Error {
  constructor(public code: 'DATUM' | 'UHRZEIT' | 'ZUGANG', msg: string) { super(msg); }
}

export function markerZeile(kennung: string, datum: string): string { return `${MARKER_PRAEFIX}${kennung}:${datum}`; }

const folgetag = (d: string) => new Date(Date.parse(`${d}T12:00:00Z`) + 86_400_000).toISOString().slice(0, 10);

/** Graph-Nutzlast (rein, getestet). */
export function kalenderNutzlast(e: KalenderEingabe): Record<string, unknown> {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(e.datum)) throw new KalenderFehler('DATUM', 'Datum JJJJ-MM-TT fehlt');
  if (e.uhrzeit != null && e.uhrzeit !== '' && !/^([01]\d|2[0-3]):[0-5]\d$/.test(e.uhrzeit)) throw new KalenderFehler('UHRZEIT', 'Uhrzeit HH:MM ungültig');
  const link = `${DASHBOARD_LINK}${encodeURIComponent(e.kurz || e.kennung)}`;
  const text = [`${e.art}: ${e.text}`.slice(0, 3000), '', `Vorgang: ${e.kurz || e.kennung} – ${link}`, '', markerZeile(e.kennung, e.datum)].join('\n');
  const zone = 'W. Europe Standard Time';
  const zeit = e.uhrzeit
    ? (() => {
      const [h, m] = e.uhrzeit.split(':').map(Number);
      const ende = `${String(Math.min(h + 1, 23)).padStart(2, '0')}:${String(h + 1 > 23 ? 59 : m).padStart(2, '0')}`;
      return { isAllDay: false, start: { dateTime: `${e.datum}T${e.uhrzeit}:00`, timeZone: zone }, end: { dateTime: `${e.datum}T${ende}:00`, timeZone: zone } };
    })()
    : { isAllDay: true, start: { dateTime: `${e.datum}T00:00:00`, timeZone: zone }, end: { dateTime: `${folgetag(e.datum)}T00:00:00`, timeZone: zone } };
  return {
    subject: `${e.art}: ${e.titel}`.slice(0, 250),
    body: { contentType: 'text', content: text },
    showAs: 'free',
    isReminderOn: true,
    reminderMinutesBeforeStart: ERINNERUNG_MIN,
    categories: ['Sekretariat'],
    ...zeit,
  };
}

export interface SekKalenderApi {
  /** Einträge am Tag (Berlin) mit Text; der Aufrufer prüft den Marker. */
  amTag(datum: string): Promise<Array<{ id: string; text: string }>>;
  anlegen(nutzlast: Record<string, unknown>): Promise<string>;
}

export interface KalenderErgebnis { ok: true; id: string; neu: boolean; datum: string }

/** Legt den Eintrag an, wenn es am Tag keinen mit demselben Marker gibt. */
export async function kalenderEintragen(e: KalenderEingabe, api: SekKalenderApi): Promise<KalenderErgebnis> {
  const nutzlast = kalenderNutzlast(e);
  const marker = markerZeile(e.kennung, e.datum);
  const da = (await api.amTag(e.datum)).find((x) => String(x.text).replace(/<[^>]+>/g, ' ').includes(marker));
  if (da) return { ok: true, id: da.id, neu: false, datum: e.datum };
  return { ok: true, id: await api.anlegen(nutzlast), neu: true, datum: e.datum };
}

/** Graph-Weg (Kalender M365_USER). Null, wenn der Zugang fehlt. */
export function graphSekKalender(env: Record<string, string | undefined> = process.env): SekKalenderApi | null {
  const t = env.M365_TENANT_ID ?? '', c = env.M365_CLIENT_ID ?? '', s = env.M365_CLIENT_SECRET ?? '', u = env.M365_USER ?? '';
  if (!t || !c || !s || !u) return null;
  const basis = `https://graph.microsoft.com/v1.0/users/${encodeURIComponent(u)}`;
  return {
    async amTag(datum) {
      /* Berlin-Tag großzügig in UTC: Vortag 20:00 bis Folgetag 04:00 — der Marker entscheidet, nicht die Zeit. */
      const von = new Date(Date.parse(`${datum}T00:00:00Z`) - 4 * 3600_000).toISOString();
      const bis = new Date(Date.parse(`${datum}T00:00:00Z`) + 28 * 3600_000).toISOString();
      const j: any = await graphRequest(t, c, s, 'GET',
        `${basis}/calendarView?startDateTime=${encodeURIComponent(von)}&endDateTime=${encodeURIComponent(bis)}&$select=id,body&$top=200`);
      return (j?.value ?? []).map((x: any) => ({ id: String(x.id), text: String(x.body?.content ?? '') }));
    },
    async anlegen(p) { return String((await graphRequest(t, c, s, 'POST', `${basis}/events`, p))?.id); },
  };
}
