/**
 * Trading-Pause (Owner-Entscheidung 29.11.2026 12:06):
 * „Mir gefällt das ganze Tradingkonzept nicht und ich habe aktuell keine Zeit dafür.
 *  Reiter im Dashboard ausblenden und das Thema aus der Kommunikation nehmen.
 *  Wiederaufnahme irgendwann nächstes Jahr.“
 *
 * Pause, kein Rückbau: Code und Daten bleiben. Ein Schalter in ~/.config/openclaw/env,
 * `TRADING_PAUSIERT=true`, nimmt Trading aus Briefing, Wochenbericht, Zustandsprüfung,
 * Smoke-Test und Statusseite. Fehlt der Schalter oder steht er auf etwas anderem, verhält
 * sich alles wie vor der Pause. Wiederanlauf: docs/SYSTEMHANDBUCH.md, „Trading pausiert“.
 */
export const TRADING_PAUSE_TEXT = 'pausiert (Owner-Entscheidung 29.11.2026)';

export function tradingPausiert(env: Record<string, string | undefined> = process.env): boolean {
  // Anführungszeichen zulassen: systemd entfernt sie, readEnvVar im Smoke-Test nicht (Review 29.11.).
  return /^["']?(1|true|ja|yes)["']?$/i.test(String(env.TRADING_PAUSIERT ?? '').trim());
}

/** Antwort der Telegram-Befehle /trade…, wenn der Trading-Dienst nicht antwortet. */
export function tradingNichtErreichbarText(env: Record<string, string | undefined> = process.env): string {
  return tradingPausiert(env)
    ? `⏸ Trading ist ${TRADING_PAUSE_TEXT}. Wiederanlauf siehe Systemhandbuch.`
    : '⚠️ Trading-Service nicht erreichbar.';
}
