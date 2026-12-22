-- SPDX-License-Identifier: Apache-2.0
-- 049 — technical documentation (Annex VII) and EU declaration of conformity (Annex VIII)
--
-- Regulation (EU) 2025/40 Article 15(2) obliges the manufacturer to carry out the conformity assessment
-- procedure of Article 38, to draw up the technical documentation referred to in Annex VII and, where
-- compliance has been demonstrated, to draw up an EU declaration of conformity under Article 39 in the model
-- structure of Annex VIII. Article 15(3) fixes the retention period. The product stored none of it.
--
-- Source of every column: the official text of the Regulation as published by the Publications Office
-- (http://publications.europa.eu/resource/celex/32025R0040, EN/PL/DE, HTTP 200). Annex VII is the text of "Module A — Internal production
-- control": point 1 (declaration on sole responsibility), point 2 (technical documentation, items (a) to (f)),
-- point 3 (manufacturing), point 4 (declaration of conformity and retention), point 5 (authorised
-- representative). Annex VIII is the model of the declaration, items 1 to 8 plus the signature block.
-- Every column below names the point it comes from in its COMMENT. Columns that are not an annex item (keys,
-- versioning, who recorded what) say so; an assertion at the end fails the migration for any column whose
-- comment names neither an annex point nor "Not an annex item".
--
-- What it adds
--
--   technical_documentation               Annex VII point 2 (header: narrative items, the parties, retention basis)
--   technical_documentation_drawings      Annex VII point 2(b) and 2(c): drawings and schemes, by reference
--   technical_documentation_standards     Annex VII point 2(d)(i) to (iv): harmonised standards, common specifications, other
--   technical_documentation_test_reports  Annex VII point 2(f)
--   eu_declarations_of_conformity         Annex VIII items 1 to 8 and Annex VII point 4
--   eu_declaration_signatures             Annex VIII signature block
--
-- Decisions that look arbitrary and are not
--
--   * Every annex item is a NULLABLE column with NO default. A missing item is a fact the document must show
--     as missing, with the point of the annex it belongs to. A default would fill the item with something
--     nobody wrote, and a conformity document filled with defaults looks finished. The CHECK constraints only
--     refuse an EMPTY value (a blank string), never a missing one.
--   * The product records what the manufacturer entered. It does not decide conformity. The sentence of
--     Annex VIII item 3 ("issued under the sole responsibility of the manufacturer") is the wording of the
--     annex. The statement of Article 39(1) that the requirements of Articles 5 to 12 have been demonstrated
--     is a boolean the manufacturer sets (`manufacturer_confirms_conformity_demonstrated`), NULL until set.
--   * Rows are append-only (SELECT and INSERT, no UPDATE, no DELETE for the runtime principal), the shape of
--     migrations 045 and 047. Article 39(2) says the declaration is "continuously updated", and Article 15(3)
--     says the documentation is kept: a document corrected by overwriting can no longer show what it said the
--     day it was issued. A change is a new `version`; the latest version is the current one.
--   * A signature is a separate row bound to ONE declaration version by `content_sha256`, the digest of the
--     canonical content of that version. The row records that a named person recorded having signed; the
--     product does not sign. If the digest no longer matches the declaration, the service refuses to present
--     the document as signed.
--   * Every foreign key into `packaging` cascades, and every child references its parent with a cascading
--     key, so the chain ends in `packaging`. The runtime principal cannot delete packaging; only the
--     demonstration reset can (`reset_openppwr_demo_tenant`), tenant-wide. Because the keys cascade the reset
--     function needs no change and the assertion of migration 046 (no non-cascading reference to `packaging`
--     outside the reset body) holds. References to `evidence_files` are SET NULL: the reset deletes evidence
--     BEFORE packaging and a restricting reference would stop it. References to `economic_operators` roles
--     and `authorised_representative_mandates` do not cascade and do not need to: the reset does not delete them.
--
-- What it refuses to do
--
--   * It does not infer. `reusability` (which sets the retention period of Article 15(3)) is a stated fact,
--     not derived from `packaging.packaging_type`; a sales packaging can be reusable.
--   * It stores no threshold, no verdict and no text of the Regulation beyond the column comments.
--   * It is not a declaration of conformity and not legal advice.
--
-- Expand-only: six new tables, no existing column, constraint, table or function is changed. An application
-- image from before this migration keeps running. Rollback of the image needs no schema action. To remove the
-- objects, drop the six tables in reverse order of creation.

BEGIN;

-- ---------------------------------------------------------------------------------------------------
-- 1. Technical documentation (Annex VII point 2)
CREATE TABLE technical_documentation (
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  id uuid NOT NULL,
  packaging_id text NOT NULL,
  version integer NOT NULL CHECK (version > 0),
  manufacturer_operator_id uuid NOT NULL,
  manufacturer_role text NOT NULL DEFAULT 'manufacturer' CHECK (manufacturer_role = 'manufacturer'),
  authorised_representative_operator_id uuid,
  authorised_representative_role text GENERATED ALWAYS AS (CASE WHEN authorised_representative_operator_id IS NULL THEN NULL ELSE 'authorised_representative' END) STORED,
  authorised_representative_mandate_id uuid,
  reusability text CHECK (reusability IS NULL OR reusability IN ('single_use', 'reusable')),
  placed_on_market_on date,
  applicable_requirements_statement text CHECK (applicable_requirements_statement IS NULL OR length(btrim(applicable_requirements_statement)) BETWEEN 1 AND 20000),
  risk_analysis_of_non_conformity text CHECK (risk_analysis_of_non_conformity IS NULL OR length(btrim(risk_analysis_of_non_conformity)) BETWEEN 1 AND 20000),
  general_description text CHECK (general_description IS NULL OR length(btrim(general_description)) BETWEEN 1 AND 20000),
  intended_use text CHECK (intended_use IS NULL OR length(btrim(intended_use)) BETWEEN 1 AND 20000),
  conceptual_design_description text CHECK (conceptual_design_description IS NULL OR length(btrim(conceptual_design_description)) BETWEEN 1 AND 20000),
  materials_of_components_description text CHECK (materials_of_components_description IS NULL OR length(btrim(materials_of_components_description)) BETWEEN 1 AND 20000),
  drawings_explanations text CHECK (drawings_explanations IS NULL OR length(btrim(drawings_explanations)) BETWEEN 1 AND 20000),
  standards_not_applied_solutions_description text CHECK (standards_not_applied_solutions_description IS NULL OR length(btrim(standards_not_applied_solutions_description)) BETWEEN 1 AND 20000),
  assessments_description text CHECK (assessments_description IS NULL OR length(btrim(assessments_description)) BETWEEN 1 AND 20000),
  manufacturing_control_description text CHECK (manufacturing_control_description IS NULL OR length(btrim(manufacturing_control_description)) BETWEEN 1 AND 20000),
  recorded_by uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, packaging_id) REFERENCES packaging (tenant_id, id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, manufacturer_operator_id, manufacturer_role) REFERENCES economic_operator_roles (tenant_id, operator_id, role),
  FOREIGN KEY (tenant_id, authorised_representative_operator_id, authorised_representative_role) REFERENCES economic_operator_roles (tenant_id, operator_id, role),
  FOREIGN KEY (tenant_id, authorised_representative_mandate_id) REFERENCES authorised_representative_mandates (tenant_id, id),
  CONSTRAINT technical_documentation_version_unique UNIQUE (tenant_id, packaging_id, version),
  CONSTRAINT technical_documentation_identity UNIQUE (tenant_id, id, packaging_id),
  -- Annex VII point 5: the representative acts "provided that those obligations are specified in the mandate".
  CONSTRAINT technical_documentation_representative_needs_mandate CHECK ((authorised_representative_operator_id IS NULL) = (authorised_representative_mandate_id IS NULL)),
  CONSTRAINT technical_documentation_representative_is_not_manufacturer CHECK (authorised_representative_operator_id IS NULL OR authorised_representative_operator_id <> manufacturer_operator_id)
);

CREATE INDEX technical_documentation_by_packaging ON technical_documentation (tenant_id, packaging_id, version);

COMMENT ON TABLE technical_documentation IS 'Annex VII point 2 of Regulation (EU) 2025/40 (Module A, internal production control): the technical documentation of one packaging, one row per version. Append-only; the latest version is current. Every annex item is nullable on purpose: a missing item is reported as missing, never defaulted.';
COMMENT ON COLUMN technical_documentation.tenant_id IS 'Not an annex item. Tenant that owns the row; part of the primary key and the row-level security predicate.';
COMMENT ON COLUMN technical_documentation.id IS 'Not an annex item. Identifier of this version of the documentation.';
COMMENT ON COLUMN technical_documentation.packaging_id IS 'Annex VII point 4, last sentence: the documentation and declaration identify the packaging they were drawn up for. Packaging in this product.';
COMMENT ON COLUMN technical_documentation.version IS 'Not an annex item. Version number per packaging; Article 39(2) requires the declaration to be continuously updated, so a change is a new version.';
COMMENT ON COLUMN technical_documentation.manufacturer_operator_id IS 'Annex VII points 1, 2 and 4: "the manufacturer" that establishes the documentation. Must hold the manufacturer role (045).';
COMMENT ON COLUMN technical_documentation.manufacturer_role IS 'Not an annex item. Constant manufacturer; carries the composite foreign key that forces the party to hold the manufacturer role.';
COMMENT ON COLUMN technical_documentation.authorised_representative_operator_id IS 'Annex VII point 5: the authorised representative that keeps the technical documentation on the manufacturer''s behalf. NULL when the manufacturer keeps it itself.';
COMMENT ON COLUMN technical_documentation.authorised_representative_role IS 'Not an annex item. Generated; forces the representative to hold the authorised_representative role.';
COMMENT ON COLUMN technical_documentation.authorised_representative_mandate_id IS 'Annex VII point 5: the mandate in which the obligations of point 4 are specified ("provided that those obligations are specified in the mandate"). Present exactly when a representative is named.';
COMMENT ON COLUMN technical_documentation.reusability IS 'Annex VII point 4 and Article 15(3): single_use (retention 5 years) or reusable (10 years). Stated by the manufacturer, never derived from packaging_type. NULL = not stated, and the retention period is then not computed.';
COMMENT ON COLUMN technical_documentation.placed_on_market_on IS 'Annex VII point 4 and Article 15(3): the date from which the retention period runs. NULL = not stated, and the end of the retention period is then not computed.';
COMMENT ON COLUMN technical_documentation.applicable_requirements_statement IS 'Annex VII point 2, second paragraph, first sentence: "The technical documentation shall specify the applicable requirements" (the requirements of Articles 5 to 12 that apply).';
COMMENT ON COLUMN technical_documentation.risk_analysis_of_non_conformity IS 'Annex VII point 2, first paragraph: "an adequate analysis and assessment of the risks of non-conformity".';
COMMENT ON COLUMN technical_documentation.general_description IS 'Annex VII point 2(a): "a general description of the packaging".';
COMMENT ON COLUMN technical_documentation.intended_use IS 'Annex VII point 2(a): "[a general description of the packaging] and its intended use".';
COMMENT ON COLUMN technical_documentation.conceptual_design_description IS 'Annex VII point 2(b): "conceptual design" (the manufacturing drawings are listed in technical_documentation_drawings).';
COMMENT ON COLUMN technical_documentation.materials_of_components_description IS 'Annex VII point 2(b): "materials of components".';
COMMENT ON COLUMN technical_documentation.drawings_explanations IS 'Annex VII point 2(c): "descriptions and explanations necessary for the understanding of the drawings provided under point (b) and the schemes and operation of the packaging".';
COMMENT ON COLUMN technical_documentation.standards_not_applied_solutions_description IS 'Annex VII point 2(d)(v): "in the event of harmonised standards or common specifications not being applied, a description of the solutions adopted to meet the requirements referred to in point 1".';
COMMENT ON COLUMN technical_documentation.assessments_description IS 'Annex VII point 2(e): "a qualitative description of how the assessments provided for in Articles 6, 10 and 11 have been carried out".';
COMMENT ON COLUMN technical_documentation.manufacturing_control_description IS 'Annex VII point 3: the measures taken so that the manufacturing process and its monitoring ensure compliance of the manufactured packaging with the technical documentation and the requirements of point 1.';
COMMENT ON COLUMN technical_documentation.recorded_by IS 'Not an annex item. Identity that recorded this version.';
COMMENT ON COLUMN technical_documentation.created_at IS 'Not an annex item. When this version was recorded.';

CREATE TABLE technical_documentation_drawings (
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  id uuid NOT NULL,
  documentation_id uuid NOT NULL,
  drawing_kind text NOT NULL CHECK (drawing_kind IN ('conceptual_design', 'manufacturing_drawing', 'scheme')),
  reference text NOT NULL CHECK (length(btrim(reference)) BETWEEN 1 AND 500),
  evidence_id uuid,
  recorded_by uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, documentation_id) REFERENCES technical_documentation (tenant_id, id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, evidence_id) REFERENCES evidence_files (tenant_id, id) ON DELETE SET NULL (evidence_id)
);

CREATE INDEX technical_documentation_drawings_by_documentation ON technical_documentation_drawings (tenant_id, documentation_id);

COMMENT ON TABLE technical_documentation_drawings IS 'Annex VII point 2(b) and 2(c): the conceptual design, the manufacturing drawings and the schemes, listed by reference. The drawing itself is an evidence file or lives outside the product.';
COMMENT ON COLUMN technical_documentation_drawings.tenant_id IS 'Not an annex item. Tenant that owns the row.';
COMMENT ON COLUMN technical_documentation_drawings.id IS 'Not an annex item. Identifier of the entry.';
COMMENT ON COLUMN technical_documentation_drawings.documentation_id IS 'Not an annex item. The documentation version the entry belongs to.';
COMMENT ON COLUMN technical_documentation_drawings.drawing_kind IS 'Annex VII point 2(b) "conceptual design", "manufacturing drawings"; point 2(c) "schemes".';
COMMENT ON COLUMN technical_documentation_drawings.reference IS 'Annex VII point 2(b) and 2(c): the identification (title, number, location) of the drawing or scheme. Not itself an annex field; it is what makes the listed item findable.';
COMMENT ON COLUMN technical_documentation_drawings.evidence_id IS 'Annex VII point 2(b) and 2(c): the stored file, when the drawing is held as an evidence file. Set to NULL when that evidence file is deleted.';
COMMENT ON COLUMN technical_documentation_drawings.recorded_by IS 'Not an annex item. Identity that recorded the entry.';
COMMENT ON COLUMN technical_documentation_drawings.created_at IS 'Not an annex item. When the entry was recorded.';

CREATE TABLE technical_documentation_standards (
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  id uuid NOT NULL,
  documentation_id uuid NOT NULL,
  specification_kind text NOT NULL CHECK (specification_kind IN ('harmonised_standard', 'common_specification', 'other_technical_specification')),
  reference text NOT NULL CHECK (length(btrim(reference)) BETWEEN 1 AND 500),
  applied_scope text CHECK (applied_scope IS NULL OR applied_scope IN ('full', 'partial')),
  applied_parts text CHECK (applied_parts IS NULL OR length(btrim(applied_parts)) BETWEEN 1 AND 2000),
  recorded_by uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, documentation_id) REFERENCES technical_documentation (tenant_id, id) ON DELETE CASCADE,
  -- Annex VII point 2(d)(iv): the parts are named exactly when the specification was applied partly.
  CONSTRAINT technical_documentation_standards_parts_iff_partial CHECK ((applied_scope IS NOT DISTINCT FROM 'partial') = (applied_parts IS NOT NULL)),
  -- Annex VII point 2(d)(i), (ii): "applied in full or in part" is a statement about a standard or a common specification only.
  CONSTRAINT technical_documentation_standards_scope_kind CHECK (specification_kind <> 'other_technical_specification' OR applied_scope IS NULL)
);

CREATE INDEX technical_documentation_standards_by_documentation ON technical_documentation_standards (tenant_id, documentation_id);

COMMENT ON TABLE technical_documentation_standards IS 'Annex VII point 2(d): the list of harmonised standards (i), common specifications (ii) and other technical specifications (iii), with the parts applied where only part was applied (iv).';
COMMENT ON COLUMN technical_documentation_standards.tenant_id IS 'Not an annex item. Tenant that owns the row.';
COMMENT ON COLUMN technical_documentation_standards.id IS 'Not an annex item. Identifier of the entry.';
COMMENT ON COLUMN technical_documentation_standards.documentation_id IS 'Not an annex item. The documentation version the entry belongs to.';
COMMENT ON COLUMN technical_documentation_standards.specification_kind IS 'Annex VII point 2(d)(i) harmonised standard referred to in Article 36; (ii) common specification referred to in Article 37; (iii) other relevant technical specification used for measurement or calculation purposes.';
COMMENT ON COLUMN technical_documentation_standards.reference IS 'Annex VII point 2(d)(i) to (iii): the identification of the listed standard or specification (designation and edition). Not itself an annex field.';
COMMENT ON COLUMN technical_documentation_standards.applied_scope IS 'Annex VII point 2(d)(i) and (ii): "applied in full or in part". NULL for other technical specifications (iii) and when not stated.';
COMMENT ON COLUMN technical_documentation_standards.applied_parts IS 'Annex VII point 2(d)(iv): "in the event of partly applied harmonised standards or common specifications, an indication of the parts which have been applied". Present exactly when applied_scope is partial.';
COMMENT ON COLUMN technical_documentation_standards.recorded_by IS 'Not an annex item. Identity that recorded the entry.';
COMMENT ON COLUMN technical_documentation_standards.created_at IS 'Not an annex item. When the entry was recorded.';

CREATE TABLE technical_documentation_test_reports (
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  id uuid NOT NULL,
  documentation_id uuid NOT NULL,
  report_reference text NOT NULL CHECK (length(btrim(report_reference)) BETWEEN 1 AND 500),
  evidence_id uuid,
  recorded_by uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, documentation_id) REFERENCES technical_documentation (tenant_id, id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, evidence_id) REFERENCES evidence_files (tenant_id, id) ON DELETE SET NULL (evidence_id)
);

CREATE INDEX technical_documentation_test_reports_by_documentation ON technical_documentation_test_reports (tenant_id, documentation_id);

COMMENT ON TABLE technical_documentation_test_reports IS 'Annex VII point 2(f): test reports, listed by reference.';
COMMENT ON COLUMN technical_documentation_test_reports.tenant_id IS 'Not an annex item. Tenant that owns the row.';
COMMENT ON COLUMN technical_documentation_test_reports.id IS 'Not an annex item. Identifier of the entry.';
COMMENT ON COLUMN technical_documentation_test_reports.documentation_id IS 'Not an annex item. The documentation version the entry belongs to.';
COMMENT ON COLUMN technical_documentation_test_reports.report_reference IS 'Annex VII point 2(f): identification (number, title, issuer) of the test report. Not itself an annex field; it is what makes the listed report findable.';
COMMENT ON COLUMN technical_documentation_test_reports.evidence_id IS 'Annex VII point 2(f): the stored file, when the report is held as an evidence file. Set to NULL when that evidence file is deleted.';
COMMENT ON COLUMN technical_documentation_test_reports.recorded_by IS 'Not an annex item. Identity that recorded the entry.';
COMMENT ON COLUMN technical_documentation_test_reports.created_at IS 'Not an annex item. When the entry was recorded.';

-- ---------------------------------------------------------------------------------------------------
-- 2. EU declaration of conformity (Annex VIII, Annex VII point 4, Article 39)
CREATE TABLE eu_declarations_of_conformity (
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  id uuid NOT NULL,
  packaging_id text NOT NULL,
  version integer NOT NULL CHECK (version > 0),
  documentation_id uuid NOT NULL,
  declaration_number text CHECK (declaration_number IS NULL OR length(btrim(declaration_number)) BETWEEN 1 AND 200),
  packaging_unique_identification text CHECK (packaging_unique_identification IS NULL OR length(btrim(packaging_unique_identification)) BETWEEN 1 AND 500),
  manufacturer_operator_id uuid NOT NULL,
  manufacturer_role text NOT NULL DEFAULT 'manufacturer' CHECK (manufacturer_role = 'manufacturer'),
  authorised_representative_operator_id uuid,
  authorised_representative_role text GENERATED ALWAYS AS (CASE WHEN authorised_representative_operator_id IS NULL THEN NULL ELSE 'authorised_representative' END) STORED,
  packaging_description text CHECK (packaging_description IS NULL OR length(btrim(packaging_description)) BETWEEN 1 AND 20000),
  other_union_acts_reference text CHECK (other_union_acts_reference IS NULL OR length(btrim(other_union_acts_reference)) BETWEEN 1 AND 4000),
  other_union_acts_none_applicable boolean CHECK (other_union_acts_none_applicable IS NULL OR other_union_acts_none_applicable = true),
  notified_body_applicable boolean,
  notified_body_name text CHECK (notified_body_name IS NULL OR length(btrim(notified_body_name)) BETWEEN 1 AND 300),
  notified_body_address text CHECK (notified_body_address IS NULL OR length(btrim(notified_body_address)) BETWEEN 1 AND 500),
  notified_body_number text CHECK (notified_body_number IS NULL OR length(btrim(notified_body_number)) BETWEEN 1 AND 64),
  notified_body_intervention text CHECK (notified_body_intervention IS NULL OR length(btrim(notified_body_intervention)) BETWEEN 1 AND 4000),
  notified_body_certificate_details text CHECK (notified_body_certificate_details IS NULL OR length(btrim(notified_body_certificate_details)) BETWEEN 1 AND 4000),
  additional_information text CHECK (additional_information IS NULL OR length(btrim(additional_information)) BETWEEN 1 AND 20000),
  manufacturer_confirms_conformity_demonstrated boolean,
  recorded_by uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, packaging_id) REFERENCES packaging (tenant_id, id) ON DELETE CASCADE,
  -- The declaration refers to a documentation version OF THE SAME packaging.
  FOREIGN KEY (tenant_id, documentation_id, packaging_id) REFERENCES technical_documentation (tenant_id, id, packaging_id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, manufacturer_operator_id, manufacturer_role) REFERENCES economic_operator_roles (tenant_id, operator_id, role),
  FOREIGN KEY (tenant_id, authorised_representative_operator_id, authorised_representative_role) REFERENCES economic_operator_roles (tenant_id, operator_id, role),
  CONSTRAINT eu_declarations_of_conformity_version_unique UNIQUE (tenant_id, packaging_id, version),
  CONSTRAINT eu_declarations_of_conformity_identity UNIQUE (tenant_id, id, packaging_id),
  CONSTRAINT eu_declarations_of_conformity_representative_distinct CHECK (authorised_representative_operator_id IS NULL OR authorised_representative_operator_id <> manufacturer_operator_id),
  -- Item 5 is either a reference or an explicit statement that no other act applies; never both.
  CONSTRAINT eu_declarations_of_conformity_item5_exclusive CHECK (NOT (other_union_acts_reference IS NOT NULL AND other_union_acts_none_applicable IS TRUE)),
  -- Item 7: no notified body means no notified-body details.
  CONSTRAINT eu_declarations_of_conformity_item7_consistent CHECK (
    notified_body_applicable IS TRUE
    OR (notified_body_name IS NULL AND notified_body_address IS NULL AND notified_body_number IS NULL
        AND notified_body_intervention IS NULL AND notified_body_certificate_details IS NULL))
);

CREATE INDEX eu_declarations_of_conformity_by_packaging ON eu_declarations_of_conformity (tenant_id, packaging_id, version);

COMMENT ON TABLE eu_declarations_of_conformity IS 'Annex VIII model of the EU declaration of conformity, items 1 to 8, with Annex VII point 4 and Article 39. One row per version; append-only. The row holds only what the manufacturer entered; items left NULL are reported as missing and are never defaulted. The signature block is in eu_declaration_signatures.';
COMMENT ON COLUMN eu_declarations_of_conformity.tenant_id IS 'Not an annex item. Tenant that owns the row.';
COMMENT ON COLUMN eu_declarations_of_conformity.id IS 'Not an annex item. Identifier of this version of the declaration.';
COMMENT ON COLUMN eu_declarations_of_conformity.packaging_id IS 'Annex VII point 4: "a written declaration of conformity for each packaging type [that] shall identify the packaging for which it has been drawn up". Packaging in this product.';
COMMENT ON COLUMN eu_declarations_of_conformity.version IS 'Not an annex item. Version number per packaging; Article 39(2): the declaration "be continuously updated".';
COMMENT ON COLUMN eu_declarations_of_conformity.documentation_id IS 'Annex VII point 4: the declaration is kept "together with the technical documentation". The documentation version this declaration was drawn up against; it must belong to the same packaging.';
COMMENT ON COLUMN eu_declarations_of_conformity.declaration_number IS 'Annex VIII heading "EU declaration of conformity No (*1)" and footnote (*1) "identification number of the declaration".';
COMMENT ON COLUMN eu_declarations_of_conformity.packaging_unique_identification IS 'Annex VIII item 1: "No … (unique identification of the packaging)".';
COMMENT ON COLUMN eu_declarations_of_conformity.manufacturer_operator_id IS 'Annex VIII item 2: "Name and address of the manufacturer". The name and address are read from the party (045). Must hold the manufacturer role.';
COMMENT ON COLUMN eu_declarations_of_conformity.manufacturer_role IS 'Not an annex item. Constant manufacturer; carries the composite foreign key that forces the party to hold the manufacturer role.';
COMMENT ON COLUMN eu_declarations_of_conformity.authorised_representative_operator_id IS 'Annex VIII item 2: "where applicable, the manufacturer''s authorised representative". NULL when none is named.';
COMMENT ON COLUMN eu_declarations_of_conformity.authorised_representative_role IS 'Not an annex item. Generated; forces the representative to hold the authorised_representative role.';
COMMENT ON COLUMN eu_declarations_of_conformity.packaging_description IS 'Annex VIII item 4: "Object of the declaration (identification of the packaging allowing traceability): description of the packaging".';
COMMENT ON COLUMN eu_declarations_of_conformity.other_union_acts_reference IS 'Annex VIII item 5: "reference to the other Union acts applied" (Article 39(3): the acts concerned and their publication references).';
COMMENT ON COLUMN eu_declarations_of_conformity.other_union_acts_none_applicable IS 'Annex VIII item 5: the manufacturer''s explicit statement that no other Union act applies. true or NULL; false is not stored, because "not stated" and "a reference follows" are already the other two states.';
COMMENT ON COLUMN eu_declarations_of_conformity.notified_body_applicable IS 'Annex VIII item 7: "Where applicable, the notified body". NULL = applicability not stated; false = the manufacturer states that no notified body was involved.';
COMMENT ON COLUMN eu_declarations_of_conformity.notified_body_name IS 'Annex VIII item 7: the notified body "(name …)".';
COMMENT ON COLUMN eu_declarations_of_conformity.notified_body_address IS 'Annex VIII item 7: the notified body "(… address …)".';
COMMENT ON COLUMN eu_declarations_of_conformity.notified_body_number IS 'Annex VIII item 7: the notified body "(… number)".';
COMMENT ON COLUMN eu_declarations_of_conformity.notified_body_intervention IS 'Annex VIII item 7: "performed … (description of intervention)".';
COMMENT ON COLUMN eu_declarations_of_conformity.notified_body_certificate_details IS 'Annex VIII item 7: "issued the certificate(s): … (details, including the date of the certificate(s), and, where appropriate, information on the duration and conditions of validity)".';
COMMENT ON COLUMN eu_declarations_of_conformity.additional_information IS 'Annex VIII item 8: "Additional information". Optional by nature; absence is not reported as a missing item.';
COMMENT ON COLUMN eu_declarations_of_conformity.manufacturer_confirms_conformity_demonstrated IS 'Article 39(1): the declaration "shall state that the fulfilment of the requirements laid down in or pursuant to Articles 5 to 12 has been demonstrated"; Annex VII point 1: the manufacturer "ensures and declares on his sole responsibility"; Annex VIII item 5. The manufacturer''s own statement, NULL until the manufacturer makes it. The product never sets it and never infers it from assessment results.';
COMMENT ON COLUMN eu_declarations_of_conformity.recorded_by IS 'Not an annex item. Identity that recorded this version.';
COMMENT ON COLUMN eu_declarations_of_conformity.created_at IS 'Not an annex item. When this version was recorded.';

CREATE TABLE eu_declaration_signatures (
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  id uuid NOT NULL,
  declaration_id uuid NOT NULL,
  signed_on_behalf_of text NOT NULL CHECK (length(btrim(signed_on_behalf_of)) BETWEEN 1 AND 300),
  place_of_issue text NOT NULL CHECK (length(btrim(place_of_issue)) BETWEEN 1 AND 300),
  date_of_issue date NOT NULL,
  signatory_name text NOT NULL CHECK (length(btrim(signatory_name)) BETWEEN 1 AND 300),
  signatory_function text NOT NULL CHECK (length(btrim(signatory_function)) BETWEEN 1 AND 300),
  signature_method text NOT NULL CHECK (signature_method IN ('handwritten_on_printout', 'qualified_electronic_signature', 'other_recorded_by_signatory')),
  signature_reference text CHECK (signature_reference IS NULL OR length(btrim(signature_reference)) BETWEEN 1 AND 500),
  content_sha256 text NOT NULL CHECK (content_sha256 ~ '^[0-9a-f]{64}$'),
  recorded_by uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, declaration_id) REFERENCES eu_declarations_of_conformity (tenant_id, id) ON DELETE CASCADE
);

CREATE INDEX eu_declaration_signatures_by_declaration ON eu_declaration_signatures (tenant_id, declaration_id, created_at);

COMMENT ON TABLE eu_declaration_signatures IS 'Annex VIII signature block: a record that a named person signed one version of a declaration. The product records the act, it does not perform it. Bound to the content by content_sha256; the service refuses to present a declaration as signed when the digest no longer matches.';
COMMENT ON COLUMN eu_declaration_signatures.tenant_id IS 'Not an annex item. Tenant that owns the row.';
COMMENT ON COLUMN eu_declaration_signatures.id IS 'Not an annex item. Identifier of the signature record.';
COMMENT ON COLUMN eu_declaration_signatures.declaration_id IS 'Not an annex item. The declaration version that was signed.';
COMMENT ON COLUMN eu_declaration_signatures.signed_on_behalf_of IS 'Annex VIII: "Signed for and on behalf of:".';
COMMENT ON COLUMN eu_declaration_signatures.place_of_issue IS 'Annex VIII: "(place and date of issue)", the place.';
COMMENT ON COLUMN eu_declaration_signatures.date_of_issue IS 'Annex VIII: "(place and date of issue)", the date.';
COMMENT ON COLUMN eu_declaration_signatures.signatory_name IS 'Annex VIII: "(name, function) (signature)", the name.';
COMMENT ON COLUMN eu_declaration_signatures.signatory_function IS 'Annex VIII: "(name, function) (signature)", the function.';
COMMENT ON COLUMN eu_declaration_signatures.signature_method IS 'Annex VIII: "(signature)". How the signatory signed: by hand on a printout, with a qualified electronic signature, or another act the signatory recorded. Not a signature image; the product holds none.';
COMMENT ON COLUMN eu_declaration_signatures.signature_reference IS 'Annex VIII: "(signature)". Where the signed copy or the electronic signature can be found. Optional.';
COMMENT ON COLUMN eu_declaration_signatures.content_sha256 IS 'Not an annex item. SHA-256 of the canonical content of the declaration version at the moment of signing; binds the record to exactly what was signed.';
COMMENT ON COLUMN eu_declaration_signatures.recorded_by IS 'Not an annex item. Identity that recorded the signature.';
COMMENT ON COLUMN eu_declaration_signatures.created_at IS 'Not an annex item. When the signature was recorded in the product.';

-- ---------------------------------------------------------------------------------------------------
-- 3. Row-level security and the grant: SELECT and INSERT for the runtime principal (append-only).
DO $$
DECLARE
  v_table text;
BEGIN
  FOREACH v_table IN ARRAY ARRAY[
    'technical_documentation', 'technical_documentation_drawings', 'technical_documentation_standards',
    'technical_documentation_test_reports', 'eu_declarations_of_conformity', 'eu_declaration_signatures'
  ]
  LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', v_table);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', v_table);
    EXECUTE format('CREATE POLICY tenant_isolation ON %I USING (tenant_id = openppwr_current_tenant()) WITH CHECK (tenant_id = openppwr_current_tenant())', v_table);
    EXECUTE format('REVOKE ALL ON %I FROM PUBLIC', v_table);
    EXECUTE format('GRANT SELECT, INSERT ON %I TO openppwr_app', v_table);
  END LOOP;
END $$;

-- ---------------------------------------------------------------------------------------------------
-- 4. Assertions: fail the migration rather than ship a table isolated by convention only, a reference that
-- would break the demonstration reset, or a column that does not say where in the annex it comes from.
DO $assert$
DECLARE
  v_table text;
  v_problem text;
  v_flags record;
  v_tables text[] := ARRAY[
    'technical_documentation', 'technical_documentation_drawings', 'technical_documentation_standards',
    'technical_documentation_test_reports', 'eu_declarations_of_conformity', 'eu_declaration_signatures'];
BEGIN
  FOREACH v_table IN ARRAY v_tables
  LOOP
    SELECT relrowsecurity AS enabled, relforcerowsecurity AS forced INTO v_flags FROM pg_class WHERE oid = v_table::regclass;
    IF NOT v_flags.enabled OR NOT v_flags.forced THEN
      RAISE EXCEPTION 'row-level security is not enabled and forced on %', v_table;
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = v_table AND policyname = 'tenant_isolation') THEN
      RAISE EXCEPTION 'no tenant_isolation policy on %', v_table;
    END IF;
    IF NOT has_table_privilege('openppwr_app', v_table, 'SELECT') OR NOT has_table_privilege('openppwr_app', v_table, 'INSERT') THEN
      RAISE EXCEPTION 'openppwr_app cannot read and insert %', v_table;
    END IF;
    IF has_table_privilege('openppwr_app', v_table, 'UPDATE') OR has_table_privilege('openppwr_app', v_table, 'DELETE') THEN
      RAISE EXCEPTION 'openppwr_app must not update or delete %: the records are append-only', v_table;
    END IF;
    IF has_table_privilege('public', v_table, 'SELECT') THEN
      RAISE EXCEPTION 'PUBLIC can read %', v_table;
    END IF;
    IF NOT EXISTS (
      SELECT 1 FROM pg_constraint c JOIN pg_attribute a ON a.attrelid = c.conrelid AND a.attnum = ANY (c.conkey)
       WHERE c.conrelid = v_table::regclass AND c.contype = 'p' AND a.attname = 'tenant_id') THEN
      RAISE EXCEPTION 'tenant_id is not part of the primary key of %', v_table;
    END IF;
  END LOOP;

  -- Every column carries a comment that says where in Annex VII or VIII it comes from, or that it is not an annex item.
  SELECT string_agg(c.relname || '.' || a.attname, ', ') INTO v_problem
    FROM pg_class c
    JOIN pg_attribute a ON a.attrelid = c.oid AND a.attnum > 0 AND NOT a.attisdropped
   WHERE c.relname = ANY (v_tables) AND c.relnamespace = 'public'::regnamespace
     AND coalesce(col_description(c.oid, a.attnum), '') !~ '(Annex VII|Annex VIII|Article 39|Not an annex item)';
  IF v_problem IS NOT NULL THEN
    RAISE EXCEPTION 'columns without a reference to the annex point they come from: %', v_problem;
  END IF;

  -- Every reference into `packaging` must cascade, otherwise the demonstration reset fails with a foreign key violation.
  SELECT string_agg(DISTINCT cl.relname, ', ') INTO v_problem
    FROM pg_constraint c
    JOIN pg_class cl ON cl.oid = c.conrelid
    JOIN pg_class ref ON ref.oid = c.confrelid
   WHERE c.contype = 'f' AND ref.relname = 'packaging' AND c.confdeltype <> 'c' AND cl.relname = ANY (v_tables);
  IF v_problem IS NOT NULL THEN
    RAISE EXCEPTION 'tables reference packaging without cascade: %', v_problem;
  END IF;

  -- The children reference their parent documentation or declaration with a cascading key, so the chain ends in packaging.
  SELECT string_agg(DISTINCT cl.relname, ', ') INTO v_problem
    FROM pg_constraint c
    JOIN pg_class cl ON cl.oid = c.conrelid
    JOIN pg_class ref ON ref.oid = c.confrelid
   WHERE c.contype = 'f' AND ref.relname IN ('technical_documentation', 'eu_declarations_of_conformity') AND c.confdeltype <> 'c';
  IF v_problem IS NOT NULL THEN
    RAISE EXCEPTION 'tables reference their parent document without cascade: %', v_problem;
  END IF;
END
$assert$;

COMMIT;
