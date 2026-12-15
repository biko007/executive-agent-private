# Hans Dampf – Modell, Abrechnung, Rückweg (Stand 15.12.2026)

Eine Stelle: `scripts/hans-dampf-konfig.ts` (executive-agent). Es schreibt `~/.openclaw/openclaw.json`,
legt vorher eine Sicherung an und startet das Gateway neu. Geheimnisse stehen nie in der Datei.

| Was | Befehl |
|---|---|
| Stand anzeigen | `bun run scripts/hans-dampf-konfig.ts zeigen` |
| Opus 5.5 über eigenen API-Schlüssel (Standard ab 15.12.2026) | `bun run scripts/hans-dampf-konfig.ts an` |
| Opus 5.5 über das Max-Abo | `bun run scripts/hans-dampf-konfig.ts abo` und `HD_ABRECHNUNG=abo` in env |
| Alter Zustand (gpt-5.6-sol, ohne Grenzen) | `bun run scripts/hans-dampf-konfig.ts aus` |

- **Schlüssel:** `HD_ANTHROPIC_API_KEY` (Owner setzt ihn: `bash scripts/secret-setzen.sh HD_ANTHROPIC_API_KEY`,
  danach `… konfig.ts an`). Fehlt er, nimmt das Skript den Plugin-Schlüssel `ANTHROPIC_API_KEY`.
- **Abo:** braucht Node 24 und OpenClaw 2026.12.12 (Paket 2). Vorher nicht umschalten. Beim Abo geht der Vermittler
  nicht mit; ob 2026.12.12 den Opus-400-Befund selbst löst, ist vor dem Wechsel im Testbot zu prüfen.
- **Kosten:** `hd_kosten.abrechnung` = `abo`, wenn `HD_ABRECHNUNG=abo` gesetzt ist oder die Laufzeit claude-cli meldet.
- **Rückweg in Minuten:** `bun run scripts/hans-dampf-konfig.ts aus` (oder Sicherung
  `~/.openclaw/openclaw.json.vor-hans-dampf-20261215` zurückkopieren und `systemctl --user restart openclaw-gateway`).
  Nicht zurückgedreht: Tabellen `hd_*` und ihre Daten, abgelegte Dateien, Mailentwürfe, Vorgangsereignisse.
