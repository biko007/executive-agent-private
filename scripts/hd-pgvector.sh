#!/bin/bash
# hd-pgvector.sh — pgvector 0.8.7 für Hans Dampf einschalten (Owner 15.12.2026 16:54 „inkl. pgvector“).
#
# ROTE ZONE (Image-Wechsel Postgres, CREATE EXTENSION, psql gegen openclaw_core): nur nach /arm.
# cc meldet an: `bun run scripts/arm-vormerken.ts "pgvector einschalten" weiter`.
#
# Ablauf (Ausfall der Datenbank ca. 10–20 s; Gateway und n8n verbinden sich neu):
#   1. Vollsicherung aller Datenbanken des Containers (pg_dumpall, gzip) nach ~/backups/
#   2. Image bauen bzw. prüfen: bikosoc/postgres:16.13-pgvector0.8.7 (~/n8n-docker/pgvector/Dockerfile)
#      — gleiche Postgres-Version 16.13 wie bisher, das Datenverzeichnis bleibt unverändert
#   3. docker-compose.yml sichern, Image tauschen, `docker compose up -d postgres`, warten auf pg_isready
#   4. als postgres: CREATE EXTENSION vector; Spalte hd_wissen.embedding vector(1024) aus embedding_roh,
#      HNSW-Index (Kosinus); Leserecht für hd_lesen, falls die Rolle besteht
#   5. Gateway neu starten, Probe
#
# Rückweg (Minuten): in ~/n8n-docker/docker-compose.yml wieder `image: postgres:16-alpine`
#   (Sicherung docker-compose.yml.vor-pgvector-*), `docker compose up -d postgres`. Die Spalte
#   `embedding` ist dann nicht lesbar; vorher `ALTER TABLE hd_wissen DROP COLUMN embedding; DROP EXTENSION vector;`
#   als postgres, sonst startet die Suche ohne Vektor nicht sauber. embedding_roh bleibt erhalten.
#   Im Notfall: Vollsicherung aus Schritt 1 einspielen.
set -euo pipefail
umask 077
set -a; . "$HOME/.config/openclaw/env"; set +a
DB=openclaw_core
IMAGE=bikosoc/postgres:16.13-pgvector0.8.7
COMPOSE=$HOME/n8n-docker/docker-compose.yml
ZEIT=$(date +%Y%m%d-%H%M%S)
mkdir -p "$HOME/backups"

echo "1/5 Vollsicherung"
docker exec n8n-docker-postgres-1 pg_dumpall -U n8n | gzip > "$HOME/backups/pgall-vor-pgvector-$ZEIT.sql.gz"
test "$(gzip -dc "$HOME/backups/pgall-vor-pgvector-$ZEIT.sql.gz" | grep -c '^CREATE DATABASE')" -ge 2
echo "   $(du -h "$HOME/backups/pgall-vor-pgvector-$ZEIT.sql.gz" | cut -f1) ~/backups/pgall-vor-pgvector-$ZEIT.sql.gz"

echo "2/5 Image"
docker image inspect "$IMAGE" >/dev/null 2>&1 || docker build -t "$IMAGE" "$HOME/n8n-docker/pgvector"
test "$(docker run --rm "$IMAGE" postgres --version | grep -o '16\.13')" = "16.13"

echo "3/5 Image tauschen"
cp -p "$COMPOSE" "$COMPOSE.vor-pgvector-$ZEIT"
sed -i "s#^    image: postgres:16-alpine\$#    image: $IMAGE#" "$COMPOSE"
grep -q "image: $IMAGE" "$COMPOSE"
(cd "$HOME/n8n-docker" && docker compose up -d postgres)
for i in $(seq 1 60); do docker exec n8n-docker-postgres-1 pg_isready -q && break; sleep 1; done
docker exec n8n-docker-postgres-1 pg_isready

echo "4/5 Erweiterung und Vektorspalte"
PGPASSWORD="$POSTGRES_SUPERUSER_PASSWORD" psql -h 127.0.0.1 -U postgres -d "$DB" -v ON_ERROR_STOP=1 -q <<'SQL'
CREATE EXTENSION IF NOT EXISTS vector;
ALTER TABLE hd_wissen ADD COLUMN IF NOT EXISTS embedding vector(1024);
UPDATE hd_wissen SET embedding = embedding_roh::vector(1024) WHERE embedding IS NULL AND embedding_roh IS NOT NULL;
-- Ohne parallele Helfer: der Container hat nur 64 MB /dev/shm (Befund 15.12.2026, „No space left on device“).
SET max_parallel_maintenance_workers = 0;
SET maintenance_work_mem = '256MB';
CREATE INDEX IF NOT EXISTS hd_wissen_vektor ON hd_wissen USING hnsw (embedding vector_cosine_ops);
DO $$ BEGIN IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'hd_lesen') THEN GRANT SELECT ON hd_wissen TO hd_lesen; END IF; END $$;
SQL
PGPASSWORD="$POSTGRES_SUPERUSER_PASSWORD" psql -h 127.0.0.1 -U postgres -d "$DB" -tAc \
  "SELECT 'pgvector ' || extversion || ', Abschnitte mit Vektor: ' || (SELECT count(*) FROM hd_wissen WHERE embedding IS NOT NULL) FROM pg_extension WHERE extname = 'vector'"

echo "5/5 Gateway neu starten"
systemctl --user restart openclaw-gateway
sleep 20
systemctl --user is-active openclaw-gateway
echo "pgvector eingeschaltet"
