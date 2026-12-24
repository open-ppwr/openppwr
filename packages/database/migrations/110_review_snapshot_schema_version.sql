-- SPDX-License-Identifier: Apache-2.0
-- 110: the schema version of a frozen review as a column.
--
-- A frozen review names the schema its dossier is built with (`schemaVersion` in the snapshot document): 1.x is rendered by the program of schema 1 and
-- 2.0.0 by the program of schema 2. A list of frozen reviews, and a person deciding which verifier to use, read the version without opening the document, so it is
-- stated as a column. The column is generated from the document: it cannot disagree with it, no stored byte changes, and the digest recorded beside the snapshot is
-- the one it was.

BEGIN;

ALTER TABLE review_snapshots
  ADD COLUMN schema_version text GENERATED ALWAYS AS (snapshot ->> 'schemaVersion') STORED;
COMMENT ON COLUMN review_snapshots.schema_version IS 'Not an Article item. The schemaVersion of the snapshot document, as the document states it; NULL when the document states none.';

CREATE INDEX review_snapshots_by_schema ON review_snapshots (tenant_id, schema_version, frozen_at DESC);

COMMIT;
