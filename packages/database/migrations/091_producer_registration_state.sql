-- Regulation (EU) 2025/40, Article 44(2), (4), (5) and Annex IX, Part A, read from the official text (Cellar, English).
--   44(2): "Producers shall be obliged to register [...] by submitting an application for registration."
--   44(4): producers shall not make packaging available for the first time "if they [...] are not registered".
--   An application and a granted registration are two facts: 44(2) is met by an application, 44(4) needs the registration.
-- producer_epr_status (068) already holds the registration number, the day of registration, the national identification code, the tax
-- identification number, the brand names, the way of meeting Article 45 and the name and code of an organisation. This migration adds
-- only what no column held:
--   * the state of the registration (not registered, applied, registered) and the day of the application;
--   * the telephone numbers of Annex IX, Part A, point 1(a) and 1(b);
--   * the address, telephone, web address and e-mail of the organisation, the mandate of the producer and the day of the statement
--     that the information is true (Part A, point 2).
-- The name, address, web address and e-mail of the producer and of its representative stay in economic_operators and
-- economic_operator_contact_points; they are read from there, not stored a second time. Every new column is NULL for the rows that
-- exist: a row recorded before this migration has no state, and "no state recorded" is not "not registered".

BEGIN;

ALTER TABLE producer_epr_status
  ADD COLUMN registration_state text CHECK (registration_state IS NULL OR registration_state IN ('not_registered', 'applied', 'registered')),
  ADD COLUMN applied_on date CHECK (applied_on IS NULL OR applied_on BETWEEN DATE '2000-01-01' AND DATE '2100-12-31'),
  ADD COLUMN contact_telephone text CHECK (contact_telephone IS NULL OR length(btrim(contact_telephone)) BETWEEN 1 AND 64),
  ADD COLUMN representative_telephone text CHECK (representative_telephone IS NULL OR length(btrim(representative_telephone)) BETWEEN 1 AND 64),
  ADD COLUMN pro_street_and_number text CHECK (pro_street_and_number IS NULL OR length(btrim(pro_street_and_number)) BETWEEN 1 AND 300),
  ADD COLUMN pro_postal_code text CHECK (pro_postal_code IS NULL OR length(btrim(pro_postal_code)) BETWEEN 1 AND 32),
  ADD COLUMN pro_place text CHECK (pro_place IS NULL OR length(btrim(pro_place)) BETWEEN 1 AND 200),
  ADD COLUMN pro_country_code text CHECK (pro_country_code IS NULL OR pro_country_code ~ '^[A-Z]{2}$'),
  ADD COLUMN pro_telephone text CHECK (pro_telephone IS NULL OR length(btrim(pro_telephone)) BETWEEN 1 AND 64),
  ADD COLUMN pro_web_address text CHECK (pro_web_address IS NULL OR length(btrim(pro_web_address)) BETWEEN 1 AND 500),
  ADD COLUMN pro_email text CHECK (pro_email IS NULL OR length(btrim(pro_email)) BETWEEN 3 AND 320),
  ADD COLUMN pro_mandate_reference text CHECK (pro_mandate_reference IS NULL OR length(btrim(pro_mandate_reference)) BETWEEN 1 AND 300),
  ADD COLUMN truth_statement_on date CHECK (truth_statement_on IS NULL OR truth_statement_on BETWEEN DATE '2000-01-01' AND DATE '2100-12-31');

-- The state decides which dates the row may carry. A row without a state keeps the rules of 068 only.
ALTER TABLE producer_epr_status
  ADD CONSTRAINT producer_epr_status_state_dates CHECK (
    registration_state IS NULL
    OR (registration_state = 'not_registered' AND applied_on IS NULL AND registered_on IS NULL AND registration_number IS NULL)
    OR (registration_state = 'applied' AND applied_on IS NOT NULL AND registered_on IS NULL AND registration_number IS NULL)
    OR (registration_state = 'registered' AND registered_on IS NOT NULL AND registration_number IS NOT NULL AND (applied_on IS NULL OR applied_on <= registered_on))),
  -- The details of an organisation belong to a producer that entrusted one, and to nobody else (as for the columns of 068).
  ADD CONSTRAINT producer_epr_status_pro_contact_fields CHECK (
    fulfilment_mode = 'producer_responsibility_organisation'
    OR (pro_street_and_number IS NULL AND pro_postal_code IS NULL AND pro_place IS NULL AND pro_country_code IS NULL AND pro_telephone IS NULL
        AND pro_web_address IS NULL AND pro_email IS NULL AND pro_mandate_reference IS NULL AND truth_statement_on IS NULL));

COMMENT ON COLUMN producer_epr_status.registration_state IS 'Article 44(2) and (4): not_registered = the producer states it has not applied; applied = it submitted an application for registration (44(2)); registered = the registration was granted (44(4), with registered_on and registration_number). NULL = not stated, which is not "not registered".';
COMMENT ON COLUMN producer_epr_status.applied_on IS 'Article 44(2): the day the application for registration was submitted. Required when the state is applied; kept when it is registered.';
COMMENT ON COLUMN producer_epr_status.contact_telephone IS 'Annex IX, Part A, point 1(a): the producer''s "telephone, if any". Free text. NULL = none stated.';
COMMENT ON COLUMN producer_epr_status.representative_telephone IS 'Annex IX, Part A, point 1(b): the telephone of the authorised representative for the extended producer responsibility. Free text. NULL = not stated.';
COMMENT ON COLUMN producer_epr_status.pro_street_and_number IS 'Annex IX, Part A, point 2: the street and number of the producer responsibility organisation. Only with a producer responsibility organisation.';
COMMENT ON COLUMN producer_epr_status.pro_postal_code IS 'Annex IX, Part A, point 2: the postal code of the producer responsibility organisation. Only with a producer responsibility organisation.';
COMMENT ON COLUMN producer_epr_status.pro_place IS 'Annex IX, Part A, point 2: the place of the producer responsibility organisation. Only with a producer responsibility organisation.';
COMMENT ON COLUMN producer_epr_status.pro_country_code IS 'Annex IX, Part A, point 2: the country of the producer responsibility organisation (ISO 3166-1 alpha-2, shape checked only). Only with a producer responsibility organisation.';
COMMENT ON COLUMN producer_epr_status.pro_telephone IS 'Annex IX, Part A, point 2: the telephone of the producer responsibility organisation. Only with a producer responsibility organisation.';
COMMENT ON COLUMN producer_epr_status.pro_web_address IS 'Annex IX, Part A, point 2: the web address of the producer responsibility organisation. Only with a producer responsibility organisation.';
COMMENT ON COLUMN producer_epr_status.pro_email IS 'Annex IX, Part A, point 2: the e-mail address of the producer responsibility organisation. Only with a producer responsibility organisation.';
COMMENT ON COLUMN producer_epr_status.pro_mandate_reference IS 'Annex IX, Part A, point 2: the mandate of the represented producer, as a reference to the stored document or its wording. Only with a producer responsibility organisation.';
COMMENT ON COLUMN producer_epr_status.truth_statement_on IS 'Annex IX, Part A, point 2: the day of the statement that "the information provided is true". Only with a producer responsibility organisation.';

-- The view expands p.* when it is created: it is replaced so that it carries the new columns, which come last.
CREATE OR REPLACE VIEW producer_epr_status_current WITH (security_invoker = true) AS
  SELECT p.* FROM producer_epr_status p
   WHERE NOT EXISTS (SELECT 1 FROM producer_epr_status s WHERE s.tenant_id = p.tenant_id AND s.supersedes_id = p.id);

DO $assert$
DECLARE v_problem text;
BEGIN
  SELECT string_agg(a.attname, ', ') INTO v_problem
    FROM pg_attribute a
   WHERE a.attrelid = 'producer_epr_status'::regclass AND a.attnum > 0 AND NOT a.attisdropped
     AND coalesce(col_description(a.attrelid, a.attnum), '') !~ '(Article[s]? [0-9]+|Annex [IVX]+|Not an Article item)';
  IF v_problem IS NOT NULL THEN RAISE EXCEPTION 'columns of producer_epr_status without a reference to the provision they come from: %', v_problem; END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_attribute WHERE attrelid = 'producer_epr_status_current'::regclass AND attname = 'registration_state' AND NOT attisdropped) THEN
    RAISE EXCEPTION 'producer_epr_status_current does not carry the registration state';
  END IF;
  IF has_table_privilege('openppwr_app', 'producer_epr_status', 'UPDATE') OR has_table_privilege('openppwr_app', 'producer_epr_status', 'DELETE') THEN
    RAISE EXCEPTION 'producer_epr_status is append-only: the application role must not hold UPDATE or DELETE';
  END IF;
END;
$assert$;

COMMIT;
