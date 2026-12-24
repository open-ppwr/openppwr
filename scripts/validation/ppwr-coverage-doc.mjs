#!/usr/bin/env node
// SPDX-License-Identifier: Apache-2.0
//
// Writes docs/regulatory/PPWR_COVERAGE.md from scripts/validation/ppwr-obligations.json.
//
// The document is for a reader who wants to know, provision by provision, what the product records and
// checks and what it does not. It is generated, never edited: the register is the single place where a
// status is stated, the coverage gate is the single place where it is measured, and this script only lays
// both out. It refuses to write when the gate has a finding, because a document generated from a register
// the code does not support would put the unsupported claim in front of a reader.
//
//   node scripts/validation/ppwr-coverage-doc.mjs            write the document
//   node scripts/validation/ppwr-coverage-doc.mjs --check    exit 1 when the document differs from the register
//
// Nothing here depends on the clock or on the machine: the same register and the same tree give the same bytes.
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { DEFAULT_PATHS, evaluateCoverage, loadInputs } from './ppwr-coverage-gate.mjs';

const ROOT = resolve(fileURLToPath(new URL('../..', import.meta.url)));
export const DOCUMENT_PATH = 'docs/regulatory/PPWR_COVERAGE.md';

const STATUS_LABEL = Object.freeze({
  COVERED: 'Covered',
  PARTIAL: 'Partial',
  NOT_COVERED: 'Not covered',
  AWAITING_ACT: 'Awaiting act',
  OUTSIDE_SOFTWARE: 'Outside software',
});
const KIND_LABEL = Object.freeze({
  permission: 'Permission',
  exemption: 'Exemption',
  definition: 'Definition',
  presumption: 'Presumption',
  general_clause: 'General clause',
  duty_of_member_state: 'Member State',
  duty_of_commission: 'Commission',
  duty_under_other_law: 'Other law',
});
const OUTSIDE_LABEL = Object.freeze({
  conduct: 'Conduct towards an authority or another party',
  payment: 'Payment or financial guarantee',
  physical: 'Physical handling of goods',
  other_party: 'Duty of a party the product does not serve',
});

// One table cell: no line breaks, no column separators.
const cell = (text) => String(text ?? '').replace(/\r?\n/gu, ' ').replace(/\|/gu, '\\|').trim();
const sentence = (text) => {
  const trimmed = String(text ?? '').trim();
  return trimmed === '' || /[.!?]$/u.test(trimmed) ? trimmed : `${trimmed}.`;
};
const words = (value) => String(value).replace(/_/gu, ' ');
const ratio = (value) => `${value.numerator} of ${value.denominator}${value.percent === null ? '' : ` (${value.percent.toFixed(1)} %)`}`;
const table = (header, rows) => [`| ${header.join(' | ')} |`, `|${header.map(() => '---').join('|')}|`, ...rows.map((row) => `| ${row.map(cell).join(' | ')} |`)];

// What the product does not do for a duty: the stated gaps, the elements the measurement did not find, the
// act it waits for, the reason there is no rule, and the stated limits of what exists.
function doesNot(entry, measurement, acts) {
  const parts = [];
  for (const gap of entry.gaps ?? []) parts.push(sentence(gap));
  const missing = (measurement?.elements ?? []).filter((element) => !element.present);
  if (missing.length > 0) parts.push(`Not found in the code: ${missing.map((element) => `${words(element.kind)} ${element.name}`).join('; ')}.`);
  const facets = measurement?.emptyFacets ?? [];
  if (entry.status !== 'AWAITING_ACT' && facets.length > 0) parts.push(`Nothing named for: ${facets.join(', ')}.`);
  const pending = (entry.actDependency ?? []).filter((link) => acts.get(link.id)?.adopted === false && link.supplies !== 'nothing');
  for (const link of pending) {
    const act = acts.get(link.id);
    const what = { criterion: 'which fixes the criterion', method: 'which fixes the method of calculation', part: 'which supplies a part of the duty' }[link.supplies];
    parts.push(`Waits for ${act.name} (${act.provision}), ${what} and is not adopted.`);
  }
  if (entry.noRuleReason) parts.push(`No rule: ${sentence(entry.noRuleReason)}`);
  for (const limit of entry.limits ?? []) parts.push(sentence(limit));
  return parts.length > 0 ? parts.join(' ') : 'Nothing stated.';
}

const addressees = (entry) => (entry.addressees ?? []).map(words).join(', ');
const date = (entry) => (entry.applicableFrom ?? 'not established');

export function renderCoverageDocument(registry, result) {
  if (result.findings.length > 0) {
    throw new Error(`the coverage gate has ${result.findings.length} finding(s); the document is generated only from a register the code supports (first: [${result.findings[0].code}] ${result.findings[0].id ?? ''} ${result.findings[0].message})`);
  }
  const acts = new Map(registry.commissionActs.map((act) => [act.id, act]));
  const measurementOf = new Map(result.measurements.map((measurement) => [measurement.id, measurement]));
  const { measured, coverage } = result;
  const duties = registry.obligations;
  const inSoftware = duties.filter((entry) => entry.status !== 'OUTSIDE_SOFTWARE');
  const outside = duties.filter((entry) => entry.status === 'OUTSIDE_SOFTWARE');
  const lines = [];
  const push = (...items) => lines.push(...items);

  push(
    '# OpenPPWR and Regulation (EU) 2025/40: what the product records and checks',
    '',
    '<!-- Generated by scripts/validation/ppwr-coverage-doc.mjs from scripts/validation/ppwr-obligations.json. Do not edit: change the register and run the generator. A test compares this file with the generator output. -->',
    '',
    '> **Read this first.**',
    '>',
    '> - Coverage on this page describes the product, not the compliance of anyone who uses it. A duty marked "Covered" means that the product has a place to record the facts, a way to enter and read them, a check and a test of that check. It does not mean that a packaging, an operator or a user of the product complies with the Regulation.',
    '> - Every rule in the product is a draft without legal review. No lawyer has confirmed the reading of the Regulation that the rules and this page rest on.',
    '> - The product and this page come with no warranty. This page is not a statement of conformity and not legal advice.',
    '> - Dates of application and the status of Commission acts are a reading of the text and of public sources as of the dates given below and need human regulatory review.',
    '',
    `Regulation: ${registry.regulation}. Register measured on ${registry.measuredOn} at commit \`${registry.measuredAtCommit}\`; status of Commission acts as of ${registry.actStatusAsOf}.`,
    '',
    '## Coverage',
    '',
    'The numbers are printed by the coverage gate (`npm run ppwr:coverage:gate`), which derives the status of every duty from the code: the database schema, the mounted API routes, the registers of the web interface, the shipped rule packages and the test files. A status that the code does not support fails the gate.',
    '',
    ...table(['Measure', 'Covered duties', 'What the denominator is'], [
      ['(a) Duties that can be checked today', ratio(coverage.checkableToday), 'Duties of operators that neither wait for a Commission act nor lie outside software.'],
      ['(b) Together with duties that wait for an act', ratio(coverage.includingAwaitingActs), 'As (a), plus the duties whose criterion or method a Commission act has yet to fix. They count as not covered.'],
    ]),
    '',
    `Of the ${measured.COVERED} covered duties, **${coverage.checkedByRule.length} are checked by a rule** of the shipped rule package (docs/examples/ppwr-k1-rule-package-2.json) and **${coverage.recordedWithoutRule.length} are recorded without a rule**: the product holds the facts and a person assesses them, because the text gives no basis for a rule or the product cannot know the fact. "Covered" does not mean "checked by a rule" for these ${coverage.recordedWithoutRule.length}.`,
    '',
    ...table(['Duty recorded without a rule', 'Provision', 'Why no rule'], coverage.recordedWithoutRule.map((item) => [`\`${item.id}\``, item.citation ?? '', item.reason ?? ''])),
    '',
    ...table(['Status', 'Duties', 'Meaning'], [
      ...['COVERED', 'PARTIAL', 'NOT_COVERED', 'AWAITING_ACT', 'OUTSIDE_SOFTWARE'].map((status) => [STATUS_LABEL[status], String(measured[status]), registry.statusDefinitions[status]]),
      ['Total', String(duties.length), 'Duties of operators in the register.'],
    ]),
    '',
    `Outside both denominators: ${measured.OUTSIDE_SOFTWARE} duties that are discharged outside software, and ${registry.nonObligations.length} provisions that are not duties of an operator under the Regulation (permissions, exemptions, definitions, presumptions, general clauses, duties of Member States, duties under other law). Both are listed below.`,
    '',
    'One row is one duty of an operator: a paragraph, and a point or a sentence where one paragraph carries different duties. "Manufacturer" is the economic operator of Articles 15 to 22. "Producer" is the party of extended producer responsibility (Article 3(1), point (15)), which may be a manufacturer, an importer or a distributor.',
    '',
    '## Duties, provision by provision',
    '',
    ...table(['Provision', 'Duty', 'Who', 'Applies from', 'Status', 'What the product records and checks', 'What it does not do'], inSoftware.map((entry) => [
      `${entry.provision.citation} (\`${entry.id}\`)`,
      entry.summary,
      addressees(entry),
      date(entry),
      STATUS_LABEL[entry.status],
      entry.productDoes,
      doesNot(entry, measurementOf.get(entry.id), acts),
    ])),
    '',
    '### Dates of application',
    '',
    ...table(['Provision', 'Date in the register', 'Note'], inSoftware.map((entry) => [`${entry.provision.citation} (\`${entry.id}\`)`, date(entry), entry.applicabilityNote])),
    '',
    '### Exceptions named in the text',
    '',
    ...table(['Provision', 'Exceptions'], inSoftware.filter((entry) => (entry.exceptions ?? []).length > 0).map((entry) => [`${entry.provision.citation} (\`${entry.id}\`)`, entry.exceptions.map(sentence).join(' ')])),
    '',
    '### Elements the gate looks for',
    '',
    'For every duty the register names the elements that have to exist. The gate checks each of them in the code on every run.',
    '',
    ...table(['Entry', 'Tables', 'API routes', 'Interface registers', 'Rules', 'Tests'], inSoftware.filter((entry) => Object.values(entry.required).some((list) => list.length > 0)).map((entry) => [
      `\`${entry.id}\``,
      [...new Set(entry.required.schema.map((part) => part.table))].join(', '),
      entry.required.apiRoutes.join(', '),
      entry.required.uiRegisters.join(', '),
      [...entry.required.ruleIds.map((ruleId) => (entry.ruleSubjects?.[ruleId] ? `${ruleId} (about ${entry.ruleSubjects[ruleId]})` : ruleId)), ...entry.required.computedInputs.map((name) => `${name} (calculation)`)].join(', '),
      [...new Set(entry.required.tests.map((part) => part.file))].join(', '),
    ])),
    '',
    '## Duties outside software',
    '',
    'These are duties of operators that no record in this product can discharge or show. They are counted and are in neither denominator.',
    '',
    ...table(['Provision', 'Duty', 'Who', 'Why it is outside software'], outside.map((entry) => [
      `${entry.provision.citation} (\`${entry.id}\`)`,
      entry.summary,
      addressees(entry),
      `${OUTSIDE_LABEL[entry.outsideReason] ?? 'Outside software'}. ${sentence(entry.rationale)}`,
    ])),
    '',
    '## Provisions that are not duties of an operator',
    '',
    'Listed so that nobody takes them for duties, and so that what the product records for them is visible. None of them is in a denominator.',
    '',
    ...table(['Provision', 'Kind', 'What the text says', 'Why it is not counted', 'What the product records'], registry.nonObligations.map((entry) => [
      `${entry.provision.citation} (\`${entry.id}\`)`,
      KIND_LABEL[entry.kind] ?? entry.kind,
      entry.summary,
      entry.whyNotCounted,
      entry.productDoes,
    ])),
    '',
    '## Commission acts the duties depend on',
    '',
    ...table(['Act', 'Empowerment', 'Due', 'Adopted', 'Status note', 'Entries that depend on it'], registry.commissionActs.map((act) => [
      `${act.name} (\`${act.id}\`)`,
      act.provision,
      act.dueDate ?? 'no deadline',
      act.adopted ? 'yes' : 'no',
      act.statusNote ?? '',
      duties.filter((entry) => (entry.actDependency ?? []).some((link) => link.id === act.id)).map((entry) => `\`${entry.id}\` (${entry.actDependency.find((link) => link.id === act.id).supplies})`).join(', ') || 'none',
    ])),
    '',
    'In the last column, "criterion" and "method" mean that the duty waits for the act; "part" means that the act supplies one point and the rest of the duty stands; "nothing" means that the act gives a presumption, a report or guidance and the duty stands without it.',
    '',
    '## Rules that the register places or holds outside',
    '',
    ...table(['Rule', 'Placement', 'Reason'], [
      ...registry.rulePlacement.map((item) => [`\`${item.ruleId}\``, `Article ${item.paragraphs.map((paragraph) => `${item.article}(${paragraph})`).join(', ')}`, item.reason]),
      ...registry.rulesOutsideRegister.map((item) => [`\`${item.ruleId}\``, 'outside the register', item.reason]),
    ]),
    '',
    '## Identifiers of version 1 of the register',
    '',
    'Version 1 had 34 entries, several of which joined more than one duty. Its identifiers are retired and never assigned again.',
    '',
    ...table(['Retired identifier', 'Covered in version 1', 'Replaced by'], registry.retiredIds.map((item) => [`\`${item.id}\``, item.article ?? '', item.replacedBy.map((id) => `\`${id}\``).join(', ')])),
    '',
  );
  return `${lines.join('\n')}`;
}

function parseArguments(argv) {
  const options = { check: false, paths: { ...DEFAULT_PATHS }, output: join(ROOT, DOCUMENT_PATH) };
  for (let index = 0; index < argv.length; index += 1) {
    const argument = argv[index];
    if (argument === '--check') options.check = true;
    else if (argument === '--registry' || argument === '--output') {
      const value = argv[index + 1];
      if (!value || value.startsWith('--')) throw new Error(`${argument} needs a value`);
      if (argument === '--registry') options.paths.registry = resolve(value);
      else options.output = resolve(value);
      index += 1;
    } else throw new Error(`unknown argument ${argument}`);
  }
  return options;
}

export function main(argv = process.argv.slice(2)) {
  let options;
  try {
    options = parseArguments(argv);
  } catch (error) {
    console.error(`PPWR_COVERAGE_DOC_USAGE ${error.message}`);
    console.error('usage: ppwr-coverage-doc.mjs [--check] [--registry <file>] [--output <file>]');
    process.exitCode = 2;
    return;
  }
  let text;
  try {
    const inputs = loadInputs(options.paths);
    text = renderCoverageDocument(inputs.registry, evaluateCoverage(inputs));
  } catch (error) {
    console.error(`PPWR_COVERAGE_DOC_FAIL ${error.message}`);
    process.exitCode = 1;
    return;
  }
  if (options.check) {
    const current = existsSync(options.output) ? readFileSync(options.output, 'utf8').replace(/\r\n/gu, '\n') : null;
    if (current !== text) {
      console.error(`PPWR_COVERAGE_DOC_STALE ${options.output} ${current === null ? 'does not exist' : 'differs from what the register generates'}; run: node scripts/validation/ppwr-coverage-doc.mjs`);
      process.exitCode = 1;
      return;
    }
    console.log(`PPWR_COVERAGE_DOC_PASS ${options.output}`);
    return;
  }
  writeFileSync(options.output, text);
  console.log(`PPWR_COVERAGE_DOC_WRITTEN ${options.output} bytes=${Buffer.byteLength(text)}`);
}

const invokedDirectly = process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (invokedDirectly) main();
