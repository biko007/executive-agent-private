/**
 * reiseteilnehmer — Register der Reiseteilnehmer mit Pass- und Vielfliegerdaten
 * (Owner-Auftrag 05.12.2026). Nur Dateiablage auf dem Server, nur über das
 * Dashboard erreichbar; nie an Telegram, Briefing, Reports, Dropbox oder KI.
 *
 * Nur die hier exportierten Namen dürfen von außerhalb des Moduls verwendet
 * werden (ESLint-Regel no-deep-module-import).
 */
export { registerReiseteilnehmerHttpRoutes } from './routes.js';
