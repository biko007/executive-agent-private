#!/bin/bash
# hd-lesen-rolle.sh — lesende DB-Rolle hd_lesen für Hans Dampf (Bauauftrag 15.12.2026, Punkt 4).
#
# ROTE ZONE (psql gegen openclaw_core): läuft nur nach /arm des Owners. cc meldet den Schritt mit
# `bun run scripts/arm-vormerken.ts "Leserolle hd_lesen anlegen" weiter` an und führt ihn danach aus.
#
# Was es tut:
#   1. legt die Rolle hd_lesen mit Zufallspasswort an (kein Superuser, höchstens 5 Verbindungen,
#      default_transaction_read_only = on) und erlaubt NUR SELECT auf die Tabellen, die
#      src/modules/hans-dampf/lesen.ts liest;
#   2. sichert ~/.config/openclaw/env und setzt dort HD_POSTGRES_URL (Rechte 600; der Wert wird nie ausgegeben);
#   3. startet das Gateway neu (liest env nur beim Start).
# Bis dahin liest Hans Dampf über die Hauptrolle, aber in read-only-Transaktionen.
#
# Rückweg: Zeile HD_POSTGRES_URL aus env entfernen (oder Sicherung env.bak-hd-lesen-* zurück),
#          Gateway neu starten, dann `DROP ROLE hd_lesen` (nach REVOKE) als postgres.
set -euo pipefail
umask 077
ENV_DATEI="$HOME/.config/openclaw/env"
set -a; . "$ENV_DATEI"; set +a
DB=openclaw_core
TABELLEN="sek_vorgaenge, sek_elemente, sek_ereignisse, sek_schritte, sharepoint_files, banking_accounts, banking_transactions, wiki_pages, hd_entscheidungen, hd_gespraech, hd_wissen"

if grep -q '^HD_POSTGRES_URL=' "$ENV_DATEI"; then echo "HD_POSTGRES_URL ist schon gesetzt — nichts zu tun"; exit 0; fi
PW=$(head -c 24 /dev/urandom | base64 | tr -d '/+=')

PGPASSWORD="$POSTGRES_SUPERUSER_PASSWORD" psql -h 127.0.0.1 -U postgres -d "$DB" -v ON_ERROR_STOP=1 -q <<SQL
DO \$\$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'hd_lesen') THEN
    CREATE ROLE hd_lesen LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE CONNECTION LIMIT 5;
  END IF;
END \$\$;
ALTER ROLE hd_lesen PASSWORD '$PW';
ALTER ROLE hd_lesen SET default_transaction_read_only = on;
GRANT CONNECT ON DATABASE $DB TO hd_lesen;
GRANT USAGE ON SCHEMA public TO hd_lesen;
GRANT SELECT ON $TABELLEN TO hd_lesen;
SQL

# Probe: die Rolle liest, schreibt aber nicht.
PGPASSWORD="$PW" psql -h 127.0.0.1 -U hd_lesen -d "$DB" -tAq -c "SELECT count(*) FROM sek_vorgaenge" >/dev/null
if PGPASSWORD="$PW" psql -h 127.0.0.1 -U hd_lesen -d "$DB" -tAq -c "INSERT INTO hd_entscheidungen (wortlaut, quelle) VALUES ('x','probe')" >/dev/null 2>&1; then
  echo "FEHLER: hd_lesen kann schreiben — env NICHT geändert" >&2; exit 1
fi

cp -p "$ENV_DATEI" "$ENV_DATEI.bak-hd-lesen-$(date +%Y%m%d-%H%M%S)"
echo "HD_POSTGRES_URL=postgres://hd_lesen:$PW@127.0.0.1:5432/$DB" >> "$ENV_DATEI"
chmod 600 "$ENV_DATEI"
systemctl --user restart openclaw-gateway
echo "hd_lesen angelegt (nur SELECT, Schreibprobe abgewiesen), HD_POSTGRES_URL gesetzt, Gateway neu gestartet"
