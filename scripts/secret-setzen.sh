#!/usr/bin/env bash
# secret-setzen.sh — einen Schlüssel in ~/.config/openclaw/env setzen, OHNE dass der Wert
# durch den Chat, die Shell-Historie oder die Bildschirmausgabe läuft.
#
# Owner-Auftrag 29.11.2026 17:42 (Gmail-App-Passwort). Aufruf durch den Owner selbst:
#
#   ssh -t vps
#   cd ~/.openclaw/workspace/.openclaw/extensions/executive-agent
#   bash scripts/secret-setzen.sh GMAIL_USER
#   bash scripts/secret-setzen.sh GMAIL_APP_PASSWORD
#
# Ablauf: Eingabe ohne Echo, zweite Eingabe zur Kontrolle (nur bei *PASSWORD*/*SECRET*/*TOKEN*),
# Sicherung der env-Datei (env.bak-secret-<Zeit>, Rechte 600), Zeile ersetzen bzw. anhängen,
# Rechte 600, danach Neustart des Gateways (der liest env nur beim Start). Der Wert wird nie
# ausgegeben, nur seine Länge.
set -euo pipefail
umask 077

ENV_DATEI="${OPENCLAW_ENV_DATEI:-$HOME/.config/openclaw/env}"
SCHLUESSEL="${1:-}"

if [[ ! "$SCHLUESSEL" =~ ^[A-Z][A-Z0-9_]*$ ]]; then
  echo "Aufruf: bash scripts/secret-setzen.sh <SCHLÜSSEL>   (z. B. GMAIL_APP_PASSWORD)" >&2
  exit 2
fi
if [[ ! -f "$ENV_DATEI" ]]; then
  echo "env-Datei fehlt: $ENV_DATEI" >&2
  exit 2
fi
# mv würde einen Symlink durch eine normale Datei ersetzen — das Ziel bliebe alt.
if [[ -L "$ENV_DATEI" ]]; then
  echo "env-Datei ist ein Symlink — bitte direkt auf die Zieldatei anwenden (OPENCLAW_ENV_DATEI=…)." >&2
  exit 2
fi

geheim=0
[[ "$SCHLUESSEL" =~ (PASSWORD|SECRET|TOKEN|KEY) ]] && geheim=1

read -r -s -p "Wert für $SCHLUESSEL (wird nicht angezeigt): " WERT; echo
if (( geheim )); then
  read -r -s -p "Noch einmal zur Kontrolle: " WERT2; echo
  if [[ "$WERT" != "$WERT2" ]]; then echo "Die Eingaben stimmen nicht überein — nichts geändert." >&2; exit 1; fi
  unset WERT2
fi
# Google zeigt App-Passwörter in Vierergruppen mit Leerzeichen; IMAP braucht sie ohne.
if [[ "$SCHLUESSEL" == *APP_PASSWORD ]]; then WERT="${WERT//[[:space:]]/}"; fi
if [[ -z "$WERT" ]]; then echo "Leerer Wert — nichts geändert." >&2; exit 1; fi
if [[ "$WERT" == *$'\n'* ]]; then echo "Zeilenumbruch im Wert — nichts geändert." >&2; exit 1; fi
# Die env-Datei wird auch per `source` (Bash) und von systemd gelesen: Zeichen wie $ ` \ ' " ; oder
# Leerzeichen würden dort ausgewertet oder verändert. Nur unkritische Zeichen sind erlaubt.
if [[ ! "$WERT" =~ ^[A-Za-z0-9@._+:/=,-]+$ ]]; then
  echo "Der Wert enthält Zeichen, die in der env-Datei nicht sicher sind ($ \` \\ ' \" ; Leerzeichen …) — nichts geändert." >&2
  exit 1
fi

SICHERUNG="$ENV_DATEI.bak-secret-$(date +%Y%m%d-%H%M%S)"
cp -p "$ENV_DATEI" "$SICHERUNG"
chmod 600 "$SICHERUNG"

NEU="$(mktemp "$ENV_DATEI.neu.XXXXXX")"
# Bei Abbruch keine Klartext-Kopie liegen lassen (nach mv existiert sie nicht mehr, rm -f schadet nicht).
trap 'rm -f "$NEU"' EXIT
# Alte Zeile(n) dieses Schlüssels weglassen, dann neu anhängen. printf statt echo: keine Escape-Deutung.
grep -v -E "^${SCHLUESSEL}=" "$ENV_DATEI" > "$NEU" || true
printf '%s=%s\n' "$SCHLUESSEL" "$WERT" >> "$NEU"
chmod 600 "$NEU"
mv "$NEU" "$ENV_DATEI"
LAENGE=${#WERT}
unset WERT

echo "✅ $SCHLUESSEL gesetzt (${LAENGE} Zeichen). Sicherung: $SICHERUNG"
# Gmail vollständig? Dann erst einmal den Stundenlauf durchlaufen lassen, damit die Statusseite
# nach dem Gateway-Neustart nicht „noch nie erfolgreich“ = gestört meldet (Review 29.11.2026).
if [[ "$SCHLUESSEL" == GMAIL_* ]] && grep -q '^GMAIL_USER=.' "$ENV_DATEI" && grep -q '^GMAIL_APP_PASSWORD=.' "$ENV_DATEI"; then
  echo "Gmail ist vollständig eingetragen — erster Abruf läuft (kann einige Minuten dauern) …"
  if systemctl --user start neuheiten-stunde.service; then echo "Erster Gmail-Abruf beendet."; else echo "⚠️ Erster Abruf fehlgeschlagen — Details: journalctl --user -u neuheiten-stunde -n 30" >&2; fi
fi
if systemctl --user is-active --quiet openclaw-gateway.service; then
  systemctl --user restart openclaw-gateway.service && echo "Gateway neu gestartet (liest den Schlüssel ab jetzt)."
fi
echo "Der Stundenlauf (Minute 7) liest die env-Datei bei jedem Lauf neu."
