# ACME Synthetic Data Specification

Status: APPROVED FOR ENGINEERING — synthetic specification, fixtures not yet generated

> All companies, products, materials, suppliers and documents in this environment are fictional and generated exclusively for demonstration and testing.

## Organizations

- ACME Packaging Europe GmbH
- ACME Manufacturing Polska Sp. z o.o.
- ACME Components s.r.o.
- ACME Distribution France SAS

## Suppliers

- Example Polymers GmbH
- Sample Foams Sp. z o.o.
- Demo Textiles AG
- Northwind Packaging Components B.V.

## Dataset shape

- 32 packaging records: 12 sales, 6 grouped, 6 transport, 4 e-commerce, 4 reusable.
- 18 materials: 12 plastic (PET, PE and PP, four each, each stating a recycled share of 40 %) and 6 that are not (paper/fibre, glass, aluminium, steel, wood, textile). `isPlastic` is stated on every material, never inferred from the family.
- 40 components and 32 versioned BOMs.
- Four suppliers with distinct evidence completeness profiles.
- CSV and JSON imports: 28 valid rows and 8 invalid rows covering missing identifiers, duplicate key, negative mass, invalid unit, unknown material, invalid packaging type, broken BOM reference and unsupported schema version.

## Figures the demonstration rules read (generator 1.1.0, JSON schema 1.1)

- Every packaging record states its mass (sum of its component masses), so the mass balance reads zero. Two records deviate on purpose:
  ACME-PKG-007 states none, ACME-PKG-009 states 3 % too much.
- The 16 grouped, transport and e-commerce records (ACME-PKG-013 to ACME-PKG-028) state a volume and an occupied volume of 70 %
  (empty space 0.3, containment 0.7). ACME-PKG-015 is occupied by 40 % only; ACME-PKG-021 states no volume.
- Main components are plastic, the second component of ACME-PKG-001 to ACME-PKG-008 is not. The declared recycled content (40 %,
  except ACME-PKG-002 with 5 % and ACME-PKG-006 with none) is compared with the 40 % computed from the plastic parts.
- The legacy rule is unaffected: it reads the declared recycled content only, so 20 / 1 / 1 / 10 and then 22 / 0 / 0 / 10 stand.
- Expected results with the four demonstration rules: see `docs/demo/GUIDED_E2E_DEMO.md` (79 / 3 / 4 / 42, then 86 / 0 / 0 / 42).
- The CSV files carry mass (schema 1.1 header) but no volumes: volumes exist only in the JSON file.

## Stable identifiers

- Tenant: `ACME-EU-DEMO`
- Packaging: `ACME-PKG-001` through `ACME-PKG-032`
- Materials: `ACME-MAT-001` through `ACME-MAT-018`
- Components: `ACME-CMP-001` through `ACME-CMP-040`
- Suppliers: `ACME-SUP-001` through `ACME-SUP-004`
- Evidence: `ACME-EVD-001` onward

Identifiers are newly generated and carry no mapping to any real SKU, material, plant, SAP system or vendor.

## Evidence scenarios

- Supplier 001: complete, clean, accepted evidence.
- Supplier 002: missing recycled-content evidence.
- Supplier 003: expired declaration plus replacement evidence.
- Supplier 004: rejected MIME-mismatched upload followed by clean resubmission.
- One missing evidence item creates a gap, is assigned, uploaded, approved and closes after reassessment.

## Assessment outcomes

- `PASS`: all required inputs/evidence satisfy demonstration rule.
- `FAIL`: known material threshold failure.
- `UNKNOWN`: required evidence or input missing.
- `NOT_APPLICABLE`: rule scope/effective date excludes packaging.

Every result must reference rule ID/version, input snapshot, evidence IDs, explanation key, evaluation time and reviewer status.

## Dossiers

Generate PL, EN and DE variants containing product/BOM, suppliers, evidence manifest, assessment, gaps/remediation, audit verification and SHA-256 manifest. German regulatory wording remains `REQUIRES HUMAN DE REGULATORY REVIEW` until approved.
