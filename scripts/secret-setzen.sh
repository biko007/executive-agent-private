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
# Zeichen statt Bytes zählen (Position/Codepunkt in Fehlermeldungen), unabhängig vom ssh-Client.
export LC_ALL=C.UTF-8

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

# Eingaben vom Telefon (Blink/iOS über ssh -t) bringen oft ein \r oder Leerzeichen am Rand mit:
# beides wird entfernt (bei beiden Eingaben, vor dem Vergleich) und nur als Anzahl gemeldet (Owner 08.12.2026).
bereinige() {
  local w="${1//$'\r'/}"
  w="${w#"${w%%[![:space:]]*}"}"
  printf '%s' "${w%"${w##*[![:space:]]}"}"
}
read -r -s -p "Wert für $SCHLUESSEL (wird nicht angezeigt): " WERT; echo
ROH_LAENGE=${#WERT}
WERT="$(bereinige "$WERT")"
if (( geheim )); then
  read -r -s -p "Noch einmal zur Kontrolle: " WERT2; echo
  WERT2="$(bereinige "$WERT2")"
  if [[ "$WERT" != "$WERT2" ]]; then echo "Die Eingaben stimmen nicht überein — nichts geändert." >&2; exit 1; fi
  unset WERT2
fi
ENTFERNT=$(( ROH_LAENGE - ${#WERT} ))
if (( ENTFERNT > 0 )); then echo "Hinweis: ${ENTFERNT} Leer-/Steuerzeichen (z. B. Zeilenende vom Telefon) entfernt."; fi
# Google zeigt App-Passwörter in Vierergruppen mit Leerzeichen; IMAP braucht sie ohne.
if [[ "$SCHLUESSEL" == *APP_PASSWORD ]]; then WERT="${WERT//[[:space:]]/}"; fi
if [[ -z "$WERT" ]]; then echo "Leerer Wert — nichts geändert." >&2; exit 1; fi

# Prüfung Zeichen für Zeichen. Gemeldet wird nur Art und Position, nie der Wert selbst.
# Erlaubt ist jedes druckbare ASCII-Zeichen außer dem einfachen Anführungszeichen (siehe unten).
fehler=""
for (( i=0; i<${#WERT}; i++ )); do
  z="${WERT:i:1}"; pos=$(( i + 1 ))
  code=$(printf '%d' "'$z" 2>/dev/null || echo 0)
  if (( code > 126 )); then
    fehler="Nicht-ASCII-Zeichen an Position ${pos} ($(printf 'U+%04X' "$code")) — z. B. ein Telefon-Sonderzeichen statt des normalen Zeichens. Bitte das Zeichen über die normale Tastatur (nicht Vorschlagsleiste) eingeben."
    break
  elif (( code < 32 || code == 127 )); then
    fehler="Steuerzeichen an Position ${pos} ($(printf 'U+%04X' "$code"))."
    break
  elif [[ "$z" == "'" ]]; then
    fehler="Einfaches Anführungszeichen (') an Position ${pos} — dieses eine Zeichen kann die env-Datei nicht sicher speichern. Bitte einen Wert ohne ' wählen (bei GMX: Passwort ändern)."
    break
  fi
done
if [[ -n "$fehler" ]]; then echo "$fehler Nichts geändert." >&2; exit 1; fi

# Speicherform: Werte aus unkritischen Zeichen wie bisher ohne Anführungszeichen; alles andere
# (! $ ` \ " ; # Leerzeichen …) in einfachen Anführungszeichen. So lesen ihn `source` (Bash) und
# systemd (EnvironmentFile) beide wörtlich — geprüft am 08.12.2026, Test secret-setzen.test.ts.
if [[ "$WERT" =~ ^[A-Za-z0-9@._+:/=,-]+$ ]]; then ZEILE_WERT="$WERT"; else ZEILE_WERT="'$WERT'"; fi

SICHERUNG="$ENV_DATEI.bak-secret-$(date +%Y%m%d-%H%M%S)"
cp -p "$ENV_DATEI" "$SICHERUNG"
chmod 600 "$SICHERUNG"

NEU="$(mktemp "$ENV_DATEI.neu.XXXXXX")"
# Bei Abbruch keine Klartext-Kopie liegen lassen (nach mv existiert sie nicht mehr, rm -f schadet nicht).
trap 'rm -f "$NEU"' EXIT
# Alte Zeile(n) dieses Schlüssels weglassen, dann neu anhängen. printf statt echo: keine Escape-Deutung.
grep -v -E "^${SCHLUESSEL}=" "$ENV_DATEI" > "$NEU" || true
printf '%s=%s\n' "$SCHLUESSEL" "$ZEILE_WERT" >> "$NEU"
chmod 600 "$NEU"
mv "$NEU" "$ENV_DATEI"
LAENGE=${#WERT}
unset WERT ZEILE_WERT

echo "✅ $SCHLUESSEL gesetzt (${LAENGE} Zeichen). Sicherung: $SICHERUNG"
# Nur für den Test (secret-setzen.test.ts): keine Dienste anstoßen.
if [[ "${SECRET_SETZEN_OHNE_DIENSTE:-}" == 1 ]]; then exit 0; fi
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
