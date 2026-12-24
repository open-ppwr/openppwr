-- SPDX-License-Identifier: Apache-2.0
-- 117: the refusal of a dossier is an event of the audit chain.
--
-- A dossier is built from a frozen review; before building, the API compares the review with the rows it was made from. A review that differs (a result, gap, rule,
-- evidence file or packaging it quotes is missing or changed) is refused, and the refusal is evidence that someone with write access to the table tried to put
-- another review in front of a reader. A line in the process log is not enough: it is not in the chain, it is not verified, and it is rotated.
--
-- Scope: one action, `dossier.refused`, for one principal, `openppwr_app` (the principal that serves the request that generates the dossier, as for
-- `dossier.generated`). No other principal gains anything, no table or function changes, nothing already recorded is touched. The registry matches names exactly.

BEGIN;

INSERT INTO audit_action_registry (action_pattern, allowed_principal) VALUES ('dossier.refused', 'openppwr_app')
ON CONFLICT (action_pattern, allowed_principal) DO NOTHING;

COMMIT;
