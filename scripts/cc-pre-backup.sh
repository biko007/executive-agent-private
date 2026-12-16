#!/usr/bin/env bash
# Automatic pg_dump before AUTO runs. Keeps last 10.
# Bricht mit Exit 1 ab, wenn die Sicherung fehlt, zu klein oder unlesbar ist (Owner 16.12.2026).
# Nur eine geprüfte Sicherung schreibt den Merker ~/backups/.letzte-sicherung; Änderungsskripte
# verlangen ihn über verlangeSicherung() (src/shared/sicherung.ts), sonst schreiben sie nichts.
# Optionales Argument: Namenszusatz, z. B. `cc-pre-backup.sh elster`.
set -euo pipefail
source "$HOME/.config/openclaw/env"
BACKUP_DIR="$HOME/backups"
MERKER="$BACKUP_DIR/.letzte-sicherung"
mkdir -p "$BACKUP_DIR"
STAMP=$(date +%Y%m%d-%H%M%S)
DATEI="$BACKUP_DIR/openclaw-${STAMP}${1:+-$1}.dump"
fehler() { echo "SICHERUNG FEHLGESCHLAGEN: $1" >&2; rm -f "$DATEI"; exit 1; }
[ -n "${POSTGRES_URL:-}" ] || fehler "POSTGRES_URL fehlt"
pg_dump "$POSTGRES_URL" -Fc -f "$DATEI" || fehler "pg_dump"
GROESSE=$(stat -c %s "$DATEI")
[ "$GROESSE" -ge 1000000 ] || fehler "Datei zu klein ($GROESSE Bytes)"
TABELLEN=$(pg_restore -l "$DATEI" | grep -c "TABLE DATA" || true)
[ "$TABELLEN" -ge 10 ] || fehler "nur $TABELLEN Tabellen lesbar"
printf '%s\t%s\t%s\n' "$DATEI" "$(date +%s)" "$TABELLEN" > "$MERKER"
# Rotate: keep newest 10
ls -1t "$BACKUP_DIR"/openclaw-*.dump 2>/dev/null | tail -n +11 | xargs -r rm --
echo "Backup: $(basename "$DATEI") ($GROESSE Bytes, $TABELLEN Tabellen)"
