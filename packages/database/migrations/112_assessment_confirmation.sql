-- SPDX-License-Identifier: Apache-2.0
-- 112: an assessment that an incremental run found unchanged is confirmed, not written again.
--
-- An incremental run evaluates the pairs whose inputs may have changed. Most of them have not: the evaluation gives the same input, the same evidence, the same rule
-- version and the same result as the assessment on record. Writing a new assessment, a new result, a new gap decision and a new audit event for each of them records
-- nothing that is not already recorded and costs most of the run. `confirmed_at` records the instant such an evaluation found the assessment still true; the
-- freshness of an assessment (the review readiness, the selection of the next incremental run) is the later of `recorded_at` and `confirmed_at`.
--
-- Nothing is rewritten: the column is new and empty, no assessment, result or gap changes, and a database that never confirms anything behaves as before.

BEGIN;

ALTER TABLE assessments ADD COLUMN confirmed_at timestamptz;
COMMENT ON COLUMN assessments.confirmed_at IS 'Not an Article item. Database time at which an incremental run evaluated the pair again and found input, evidence, rule version and result unchanged; NULL when it never did. Freshness is the later of recorded_at and confirmed_at.';

COMMIT;
