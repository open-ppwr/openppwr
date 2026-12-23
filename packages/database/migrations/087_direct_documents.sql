-- SPDX-License-Identifier: Apache-2.0
-- 087 — a document delivered straight to a packaging or to an economic operator (G1 and G2 of the R1b review)
--
-- Until now a file could only be uploaded against an evidence requirement (`requirement_id`), and a register entry could cite only
-- such a file. A packaging with no requirement, and an operator not bridged to a supplier, had no way to deliver a document, so a
-- rule that reads "the entry names a file" could not be answered for them.
--
-- A direct document is an `evidence_files` row with `packaging_id` or `operator_id` set, a `document_kind` (the type, in capitals)
-- and a short description. It goes the same way as every file: type and size check, scan, quarantine, review, versions (per subject
-- and kind), expiry, audit. It has no requirement and no supplier (`supplier_id` is NULL), so it is not a supplier's file: a supplier
-- account does not see it, and it does not answer the `requiredEvidence` of a rule (that reads files bound to a requirement).

BEGIN;

ALTER TABLE evidence_files ALTER COLUMN supplier_id DROP NOT NULL;
ALTER TABLE evidence_files
  ADD COLUMN packaging_id text,
  ADD COLUMN operator_id uuid,
  ADD COLUMN document_kind text,
  ADD COLUMN document_description text;

ALTER TABLE evidence_files
  ADD CONSTRAINT evidence_files_packaging_fk FOREIGN KEY (tenant_id, packaging_id) REFERENCES packaging (tenant_id, id),
  ADD CONSTRAINT evidence_files_operator_fk FOREIGN KEY (tenant_id, operator_id) REFERENCES economic_operators (tenant_id, id),
  -- One subject at most; a direct document has a kind and neither requirement nor supplier; a requirement file has a supplier and no kind.
  ADD CONSTRAINT evidence_files_subject_shape CHECK (
    num_nonnulls(packaging_id, operator_id) <= 1
    AND ((packaging_id IS NOT NULL OR operator_id IS NOT NULL) = (document_kind IS NOT NULL))
    AND (document_kind IS NULL OR (requirement_id IS NULL AND supplier_id IS NULL AND evidence_type = document_kind))
    AND (document_kind IS NOT NULL OR supplier_id IS NOT NULL)),
  ADD CONSTRAINT evidence_files_document_kind_form CHECK (document_kind IS NULL OR document_kind ~ '^[A-Z][A-Z0-9_]{2,63}$'),
  ADD CONSTRAINT evidence_files_document_description_length CHECK (document_description IS NULL OR char_length(document_description) <= 256);

CREATE INDEX evidence_files_packaging_document ON evidence_files (tenant_id, packaging_id, document_kind, version) WHERE packaging_id IS NOT NULL;
CREATE INDEX evidence_files_operator_document ON evidence_files (tenant_id, operator_id, document_kind, version) WHERE operator_id IS NOT NULL;

COMMENT ON COLUMN evidence_files.document_kind IS 'Set for a document delivered straight to a packaging or an operator (no requirement, no supplier); equals evidence_type.';

COMMIT;
