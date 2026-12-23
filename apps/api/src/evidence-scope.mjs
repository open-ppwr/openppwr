// Whose file a record may cite.
//
// Before 1.3.0 every register that takes an `evidenceId` checked one thing: that a stored file of the tenant has that
// identifier. A record about packaging A could name the file of packaging B, a file nobody accepted, or a file of
// another supplier, and a rule that read "a file is named" answered PASS on it (review R1, W14).
//
// A stored file has two owners, both recorded when it is uploaded against an evidence requirement:
//   * the packaging of its requirement (`evidence_requirements.packaging_id`), and
//   * the supplier that uploaded it (`evidence_files.supplier_id`); an economic operator is bridged to a supplier by
//     `economic_operators.supplier_id`.
//
// The rule, for the write side:
//   * a record about a packaging may cite only a file bound to a requirement of THAT packaging;
//   * a record about an operator (or about a re-use system, which is the operator that runs it) may cite only a file of
//     the supplier the operator is bridged to, or a document delivered straight to that operator (migration 087);
//   * a file that does not meet this is refused with a stable code of its own. A file that does not exist, or belongs to
//     another tenant, is still `REFERENCE_NOT_FOUND` / `RESOURCE_NOT_FOUND`: the two cases read alike.
//
// The read side (what counts as evidence in an assessment) is `loadCitableEvidence`: the files that are clean, accepted,
// unexpired, bound to a requirement that still stands and not replaced by a newer accepted version of the same
// requirement. Existing records that name another file are not touched; they are read as "no file".

// The type of the file that documents a minimisation assessment (Article 10(4)); the rule of Article 10(1) requires it.
export const MINIMISATION_EVIDENCE_TYPE = 'MINIMISATION_ASSESSMENT';
export const EVIDENCE_OTHER_PACKAGING = 'EVIDENCE_OTHER_PACKAGING';
export const EVIDENCE_OTHER_OPERATOR = 'EVIDENCE_OTHER_OPERATOR';

export const EVIDENCE_NOT_CLEAN = 'EVIDENCE_NOT_CLEAN';
export const EVIDENCE_NOT_ACCEPTED = 'EVIDENCE_NOT_ACCEPTED';
export const EVIDENCE_EXPIRED = 'EVIDENCE_EXPIRED';
export const EVIDENCE_REPLACED = 'EVIDENCE_REPLACED';
export const EVIDENCE_REFUSAL_CODES = Object.freeze([EVIDENCE_OTHER_PACKAGING, EVIDENCE_OTHER_OPERATOR, EVIDENCE_NOT_CLEAN, EVIDENCE_NOT_ACCEPTED, EVIDENCE_EXPIRED, EVIDENCE_REPLACED]);

const REFUSAL_TEXT = {
  [EVIDENCE_OTHER_PACKAGING]: 'names a stored file that does not belong to the packaging of this record.',
  [EVIDENCE_OTHER_OPERATOR]: 'names a stored file that does not belong to the operator of this record.',
  [EVIDENCE_NOT_CLEAN]: 'names a stored file that has not passed the malware scan (pending, infected or scan error).',
  [EVIDENCE_NOT_ACCEPTED]: 'names a stored file that a reviewer has not accepted (pending or rejected).',
  [EVIDENCE_EXPIRED]: 'names a stored file that has expired.',
  [EVIDENCE_REPLACED]: 'names a stored file that a newer accepted version of the same requirement has replaced.',
};

function refuse(code, field) {
  return Object.assign(new Error(`Field "${field}" ${REFUSAL_TEXT[code]}`), { code, status: 422 });
}

// The state of a file at the time of writing. The same conditions are read again when an assessment counts the file
// (`loadCitableEvidence`): a file that was fine when cited and is rejected, expired or replaced later stops counting.
async function assertEvidenceUsable(client, tenantId, evidenceId, field, at) {
  const row = (await client.query(
    `SELECT f.scan_status, f.review_status, f.expires_at,
            EXISTS (SELECT 1 FROM evidence_files n WHERE n.tenant_id = f.tenant_id AND n.version > f.version AND n.scan_status = 'clean' AND n.review_status = 'accepted'
                       AND ((n.requirement_id = f.requirement_id AND f.requirement_id IS NOT NULL)
                         OR (n.document_kind = f.document_kind AND f.document_kind IS NOT NULL AND n.packaging_id = f.packaging_id)
                         OR (n.document_kind = f.document_kind AND f.document_kind IS NOT NULL AND n.operator_id = f.operator_id))) AS replaced
       FROM evidence_files f WHERE f.tenant_id = $1 AND f.id = $2`, [tenantId, evidenceId])).rows[0];
  if (!row) return;
  if (row.scan_status !== 'clean') throw refuse(EVIDENCE_NOT_CLEAN, field);
  if (row.review_status !== 'accepted') throw refuse(EVIDENCE_NOT_ACCEPTED, field);
  if (row.expires_at !== null && new Date(row.expires_at) <= at) throw refuse(EVIDENCE_EXPIRED, field);
  if (row.replaced) throw refuse(EVIDENCE_REPLACED, field);
}

/**
 * Refuses a file that is not the packaging's or the operator's own, or that is not usable (not scanned clean, not accepted,
 * expired or replaced).
 *
 * @param client     tenant-scoped client
 * @param tenantId   tenant of the caller
 * @param evidenceId the file named by the record; null is "no file" and passes
 * @param subject    `{ packagingId }` for a record about a packaging, `{ operatorId }` for a record about an operator
 *                   (`operatorId: null` for a record that names no operator: no file can belong to it)
 * @param field      the name of the field in the request, for the message
 */
export async function assertEvidenceBelongs(client, tenantId, evidenceId, subject, field = 'evidenceId', { at = new Date() } = {}) {
  if (evidenceId === null || evidenceId === undefined) return;
  if (subject && typeof subject.packagingId === 'string') {
    const found = await client.query(
      `SELECT 1 FROM evidence_files f
         LEFT JOIN evidence_requirements r ON r.tenant_id = f.tenant_id AND r.id = f.requirement_id
        WHERE f.tenant_id = $1 AND f.id = $2 AND (r.packaging_id = $3 OR f.packaging_id = $3)`,
      [tenantId, evidenceId, subject.packagingId],
    );
    if (!found.rowCount) throw refuse(EVIDENCE_OTHER_PACKAGING, field);
  } else {
    const operatorId = subject?.operatorId ?? null;
    if (operatorId === null) throw refuse(EVIDENCE_OTHER_OPERATOR, field);
    const found = await client.query(
      `SELECT 1 FROM evidence_files f
         LEFT JOIN economic_operators o ON o.tenant_id = f.tenant_id AND o.supplier_id = f.supplier_id AND f.supplier_id IS NOT NULL
        WHERE f.tenant_id = $1 AND f.id = $2 AND (o.id = $3 OR f.operator_id = $3)`,
      [tenantId, evidenceId, operatorId],
    );
    if (!found.rowCount) throw refuse(EVIDENCE_OTHER_OPERATOR, field);
  }
  await assertEvidenceUsable(client, tenantId, evidenceId, field, at);
}

// The subject of a record of the append-only engine, from its scope columns.
export async function evidenceSubjectOf(client, tenantId, scopeColumns, fallback = null) {
  if (scopeColumns.packaging_id !== undefined) return { packagingId: scopeColumns.packaging_id };
  if (scopeColumns.operator_id !== undefined) return { operatorId: scopeColumns.operator_id };
  if (scopeColumns.reuse_system_id !== undefined) {
    const system = await client.query('SELECT system_operator_id FROM reuse_systems WHERE tenant_id = $1 AND id = $2', [tenantId, scopeColumns.reuse_system_id]);
    return { operatorId: system.rows[0]?.system_operator_id ?? null };
  }
  return fallback ?? { operatorId: null };
}

// SQL fragment: the files of the packagings in `$2::text[]` that count as evidence on the day `$3`. Shared by the
// minimisation readers and the substances assessment so that a route and an assessment cannot disagree (review R1b, N6).
//   anyStatus  true: every file bound to the packaging, whatever its state (the question is only whom it belongs to)
// A file is replaced when a newer version of the same requirement is clean and accepted.
export async function loadCitableEvidence(client, tenantId, packagingIds, { at = new Date(), anyStatus = false, evidenceTypes = null, excludeReplaced = true } = {}) {
  const result = new Map(packagingIds.map((id) => [id, new Set()]));
  if (!packagingIds.length) return result;
  const rows = await client.query(
    `SELECT DISTINCT coalesce(r.packaging_id, e.packaging_id) AS packaging_id, e.id
       FROM evidence_files e LEFT JOIN evidence_requirements r ON r.tenant_id = e.tenant_id AND r.id = e.requirement_id
      WHERE e.tenant_id = $1 AND coalesce(r.packaging_id, e.packaging_id) = ANY($2::text[]) AND (r.id IS NULL OR r.status <> 'superseded')
        AND ($5::text[] IS NULL OR e.evidence_type = ANY($5::text[]))
        AND ($4::boolean OR (e.scan_status = 'clean' AND e.review_status = 'accepted' AND (e.expires_at IS NULL OR e.expires_at > $3::timestamptz)))
        AND ($6::boolean IS NOT TRUE OR NOT EXISTS (SELECT 1 FROM evidence_files n WHERE n.tenant_id = e.tenant_id
                                 AND n.version > e.version AND n.scan_status = 'clean' AND n.review_status = 'accepted'
                                 AND ((n.requirement_id = e.requirement_id AND e.requirement_id IS NOT NULL)
                                   OR (n.packaging_id = e.packaging_id AND n.document_kind = e.document_kind AND e.document_kind IS NOT NULL))))`,
    [tenantId, packagingIds, at.toISOString(), anyStatus, evidenceTypes, excludeReplaced],
  );
  for (const row of rows.rows) result.get(row.packaging_id).add(row.id);
  return result;
}
