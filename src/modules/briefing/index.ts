/**
 * briefing — Modulschnittstelle (Owner-Auftrag 26.10.2026).
 *
 * Morgenbriefing: Fehlerverhalten, Nachholen, neue Abschnitte (cc-Aufträge,
 * NK-Fristen, Banking, Trading, Reisen). Abendbriefing 21:00 nur über Telegram
 * (Mailversand am 27.10.2026 entfernt, Owner-Vorgabe). Ablage beider in der Tabelle `briefings` für
 * das Dashboard-Panel.
 *
 * Der Morgentext selbst entsteht weiterhin in index.ts (generateBriefingText),
 * weil Wetter, Postfach, Kalender und Gesundheit dort verdrahtet sind; die
 * neuen Abschnitte kommen von hier.
 *
 * Nur die hier exportierten Namen dürfen von außerhalb des Moduls verwendet
 * werden (ESLint-Regel no-deep-module-import).
 */
export {
  RUBRIK, tagMonat, tageZwischen, euro, ausfallZeile, alsTelegramHtml,
  ccEinordnung, ccAbschnittMorgen, ccAbschnittAbend,
  nkFristZeile, nkFristZeilen, nkAbschnitt, fristErledigtZeilen, VERALTET_TAGE,
  bankingAbschnitt, SALDO_ALT_STUNDEN,
  tradingZeilen, reisenAbschnitt, gewichtAlterZusatz,
  abendZeilen, ABEND_FRISTEN_TAGE, ccLoginZeile,
  zuordnungsAbschnitt, ZUORDNUNG_MAX, VORBRIEFING_ALT_MIN,
} from './abschnitte.js';
export type {
  CcReport, NkFrist, FristErledigt, KontoStand, TradingStatus, TradingTag, ReiseKurz, AbendDaten,
  CcLoginStand, VorbriefingStand,
} from './abschnitte.js';

export { naechsteAktion, aktionNachVerspaetung, minutenVon, NACHHOL_MINUTEN, NACHHOL_FENSTER_MINUTEN, MAX_VERSUCHE } from './planer.js';
export type { Aktion, Tagesstand } from './planer.js';

export {
  holeBriefing, speichereVersuch, markiereGesendet, markiereFehlerGemeldet,
  listeBriefings, istZugestellt, speichereZeitzone, leseZeitzonen, mitZeitzone, ZEITZONEN_DATEI,
} from './store.js';
export {
  astroOrtszeit, mondZeitenTeile, ortszeitHinweis, zoneAusOpenMeteo, zonenOffsetMin, ortsDatum, ortsMitternacht, BERLIN,
} from './ortszeit.js';
export type { OrtsZeitzone, AstroDaten } from './ortszeit.js';
export type { BriefingArt, BriefingStatus, BriefingEintrag } from './store.js';

export {
  leseCcReports, leseNkFristen, leseKonten, leseTradingStatus, leseTradingTagesbuch, leseReisen,
  REPORT_ABLAGEN,
  ERLEDIGT_DATEI, ladeErledigt, vermerkeErledigt, leseOffeneCcReports, pruefeOffeneAktionen,
  yahooPostfachStand, postfaecherVereint, leseVorbriefing, VORBRIEFING_DATEI,
  leseSekretariatFristen, leseVorgaengeErledigtSeit, leseOffeneZuordnungen, leseFaelligeEntscheidungen, SEKRETARIAT_VORGAENGE, SEKRETARIAT_VORLAUF_TAGE, leseFristenErledigt,
  leseCcLoginStand, leseReiseSegmente, leseReiseFluege, leseBankingHandlung, bankingHandlungZeilen, WOCHENCHECK_STAND, UNKLAR_ANZEIGE_STUNDEN,
} from './quellen.js';
export type { ErledigtEintrag, PostfachStand, ImapLesend } from './quellen.js';

export {
  AKTION_TAGE, AKTION_ZEILEN_MAX, istSendeAktion, mailZiele, betreffNormal, betreffKern, entwurfStand, berichtTag, offeneAktionen,
} from './aktionen.js';
export type { MailZiel, MailKurz, EntwurfStand, OffeneAktionen } from './aktionen.js';

export {
  HANDELN_TAGE, HANDELN_ZEILEN_MAX, ZUORDNUNG_KURZ_MAX, TERMINE_KURZ_MAX, CC_LOGIN_WARN_TAGE,
  MORGEN_ZEILEN_ZIEL, ABEND_ZEILEN_ZIEL, DASHBOARD_URL, FRISTEN_URL, SEKRETARIAT_URL, FUER_SIE_URL, BANKING_URL,
  handelnZeile, handelnAbschnitt, zuordnungKurz, morgenKurzZeilen, abendKurzZeilen, ccHeuteZeilen,
  zeilenZahl, etappenAm, ccLoginKurz, istNkFrist, istInfoFrist, istCcFrist, NK_OBJEKTE,
  handelnSchluessel, handelnFaellig, sonneMondZeile, wetterMorgenZeile, bildunterschrift, sichtbareLaenge, CAPTION_MAX,
} from './kurz.js';
export type {
  KurzTermin, KurzEtappe, HandelnFrist, KurzWetter, MorgenKurzDaten, AbendKurzDaten,
  KurzAstro, KurzWetterMorgen, ZuordnungZaehler, HandelnOptionen,
} from './kurz.js';

/* Telegram-Diät (Owner-Freigabe 29.11.2026 22:05) */
export {
  DIAET_DATEI, ZOMBIE_MAX, STAFFEL_MONTAG_WOCHEN, leseDiaet, schreibeDiaet, zombieAuswahl, handelnGezeigt, zaehleGezeigt,
  ruhendeListe, zuordnungNeu, zuordnungGezeigtNeu, morgenVon, diaetVorhanden, grundstandDiaet,
} from './diaet.js';
export type { DiaetStand, HandelnZaehler, MorgenStand } from './diaet.js';
export {
  DASHBOARD_PUBLIC, BILD_BREITE, BILD_HOEHE, tageslichtKopf, tageslichtHtml, rendereTageslicht, minutenVonUhrzeit, zustellenMitBild,
} from './tageslicht-bild.js';

export {
  HEIMAT, VORLAUF_MINUTEN, VORLAUF_SPAETESTENS_MINUTEN, ZEITPLAN_DATEI, ZEITPLAN_ALT_STUNDEN,
  reiseFluege, aufenthalt, planEintrag, tagesplan, faelligerEintrag, faelligerVorlauf, zustellText, planZeile, ortsZoneVon,
  schreibeZeitplan, leseZeitplan, morgenNochGeplant,
} from './zeitplan.js';
export type { Aufenthalt, ReiseFluege, PlanEintrag, ZeitplanStand } from './zeitplan.js';

export { registerBriefingHttpRoutes } from './routes.js';
