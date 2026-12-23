/**
 * regression-varianten — Prompt-Varianten nur für Messläufe des Regressionsskripts (Auftrag ki-mac-cloud-laeufe-folgepost,
 * 23.12.2026). Der produktive Prompt (`ki.ts` `systemBloecke`) und der KI-Stand bleiben unverändert: Die Variante hängt
 * sich als Hülle um den Modellclient und ergänzt den gesendeten Systemtext. Nur das Regressionsskript nutzt diese Datei.
 */
import type { KiClient } from './ki.js';

/** Letzter der fünf Grundsätze im produktiven Systemprompt; dahinter kommt der Zusatz. */
export const GRUNDSATZ_ANKER = '(5) Werbung, Newsletter und Benachrichtigungen ohne Handlungsbedarf sind nicht relevant.';

export const VARIANTEN: Record<string, string> = {
  /* Fehleranalyse 23.12.2026: „neu statt bestehend“, obwohl der richtige, meist erledigte Vorgang erster Kandidat war. */
  folgepost: '(6) Folgepost gehört zur Sache, nicht zum Status des Vorgangs: Neue Post zur selben Sache wie ein bestehender '
    + 'Vorgang ordnest du diesem Vorgang zu, auch wenn er erledigt ist oder ruht — etwa ein Folgebeleg oder eine Folgerechnung, '
    + 'eine Zahlungs-, Versand- oder Eingangsbestätigung, die Absage oder Änderung eines Termins, eine Rückfrage zur selben Sache. '
    + 'Einen neuen Vorgang legst du nur an, wenn die Sache selbst neu ist.',
};

/** Systemtext mit Zusatzgrundsatz; wirft, wenn der Anker fehlt (dann misst die Variante nichts). */
export function mitVariante(system: string | string[], variante: string): string | string[] {
  const zusatz = VARIANTEN[variante];
  if (!zusatz) throw new Error(`unbekannte Variante: ${variante}`);
  const bloecke = Array.isArray(system) ? [...system] : [system];
  const i = bloecke.findIndex((b) => b.includes(GRUNDSATZ_ANKER));
  if (i < 0) throw new Error('Variante: Grundsatz-Anker fehlt im Systemprompt');
  bloecke[i] = bloecke[i].replace(GRUNDSATZ_ANKER, `${GRUNDSATZ_ANKER} ${zusatz}`);
  return Array.isArray(system) ? bloecke : bloecke[0];
}

/** Hülle um einen Modellclient. */
export const varianteClient = (ki: KiClient, variante: string): KiClient => (system, nutzer) => ki(mitVariante(system, variante) as any, nutzer);
