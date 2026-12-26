-- SPDX-License-Identifier: Apache-2.0
-- 134 - The registers of migrations 130 to 132 enter a frozen review, its dossier and the working report, as records of the operator (migration 133).
--
-- Nothing here assesses anything. These registers have no column for a name, an address or a contact of a person, so none is withheld. Free text
-- (basis, reason of a placement, encoded address) is included as recorded.

BEGIN;

SELECT openppwr_attach_dossier_register('component_separability', 'packaging_component_separability_statements',
  'Components separable under mechanical stress (Article 6(9))', 'Komponenty mogące się oddzielić pod naprężeniem mechanicznym (art. 6 ust. 9)', 'Unter mechanischer Belastung lösbare Bestandteile (Artikel 6 Absatz 9)');
SELECT openppwr_attach_dossier_register('packaging_labels', 'packaging_label_statements',
  'Labels on the packaging (Article 12)', 'Etykiety na opakowaniu (art. 12)', 'Kennzeichnungsetiketten der Verpackung (Artikel 12)');
SELECT openppwr_attach_dossier_register('data_carriers', 'packaging_data_carriers',
  'Data carriers of the packaging (Article 12)', 'Nośniki danych opakowania (art. 12)', 'Datenträger der Verpackung (Artikel 12)');
SELECT openppwr_attach_dossier_register('sales_area_exemptions', 'sales_area_exemption_statements',
  'Exempted sales areas (Article 29(11))', 'Zwolnione powierzchnie sprzedaży (art. 29 ust. 11)', 'Befreite Verkaufsflächen (Artikel 29 Absatz 11)');

DO $assert$
BEGIN
  IF (SELECT count(*) FROM openppwr_dossier_registers) <> 16 THEN RAISE EXCEPTION 'the registers of migrations 120 to 132 are not all attached'; END IF;
  IF has_table_privilege('openppwr_assessor', 'openppwr_dossier_register_rows', 'SELECT') OR has_table_privilege('openppwr_verifier', 'openppwr_dossier_register_rows', 'SELECT')
    THEN RAISE EXCEPTION 'the view over the registers must stay closed to the assessor and the verifier'; END IF;
END
$assert$;

COMMIT;
