/** The tenant key encodes [principal, workspace, execution mode] as a JSON tuple.
 * It is stored on every row, including inverted-index postings. */
export const migrationV1 = `
CREATE TABLE IF NOT EXISTS research_library_v1 (
  entry INTEGER PRIMARY KEY,
  tenant TEXT NOT NULL, id TEXT NOT NULL, version INTEGER NOT NULL,
  objective TEXT NOT NULL, investigation TEXT NOT NULL, body TEXT NOT NULL,
  latest INTEGER NOT NULL DEFAULT 1, stale TEXT, model TEXT,
  UNIQUE(tenant,id,version)
);
CREATE INDEX IF NOT EXISTS library_pending ON research_library_v1(tenant,latest,model);
CREATE INDEX IF NOT EXISTS library_batches ON research_library_v1(tenant,latest,entry);
CREATE INDEX IF NOT EXISTS library_investigations ON research_library_v1(tenant,investigation,latest);
CREATE INDEX IF NOT EXISTS library_objectives ON research_library_v1(tenant,objective,latest);

CREATE VIRTUAL TABLE IF NOT EXISTS library_text_v1 USING fts5(tenant, content, tokenize='porter unicode61');
CREATE TABLE IF NOT EXISTS library_vectors_v1 (
 tenant TEXT NOT NULL, dimension INTEGER NOT NULL, entry INTEGER NOT NULL, weight REAL NOT NULL,
 PRIMARY KEY(tenant,dimension,entry)
) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS library_vector_entry ON library_vectors_v1(tenant,entry);

CREATE TABLE IF NOT EXISTS library_dependencies_v1 (
 tenant TEXT NOT NULL, source TEXT NOT NULL, version INTEGER NOT NULL, sha256 TEXT NOT NULL, entry INTEGER NOT NULL,
 PRIMARY KEY(tenant,source,version,sha256,entry)
) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS library_dependency_entry ON library_dependencies_v1(tenant,entry);
CREATE TABLE IF NOT EXISTS library_invalidations_v1 (
 tenant TEXT NOT NULL, source TEXT NOT NULL, version INTEGER NOT NULL, sha256 TEXT NOT NULL, reason TEXT NOT NULL,
 PRIMARY KEY(tenant,source,version,sha256)
) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS library_followups_v1 (
 tenant TEXT NOT NULL, fingerprint TEXT NOT NULL, investigation TEXT NOT NULL, objective TEXT NOT NULL,
 PRIMARY KEY(tenant,fingerprint)
) WITHOUT ROWID;
`;
