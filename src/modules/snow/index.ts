/**
 * snow — Global Snow Monitor (Owner-Auftrag 30.11.2026).
 *
 * Eigenständiges Fachmodul: Datenerfassung (Open-Meteo, SNOTEL, SLF, JMA,
 * EAWS/avalanche.org/Avalanche Canada, NOAA CPC, ERA5), Bewertung,
 * Powder Alerts, Snow Briefing, Dashboard-Routen. Eigene Tabellen snow_*.
 * Architektur und Betrieb: docs/snow-monitor.md.
 *
 * Nur die hier exportierten Namen dürfen von außerhalb des Moduls verwendet
 * werden (ESLint-Regel no-deep-module-import).
 */
import path from 'node:path';
import { MODUL_ORDNER } from './stammdaten.js';

export const SNOW_MIGRATIONEN = path.join(MODUL_ORDNER, 'migrations');

export { registerSnowHttpRoutes } from './routes.js';
export { planlauf, klimaLauf, versendeAlarme, DASHBOARD_SNOW_URL } from './lauf.js';
export type { LaufOptionen, Ergebnis } from './lauf.js';
export { erstelleUndZustellen } from './briefing.js';
export { ladeEinstellungen } from './einstellungen.js';
export type { SnowEinstellungen } from './einstellungen.js';
export { offeneBriefingZeile, markiereImMorgenbriefing } from './store.js';
