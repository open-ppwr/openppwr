-- SPDX-License-Identifier: Apache-2.0
-- 109: indexes for the lists of results and gaps at scale (GET /v2/assessments and GET /v2/gaps with the filters packagingId, ruleId,
-- supplierId, status and the search `q`).
--
-- The lists page by (evaluated_at, id) and by gap id, and filter by packaging, rule, supplier and status. Without these indexes a tenant
-- with some hundred thousand results read the whole table for every page. Indexes only: no column, no data and no policy changes, so
-- the row level security of the tables is as it was; an index serves the rows of every tenant, and the policy filters them as before.
--
-- `IF NOT EXISTS`: a database that already has an index of the same name (a manual one made under load) keeps it.

CREATE INDEX IF NOT EXISTS assessments_list_current ON assessments (tenant_id, evaluated_at DESC, id DESC) WHERE status = 'completed';
CREATE INDEX IF NOT EXISTS assessments_list_by_rule ON assessments (tenant_id, rule_id, evaluated_at DESC, id DESC);
CREATE INDEX IF NOT EXISTS assessments_list_by_packaging ON assessments (tenant_id, packaging_id, evaluated_at DESC, id DESC);
CREATE INDEX IF NOT EXISTS gaps_list_by_status ON gaps (tenant_id, status, id);
CREATE INDEX IF NOT EXISTS gaps_list_by_packaging ON gaps (tenant_id, packaging_id, id);
CREATE INDEX IF NOT EXISTS gaps_list_by_rule ON gaps (tenant_id, rule_id, id);
CREATE INDEX IF NOT EXISTS packaging_list_by_supplier ON packaging (tenant_id, supplier_id, id);
