/**
 * sekretariat — Neuheiten verstehen und zu Vorgängen verknüpfen.
 *
 * Spec Neuheiten-Sekretariat v1 (Owner-Freigabe 27.10.2026, 12:11), Bau
 * Stufe 1: Verstehen (KI mit Kontext), Verknüpfen (Vorgänge), Statuskette,
 * zweites Netz, Nicht-relevant-Ablage, Kostenprotokoll. Vorbereiten und
 * Nachhalten (Ausführung der Schritte, Dashboard, Eskalation, Lernschleife)
 * sind Stufe 2.
 */
export { ARTEN, VORSCHLAEGE, VORSCHLAG_TEXT, pruefeBewertung, SCHEMA_TEXT } from './schema.js';
export type { Bewertung, Art, Vorschlag } from './schema.js';
export { vorfilter, zweitesNetz, istFamilie } from './element.js';
export type { Element, NetzTreffer } from './element.js';
export { anthropicClient, bewerteMitKi, systemPrompt, systemBloecke, systemBloeckeApi, nutzerPrompt, ohneDropboxAblage, maskiereBewertung, kostenUsd, ohneZugangsdaten } from './ki.js';
export type { Kontext, KiClient, KiAntwort } from './ki.js';
export { ladeKontext, OWNER_VORGABEN } from './kontext.js';
export {
  verarbeite, ladeSpeicher, vorgangsListe, vorgangPerThread, aufrufeLetzteStunde, vorgangKennung, vorschlagKurz,
} from './lauf.js';
export type { ElementStand, Vorgang, LaufErgebnis, Zaehler, SekretariatDeps } from './lauf.js';
export type { DringendMerker } from './bericht.js';
export { vorgangsFrist } from './lauf.js';
export { zahlungsplaeneAktualisieren, zahlungsliste, zahlungsZeile, bildeListe, type Zahlungsliste, type Zahlungsplan } from './zahlungslauf.js';
export { ladeKorrekturen, speichereKorrektur, korrekturZeilen, passendeKorrekturen, fallbezogen, wendeAn } from './korrektur.js';
export type { Korrektur } from './korrektur.js';
export { stundenReportSekretariat, telegramZeilen, dringendZeilen, dringendAuswahl, dringendGrundstand, betraegeVon, BETRAG_UNPLAUSIBEL, DRINGEND_TAGE, DRINGEND_BETRAG, vorgangsZeilen, vorgangsTabelle, vorgangZelle, freigabeZeilen, einzelTabelle, elementKurz } from './bericht.js';
export {
  KURZ_MAX, ohneUmlaute, vergleichsSchluessel, kurzAusTitel, kurzGeglaettet, eindeutigeKurz, vergibKurz, anzeigeName,
  loeseFreigabe, freigabeRueckmeldung,
} from './kurz.js';
export type { FreigabeErgebnis } from './kurz.js';
export { zuordnungsFragen, vorgaengeSeitVorlauf, SAMMEL_STUNDEN, VORBRIEFING_DECKEL_USD } from './vorbriefing.js';
/* Hans Dampf (Bauauftrag 15.12.2026): Anträge aus dem Gespräch gehen über dieselben Wege wie das Dashboard. */
export { ereignis as aktenEreignis, vorschau as aktenVorschau, freigeben as aktenFreigeben, standardUmgebung as aktenUmgebung, AkteFehler, EREIGNIS_ARTEN } from './akte.js';
export { hansDampfText, HANS_DAMPF_MAX_ZEICHEN } from './hans-dampf.js';
export { wartegruende, wartegrundVon, type Wartegrund } from './wartegrund.js';
/* Entwurfsregister und nicht zugeordnete gesendete Mails (Owner 17.12.2026, Erkennung reparieren). */
export { vermerkeEntwurf, ladeEntwurfRegister, ladeOffeneEigene, type RegistrierterEntwurf, type OffeneEigeneMail } from './gesendet.js';
/* „Mein Jahr“ (Owner 30.12.2026): dieselben Umsatzzeilen und Regeln wie die Privatausgaben-Auswertung, dieselbe Liste der
   automatisch gebuchten Belege — nur gelesen, keine zweite Logik. */
export { privatausgaben, ladeZeilen as privatZeilen, einordnen as privatEinordnen, kategorien as privatKategorien } from './privatausgaben.js';
export { autoBuchungen } from './belegautomatik.js';
