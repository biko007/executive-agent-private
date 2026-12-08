#!/usr/bin/env bash
# gmx-einrichten.sh — GMX-Postfach der Eltern (klaus.bickel@gmx.de / waltraud.bickel@gmx.de, ein Login)
# in die Postfachüberwachung aufnehmen. Owner-Auftrag 08.12.2026 09:37.
#
# Aufruf durch den Owner selbst (Claude/Chat sieht die Zugangsdaten nie):
#
#   ssh -t vps
#   cd ~/.openclaw/workspace/.openclaw/extensions/executive-agent
#   bash scripts/gmx-einrichten.sh
#
# Ablauf:
#   1. Login-Adresse und Passwort verdeckt abfragen (scripts/secret-setzen.sh: kein Echo, Kontrolleingabe
#      beim Passwort, Sicherung der env-Datei, Rechte 600, Wert nie in Ausgabe oder Log).
#   2. Verbindungstest nur lesend: gibt nur „Login ok“, Anzahl Ordner und Mails aus — keine Inhalte.
#   3. Erster Abruf (Stundenlauf), danach Liste der erkannten Familien-Vorgänge als Report.
set -euo pipefail
cd "$(dirname "$0")/.."

echo "GMX-Postfach der Eltern einrichten — nur lesend, es wird nichts gesendet, verschoben oder gelöscht."
echo "Vorher bei GMX: E-Mail-Einstellungen → POP3/IMAP Abruf → „POP3 und IMAP Zugriff erlauben“."
echo
# Schon eingetragene Login-Adresse nicht erneut abfragen (zweiter Versuch, Owner 08.12.2026); neu mit --neu.
if [[ "${1:-}" != "--neu" ]] && grep -q '^GMX_USER=.' "${OPENCLAW_ENV_DATEI:-$HOME/.config/openclaw/env}"; then
  echo "Schritt 1/2: Login-Adresse ist bereits eingetragen — übersprungen (neu eingeben: bash scripts/gmx-einrichten.sh --neu)."
else
  echo "Schritt 1/2: Login-Adresse (die Adresse, mit der Sie sich bei GMX anmelden)"
  bash scripts/secret-setzen.sh GMX_USER
fi
echo
echo "Schritt 2/2: Passwort (bei Zwei-Faktor-Anmeldung das anwendungsspezifische Passwort)"
bash scripts/secret-setzen.sh GMX_PASSWORD
echo

set -a; . "${OPENCLAW_ENV_DATEI:-$HOME/.config/openclaw/env}"; set +a
echo "Verbindungstest …"
if ! bun run scripts/gmx-test.ts; then
  echo "⚠️ Verbindung fehlgeschlagen. Häufigste Ursache: IMAP bei GMX nicht freigeschaltet oder falsches Passwort." >&2
  echo "   Nach der Korrektur dieses Skript erneut ausführen." >&2
  exit 1
fi
echo
echo "Erster Abruf läuft (die letzten 90 Tage; kann mehrere Minuten dauern) …"
if systemctl --user start neuheiten-stunde.service; then echo "Erster Abruf beendet."; else echo "⚠️ Erster Abruf fehlgeschlagen — Details: journalctl --user -u neuheiten-stunde -n 30" >&2; fi
bun run scripts/gmx-erstlauf-liste.ts || echo "⚠️ Liste der erkannten Vorgänge nicht geschrieben." >&2
echo "Fertig. Der Stundenlauf (Minute 7) liest das Postfach ab jetzt jede Stunde."
