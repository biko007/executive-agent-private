/**
 * familie — öffentliche Schnittstelle (Owner-Auftrag 29.11.2026 18:13).
 * Andere Module importieren nur von hier. Fachlogik in kern.ts, Route in routes.ts.
 */
export * from './kern.js';
export { registerFamilieHttpRoutes, ladeFamilienUebersicht } from './routes.js';
