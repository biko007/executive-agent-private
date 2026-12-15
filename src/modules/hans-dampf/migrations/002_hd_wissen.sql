-- Hans Dampf Paket 2 (Owner 15.12.2026 16:54 „und dann wird alles gebaut inkl. pgvector“):
-- Wissensspeicher für die Hybridsuche (strukturiert + Volltext + pg_trgm + Vektor).
-- Die Vektorspalte `embedding vector(1024)` legt scripts/hd-pgvector.sh nach CREATE EXTENSION an
-- (Superuser, rote Zone). Bis dahin liegen die Embeddings in embedding_roh (real[]) und werden dort umgewandelt.
CREATE TABLE IF NOT EXISTS hd_wissen (
  id            BIGSERIAL PRIMARY KEY,
  quelle        TEXT NOT NULL CHECK (quelle IN ('report', 'handbuch', 'wiki', 'entscheidung')),
  schluessel    TEXT NOT NULL,
  teil          INT  NOT NULL DEFAULT 0,
  titel         TEXT,
  datum         DATE,
  text          TEXT NOT NULL,
  hash          TEXT NOT NULL,
  modell        TEXT,
  embedding_roh REAL[],
  tsv           TSVECTOR GENERATED ALWAYS AS (to_tsvector('german', coalesce(titel, '') || ' ' || text)) STORED,
  aktualisiert  TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (quelle, schluessel, teil)
);
CREATE INDEX IF NOT EXISTS hd_wissen_tsv ON hd_wissen USING gin (tsv);
CREATE INDEX IF NOT EXISTS hd_wissen_trgm ON hd_wissen USING gin (text gin_trgm_ops);
CREATE INDEX IF NOT EXISTS hd_wissen_ohne_modell ON hd_wissen (id) WHERE modell IS NULL;
