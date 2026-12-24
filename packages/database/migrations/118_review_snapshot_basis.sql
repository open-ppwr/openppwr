-- SPDX-License-Identifier: Apache-2.0
-- 118: the rows a frozen review was made from are recorded by the database, at the freeze, where the writer of the review cannot reach them.
--
-- A review snapshot is written by the verifier (migration 115). The dossier compared the review with the database only for the existence of what it quotes, so a
-- holder of the verifier's password could write a review of its own: an old PASS in place of the result in force, a FAIL left out, a rejected proposal as PASS,
-- an open gap as closed, another name of the organisation, other explanations. This migration closes that at the source.
--
-- When a row is inserted into `review_snapshots`, a SECURITY DEFINER trigger (not the verifier, which has no right to the table below) writes, in the same
-- transaction, what the database holds at that instant: every assessment in force (identity, result, rule version, subject, explanation, evidence), every gap with
-- its status, the organisation, and the scalar data of every packaging. The table is append-only and holds a copy that nobody but the trigger writes. The dossier
-- (`openppwr_snapshot_basis_differences`) requires the review to equal this record, as sets and in content.
--
-- A review in schema 1 (before 2.0.0) has no such record and is not compared with one: the dossier of a schema 1 review is built as before and says in its limits that
-- it carries no link to the rows. A review in schema 2 without a record (written before this migration) is refused.

BEGIN;

CREATE TABLE review_snapshot_basis (
  tenant_id uuid NOT NULL,
  snapshot_id uuid NOT NULL,
  kind text NOT NULL CHECK (kind IN ('assessment', 'gap', 'organization', 'packaging')),
  item_id text NOT NULL,
  facts jsonb NOT NULL,
  recorded_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, snapshot_id, kind, item_id),
  FOREIGN KEY (tenant_id, snapshot_id) REFERENCES review_snapshots (tenant_id, id) ON DELETE CASCADE
);
COMMENT ON TABLE review_snapshot_basis IS 'Not an Article item. What the database held when a review was frozen, written by the trigger of review_snapshots and by nothing else; the dossier requires the review to equal it.';

ALTER TABLE review_snapshot_basis ENABLE ROW LEVEL SECURITY;
ALTER TABLE review_snapshot_basis FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON review_snapshot_basis USING (tenant_id = openppwr_current_tenant()) WITH CHECK (tenant_id = openppwr_current_tenant());

REVOKE ALL ON review_snapshot_basis FROM PUBLIC;
GRANT SELECT ON review_snapshot_basis TO openppwr_app;

-- Nobody changes or removes a record by hand; it goes only with its review (the cascade of the foreign key, which runs one trigger level deeper).
CREATE FUNCTION review_snapshot_basis_guard() RETURNS trigger
LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
BEGIN
  IF TG_OP = 'DELETE' AND pg_trigger_depth() > 1 THEN RETURN OLD; END IF;
  RAISE EXCEPTION 'the record of a frozen review is not changed' USING ERRCODE = 'insufficient_privilege';
END $$;
REVOKE ALL ON FUNCTION review_snapshot_basis_guard() FROM PUBLIC;
CREATE TRIGGER review_snapshot_basis_append_only BEFORE UPDATE OR DELETE ON review_snapshot_basis
  FOR EACH ROW EXECUTE FUNCTION review_snapshot_basis_guard();

CREATE FUNCTION review_snapshot_record_basis() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  INSERT INTO review_snapshot_basis (tenant_id, snapshot_id, kind, item_id, facts)
  SELECT NEW.tenant_id, NEW.id, 'assessment', a.id::text, jsonb_build_object(
      'id', a.id, 'packagingId', a.packaging_id, 'subject', jsonb_build_object('kind', a.subject_kind) || a.subject, 'ruleId', a.rule_id, 'ruleVersion', a.rule_version,
      'supersedesId', a.supersedes_id, 'inputSnapshot', a.input_snapshot, 'evidenceSnapshot', a.evidence_snapshot, 'outcome', r.outcome, 'explanation', r.explanation,
      'evidenceIds', r.evidence_ids)
    FROM assessments a JOIN assessment_results r ON r.tenant_id = a.tenant_id AND r.assessment_id = a.id
   WHERE a.tenant_id = NEW.tenant_id AND a.status = 'completed';
  INSERT INTO review_snapshot_basis (tenant_id, snapshot_id, kind, item_id, facts)
  SELECT NEW.tenant_id, NEW.id, 'gap', g.id, jsonb_build_object(
      'id', g.id, 'packaging_id', g.packaging_id, 'subject', jsonb_build_object('kind', g.subject_kind) || g.subject, 'rule_id', g.rule_id, 'rule_version', g.rule_version,
      'deduplication_key', g.deduplication_key, 'current_assessment_id', g.current_assessment_id, 'status', g.status, 'owner_id', g.owner_id,
      'remediation_notes', g.remediation_notes, 'remediation_evidence_ids', g.remediation_evidence_ids, 'history', g.history)
    FROM gaps g WHERE g.tenant_id = NEW.tenant_id;
  INSERT INTO review_snapshot_basis (tenant_id, snapshot_id, kind, item_id, facts)
  SELECT NEW.tenant_id, NEW.id, 'organization', t.id::text, jsonb_build_object('id', t.id, 'slug', t.slug, 'name', t.name, 'disclaimer', t.disclaimer)
    FROM tenants t WHERE t.id = NEW.tenant_id;
  INSERT INTO review_snapshot_basis (tenant_id, snapshot_id, kind, item_id, facts)
  SELECT DISTINCT ON (p.id) NEW.tenant_id, NEW.id, 'packaging', p.id, jsonb_build_object(
      'id', p.id, 'name', p.name, 'packagingType', p.packaging_type, 'country', p.country, 'recycledContentPct', p.recycled_content_pct,
      'supplier', jsonb_build_object('id', p.supplier_id, 'name', s.name))
    FROM packaging p JOIN suppliers s ON s.tenant_id = p.tenant_id AND s.id = p.supplier_id
    JOIN boms b ON b.tenant_id = p.tenant_id AND b.packaging_id = p.id AND b.status = 'approved'
   WHERE p.tenant_id = NEW.tenant_id ORDER BY p.id;
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION review_snapshot_record_basis() FROM PUBLIC;
-- Owned by the privileged owner, as every definer function is (it is BYPASSRLS; the function filters by the tenant of the new row itself). The owner reads what the record
-- is made of and is the only principal that writes the record.
ALTER FUNCTION review_snapshot_record_basis() OWNER TO openppwr_security_owner;
GRANT SELECT ON assessments, assessment_results, gaps, tenants, packaging, suppliers, boms TO openppwr_security_owner;
GRANT INSERT ON review_snapshot_basis TO openppwr_security_owner;
CREATE TRIGGER review_snapshots_record_basis AFTER INSERT ON review_snapshots
  FOR EACH ROW EXECUTE FUNCTION review_snapshot_record_basis();

-- The review against its record: what differs, at most 20 items. It runs with the rights of the caller, so the tenant policy applies to both sides.
CREATE FUNCTION openppwr_snapshot_basis_differences(p_snapshot uuid) RETURNS TABLE (kind text, item_id text, why text)
LANGUAGE sql STABLE SET search_path = public, pg_temp AS $$
  WITH snap AS (SELECT snapshot FROM review_snapshots WHERE id = p_snapshot AND tenant_id = openppwr_current_tenant()),
  quoted AS (
    SELECT 'assessment'::text AS kind, e ->> 'id' AS item_id, jsonb_build_object(
        'id', e -> 'id', 'packagingId', e -> 'packagingId', 'subject', e -> 'subject', 'ruleId', e -> 'ruleId', 'ruleVersion', e -> 'ruleVersion',
        'supersedesId', e -> 'supersedesId', 'inputSnapshot', e -> 'inputSnapshot', 'evidenceSnapshot', e -> 'evidenceSnapshot', 'outcome', e -> 'outcome',
        'explanation', e -> 'explanation', 'evidenceIds', e -> 'evidenceIds') AS facts
      FROM snap, jsonb_array_elements(coalesce(snap.snapshot -> 'assessments', '[]'::jsonb)) AS e
    UNION ALL
    SELECT 'gap', e ->> 'id', jsonb_build_object(
        'id', e -> 'id', 'packaging_id', e -> 'packaging_id', 'subject', e -> 'subject', 'rule_id', e -> 'rule_id', 'rule_version', e -> 'rule_version',
        'deduplication_key', e -> 'deduplication_key', 'current_assessment_id', e -> 'current_assessment_id', 'status', e -> 'status', 'owner_id', e -> 'owner_id',
        'remediation_notes', e -> 'remediation_notes', 'remediation_evidence_ids', e -> 'remediation_evidence_ids', 'history', e -> 'history')
      FROM snap, jsonb_array_elements(coalesce(snap.snapshot -> 'gaps', '[]'::jsonb)) AS e
    UNION ALL
    SELECT 'organization', snap.snapshot -> 'organization' ->> 'id', jsonb_build_object(
        'id', snap.snapshot -> 'organization' -> 'id', 'slug', snap.snapshot -> 'organization' -> 'slug', 'name', snap.snapshot -> 'organization' -> 'name',
        'disclaimer', snap.snapshot -> 'organization' -> 'disclaimer')
      FROM snap
    UNION ALL
    SELECT 'packaging', e ->> 'id', jsonb_build_object(
        'id', e -> 'id', 'name', e -> 'name', 'packagingType', e -> 'packagingType', 'country', e -> 'country', 'recycledContentPct', e -> 'recycledContentPct',
        'supplier', jsonb_build_object('id', e -> 'supplier' -> 'id', 'name', e -> 'supplier' -> 'name'))
      FROM snap, jsonb_array_elements(coalesce(snap.snapshot -> 'packaging', '[]'::jsonb)) AS e
  ),
  twice AS (SELECT q.kind, q.item_id FROM quoted q GROUP BY q.kind, q.item_id HAVING count(*) > 1),
  recorded AS (SELECT b.kind, b.item_id, b.facts FROM review_snapshot_basis b WHERE b.snapshot_id = p_snapshot AND b.tenant_id = openppwr_current_tenant()),
  compared AS (
    SELECT coalesce(q.kind, r.kind) AS kind, coalesce(q.item_id, r.item_id) AS item_id,
           CASE WHEN r.facts IS NULL THEN 'not in the record of the freeze' WHEN q.facts IS NULL THEN 'in the record of the freeze, missing from the review' ELSE 'differs from the record of the freeze' END AS why
      FROM quoted q FULL JOIN recorded r ON r.kind = q.kind AND r.item_id = q.item_id
     WHERE q.facts IS DISTINCT FROM r.facts
    UNION ALL
    SELECT t.kind, t.item_id, 'listed more than once' FROM twice t
  )
  SELECT c.kind, c.item_id, c.why FROM compared c ORDER BY c.kind, c.item_id LIMIT 20
$$;
REVOKE ALL ON FUNCTION openppwr_snapshot_basis_differences(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION openppwr_snapshot_basis_differences(uuid) TO openppwr_app;

COMMIT;
