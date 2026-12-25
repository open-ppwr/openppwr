// SPDX-License-Identifier: Apache-2.0
//
// The registers of operator duties: one component that renders any register from its description.
//
// `registers-spec.js` says what each register is; this file turns that into a list, a form and a correction
// flow. There is deliberately no per-register component. Twenty-two copies of "load, show, enter, correct" would be
// twenty-two places for the next defect to hide, and every defect this project has had in a screen of this kind -
// a button that answers 403, a missing value shown as zero, an error in the wrong language - is a property of the
// pattern, not of one register.
//
// What the screen guarantees, each of which `test/registers.test.mjs` asserts on rendered output:
//   * no control edits or deletes an entry; a correction is a new entry that names the one it replaces;
//   * the form is drawn only for a role that holds the permission the API route checks;
//   * a value that is not established reads "not established" - never 0, never "no";
//   * a three-valued field has three states, and a PATCH field has a fourth, "leave unchanged";
//   * a refusal is explained in the language of the screen, beside the form that was refused;
//   * the form sends only fields the API accepts.

import { useCallback, useEffect, useMemo, useState } from 'react';
import { Locked, lockOf } from './Locked.jsx';
import { enumLabel, translate } from './i18n.js';
import { appendPage, nextCursorOf, pagePath } from './paging.js';
import { permissionLabel } from './RoleMatrix.jsx';
import { DOCUMENT_FORMATS, documentBannerKey, documentFilename, withQuery } from './results-logic.js';
import {
  CHOOSER_MAX_PAGES, CHOOSER_PAGE_LIMIT, assertSendable, buildPayload, deriveRows, describeRefusal, emptyRow, emptyValues, fillRoute, isStanding, optionsOf,
  loadAllPages, prefillCorrection, shortId, targetFor, registerUsesChooser, assessmentChoices, evidenceChoices, mandateChoices, substanceResultChoices,
} from './registers-logic.js';
import { REGISTER_BY_ID, REGISTER_GROUPS, REGISTERS } from './registers-spec.js';
import { DocumentUpload } from './DocumentUpload.jsx';
import { uploadSubject } from './document-upload-logic.js';
import { ROLE_FILTERS, filterRegisters, localizeProvision, narrowChoices, provisionsOf, registerToShow } from './registers-index.js';
import { CustomView, QuantityImport } from './RegisterViews.jsx';

const FORMAT_FEATURES = ['groupedForConveniencePurchase', 'groupedNecessaryForHandling', 'unprocessedFreshFruitVegetables', 'prepackedContentMassG', 'filledAndConsumedOnPremises', 'horecaEstablishmentHasDrinkingWater', 'individualPortionCondiment', 'providedWithTakeawayReadyFood', 'medicalIndividualisedCareSetting', 'accommodationIndividualBookingOnly', 'wallThicknessMicrons', 'requiredForHygiene', 'looseFoodWastagePrevention'];
const keyOf = (id) => id.replaceAll('-', '_');
const label = (locale, name) => translate(locale, `rf_${name}`);
const registerName = (locale, id) => translate(locale, `rg_${keyOf(id)}`);
const valueLabel = (locale, value) => {
  const text = translate(locale, `rv_${String(value)}`);
  return text === `rv_${String(value)}` ? String(value) : text;
};

// `{name}` placeholders in a catalog string. The values are numbers, identifiers and labels from this module -
// never text from a response.
export function fill(text, values = {}) {
  return String(text).replace(/\{(\w+)\}/gu, (match, name) => (Object.hasOwn(values, name) ? String(values[name]) : match));
}

// "Drawings and schemes, row 2: Reference" for `drawings[1].reference`.
export function pathLabel(locale, path) {
  return String(path).split('.').map((part) => {
    const match = /^([A-Za-z]+)(?:\[(\d+)\])?$/u.exec(part);
    if (!match) return part;
    const base = label(locale, match[1]);
    return match[2] === undefined ? base : fill(`${base}, ${translate(locale, 'regRowN').toLowerCase()}`, { n: Number(match[2]) + 1 });
  }).join(' - ');
}

// ---------------------------------------------------------------------------------------------------
// Reading: cells

function Unset({ locale }) {
  return <em className="reg-unset">{translate(locale, 'regUnset')}</em>;
}

// A value the register does not hold is shown as not established; an empty free-text note or identifier is a
// dash, because an empty note is not an unestablished fact.
function Cell({ locale, column, row, operators }) {
  const value = row[column.name];
  const empty = value === null || value === undefined || value === '';
  const dash = <span>—</span>;
  const missing = column.fact ? <Unset locale={locale} /> : dash;
  switch (column.type) {
    case 'tri':
      if (value === true) return <span className="badge">{translate(locale, 'regYes')}</span>;
      if (value === false) return <span className="badge">{translate(locale, 'regNo')}</span>;
      return <Unset locale={locale} />;
    case 'enum':
      return empty ? missing : <span className="badge">{valueLabel(locale, value)}</span>;
    case 'date':
      return empty ? missing : <time dateTime={String(value).slice(0, 10)}>{String(value).slice(0, 10)}</time>;
    case 'datetime':
      return empty ? dash : <time dateTime={String(value)}>{new Date(value).toLocaleString(locale)}</time>;
    case 'id':
      return empty ? missing : <code title={String(value)}>{shortId(value)}</code>;
    case 'operatorRef': {
      const found = (operators || []).find((item) => item.id === value);
      return empty ? missing : <span title={String(value)}>{found ? found.legalName : shortId(value)}</span>;
    }
    case 'roles':
      return Array.isArray(value) && value.length > 0 ? <span>{value.map((role) => valueLabel(locale, role)).join(', ')}</span> : dash;
    case 'languages':
      return Array.isArray(value) && value.length > 0 ? <code>{value.join(', ')}</code> : missing;
    case 'registry':
      return value ? <span>{value.number} ({value.country})</span> : <Unset locale={locale} />;
    case 'address':
      return value
        ? <span>{[value.line, [value.postalCode, value.city].filter(Boolean).join(' '), value.countryCode].filter(Boolean).join(', ')}</span>
        : <Unset locale={locale} />;
    case 'marking': {
      if (!value) return dash;
      const parts = [
        value.designationBasis && valueLabel(locale, value.designationBasis),
        value.typeNumber && `${label(locale, 'typeNumber')}: ${value.typeNumber}`,
        value.batchNumber && `${label(locale, 'batchNumber')}: ${value.batchNumber}`,
        value.serialNumber && `${label(locale, 'serialNumber')}: ${value.serialNumber}`,
        value.manufacturerDetailsLocation && valueLabel(locale, value.manufacturerDetailsLocation),
      ].filter(Boolean);
      return parts.length > 0 ? <span>{parts.join('; ')}</span> : <Unset locale={locale} />;
    }
    case 'result': {
      // A result below the detection limit has a limit and no value. It is shown as "below X", never as 0.
      const unit = row.valueUnit || '';
      if (row.value === null || row.value === undefined) {
        if (row.valueQualifier === 'below_detection_limit' && row.detectionLimit !== null && row.detectionLimit !== undefined) {
          return <span>{fill(translate(locale, 'regBelowLimit'), { limit: `${row.detectionLimit} ${unit}`.trim() })}</span>;
        }
        return <Unset locale={locale} />;
      }
      return <span>{`${row.value} ${unit}`.trim()}</span>;
    }
    case 'substances':
      return Array.isArray(value) && value.length > 0
        ? <span>{value.map((item) => item.substanceName).join(', ')}</span>
        : <span>—</span>;
    case 'amount':
      return row.concentrationValue === null || row.concentrationValue === undefined
        ? <Unset locale={locale} />
        : <span>{`${row.concentrationValue} ${row.concentrationUnit || ''}`.trim()}</span>;
    case 'reuseSystemRef':
      return empty ? <Unset locale={locale} /> : <code title={String(value)}>{shortId(value)}</code>;
    case 'formatFeatures': {
      // Only the features that were stated are listed; a feature that was not stated is not shown as "no".
      const stated = FORMAT_FEATURES.filter((name) => row[name] !== null && row[name] !== undefined);
      return stated.length > 0
        ? <ul className="reg-features">{stated.map((name) => <li key={name}>{label(locale, name)}: {typeof row[name] === 'boolean' ? translate(locale, row[name] ? 'regYes' : 'regNo') : String(row[name])}</li>)}</ul>
        : <Unset locale={locale} />;
    }
    case 'state':
      return row.superseded ? <span className="badge badge-superseded">{translate(locale, 'regReplaced')}</span> : <span className="badge badge-current">{translate(locale, 'regStanding')}</span>;
    case 'withdrawn':
      return row.withdrawn
        ? <span className="badge badge-withdrawn">{fill(translate(locale, 'regWithdrawn'), { reason: row.withdrawalReason || '' })}</span>
        : <span>{translate(locale, 'regNotWithdrawn')}</span>;
    case 'requestStatus':
      return row.response?.status ? <span className="badge">{valueLabel(locale, row.response.status)}</span> : <Unset locale={locale} />;
    default:
      return empty ? missing : <span>{String(value)}</span>;
  }
}

// ---------------------------------------------------------------------------------------------------
// Reading: the table. There is no edit and no delete here, by construction: the only row actions are a correction
// (a new entry), a withdrawal (a new entry) and a link to the entries that belong to this one.

export function RegisterRows({ t, locale, register, rows, operators, actions, busy, correctingId }) {
  const children = REGISTERS.filter((item) => item.parent?.register === register.id);
  const canCorrect = Boolean(actions?.onCorrect);
  const action = (register.actions || [])[0];
  const showActions = canCorrect || Boolean(actions?.onWithdraw) || children.length > 0;
  return <div className="table-wrap" data-testid={`reg-rows-${register.id}`} role="region" tabIndex={0} aria-label={registerName(locale, register.id)}>
    <table>
      <caption className="visually-hidden">{registerName(locale, register.id)}</caption>
      <thead><tr>
        {register.columns.map((column) => <th key={column.name} scope="col">{label(locale, column.name)}</th>)}
        {showActions && <th scope="col">{t('regActions')}</th>}
      </tr></thead>
      <tbody>{rows.map((row) => <tr key={row.id} data-currency={row.superseded ? 'superseded' : undefined}>
        {register.columns.map((column) => <td key={column.name}><Cell locale={locale} column={column} row={row} operators={operators} /></td>)}
        {showActions && <td className="row-actions">
          {canCorrect && isStanding(row) && <Locked t={t} id={`reg-correct-${row.id}`} className="quiet"
            lock={lockOf({ busy, precondition: correctingId === row.id && 'regStopCorrecting' })}
            onClick={() => actions.onCorrect(row)}>{t('regCorrect')}</Locked>}
          {actions?.onWithdraw && action && action.applies(row) && <Locked t={t} id={`reg-withdraw-${row.id}`} className="quiet"
            lock={lockOf({ busy })} onClick={() => actions.onWithdraw(row)}>{t('regWithdrawClaim')}</Locked>}
          {children.map((child) => isStanding(row) && <Locked t={t} id={`reg-open-${child.id}-${row.id}`} key={child.id} className="quiet"
            lock={lockOf({ busy })} onClick={() => actions?.onOpenChild?.(child, row)}>{registerName(locale, child.id)}</Locked>)}
        </td>}
      </tr>)}</tbody>
    </table>
  </div>;
}

// ---------------------------------------------------------------------------------------------------
// Reading: a generated Annex document. The text is the API's, in the language of the screen; the German review
// marker arrives inside it and is shown as sent.

export function DocumentView({ t, locale, register, state, download, downloadResult }) {
  const document = state.doc;
  if (!document) return <p className="table-empty" data-testid="reg-doc-none" role="status">{t('regDocNone')}</p>;
  const gaps = document.gaps || [];
  const signature = register.id === 'declaration' || register.id === 'declaration-signatures' ? document.signature : null;
  const banner = documentBannerKey(document);
  return <div className="reg-document" data-testid={`reg-doc-${register.id}`} lang={document.locale || locale}>
    {banner && <p className={`reg-doc-banner ${banner.level}`} data-testid="reg-doc-banner" data-level={banner.level} role="status"><strong>{t(banner.key)}</strong></p>}
    {download && <div className="reg-doc-downloads" role="group" aria-label={t('regDownloadHeading')}>
      <span>{t('regDownloadHeading')}</span>
      {DOCUMENT_FORMATS.map((item) => <button key={item.format} type="button" className="quiet" data-testid={`reg-doc-download-${item.format}`} onClick={() => download(item, document)}>{t(item.labelKey)}</button>)}
      {downloadResult && <small data-testid="reg-doc-download-result" role="status">{downloadResult}</small>}
    </div>}
    <dl className="doc-meta">
      <dt>{t('regDocStatus')}</dt><dd><span className="badge">{valueLabel(locale, String(document.status || '').toLowerCase())}</span></dd>
      <dt>{t('regDocVersion')}</dt><dd>{document.version ?? <Unset locale={locale} />}</dd>
      {signature && <><dt>{t('regDocSignature')}</dt><dd>{t(`regSig${signature.state}`) === `regSig${signature.state}` ? signature.state : t(`regSig${signature.state}`)}</dd></>}
      {document.contentSha256 && <><dt>{t('regDocDigest')}</dt><dd><code>{document.contentSha256}</code></dd></>}
      {document.regulatoryReview && <><dt>{t('regDocReview')}</dt><dd data-testid="reg-doc-review">{document.regulatoryReview}</dd></>}
    </dl>
    <h3>{t('regDocGaps')}</h3>
    {gaps.length === 0
      ? <p className="field-help" data-testid="reg-doc-no-gaps">{t('regDocNoGaps')}</p>
      : <ul data-testid="reg-doc-gaps">{gaps.map((gap) => <li key={`${gap.ref}-${gap.label}`}>{gap.label} <small>({gap.ref})</small></li>)}</ul>}
    {document.text && <>
      <h3>{t('regDocText')}</h3>
      <pre className="reg-doc-text" tabIndex={0}>{document.text}</pre>
    </>}
    {document.disclaimer && <p className="field-help"><strong>{t('regDocDisclaimer')}:</strong> {document.disclaimer}</p>}
  </div>;
}

// ---------------------------------------------------------------------------------------------------
// Writing: the form, from the description.

function triOptions(field, locale) {
  // In a PATCH the empty value means "send nothing", so "not established" needs a value of its own.
  if (field.patch) {
    return [['', translate(locale, 'regUnchanged')], ['null', translate(locale, 'regUnset')], ['true', translate(locale, 'regYes')], ['false', translate(locale, 'regNo')]];
  }
  const options = [['', field.required ? translate(locale, 'regChoose') : translate(locale, 'regUnset')], ['true', translate(locale, 'regYes')]];
  if (!field.noFalse) options.push(['false', translate(locale, 'regNo')]);
  return options;
}

function FieldControl({ locale, field, value, root, onChange, operators, choices, idBase, describedBy }) {
  const id = `${idBase}-${field.name}`;
  const hintable = ['assessment', 'evidenceFile', 'mandate', 'substanceResult'].includes(field.type);
  const common = { id, 'aria-describedby': [describedBy, hintable ? `${id}-hint` : null].filter(Boolean).join(' ') || undefined, 'aria-required': field.required ? true : undefined };
  const labelText = label(locale, field.name);
  const mark = field.required ? ` (${translate(locale, 'regRequiredMark')})` : '';
  const update = (event) => onChange(event.target.value);
  let control;
  let emptyHint = null;
  let uploadButton = null;
  switch (field.type) {
    case 'textarea':
      control = <textarea {...common} rows={3} value={value} onChange={update} />;
      break;
    case 'date':
      control = field.patch
        ? <span className="reg-patch-date">
          <input {...common} type="date" value={value === 'null' ? '' : value} readOnly={value === 'null'} onChange={update} />
          <label className="reg-inline"><input type="checkbox" checked={value === 'null'} onChange={(event) => onChange(event.target.checked ? 'null' : '')} /> {translate(locale, 'regUnset')}</label>
        </span>
        : <input {...common} type="date" value={value} onChange={update} />;
      break;
    case 'country':
      control = <input {...common} type="text" maxLength={2} autoCapitalize="characters" autoComplete="off" value={value} onChange={update} />;
      break;
    case 'number':
      control = <input {...common} type="text" inputMode="decimal" autoComplete="off" value={value} onChange={update} />;
      break;
    case 'integer':
      control = <input {...common} type="text" inputMode="numeric" autoComplete="off" value={value} onChange={update} />;
      break;
    case 'enum': {
      const options = optionsOf(field, root);
      const first = field.patch ? [['', translate(locale, 'regUnchanged')], ['null', translate(locale, 'regUnset')]]
        : [['', field.required ? translate(locale, 'regChoose') : translate(locale, 'regUnset')]];
      control = <select {...common} value={value} onChange={update}>
        {first.map(([optionValue, text]) => <option key={`first-${optionValue}`} value={optionValue}>{text}</option>)}
        {options.map((option) => <option key={option} value={option}>{valueLabel(locale, option)}</option>)}
      </select>;
      break;
    }
    case 'tri':
      control = <select {...common} value={value} onChange={update}>
        {triOptions(field, locale).map(([optionValue, text]) => <option key={optionValue} value={optionValue}>{text}</option>)}
      </select>;
      break;
    case 'operator':
      control = <select {...common} value={value} onChange={update}>
        <option value="">{field.required ? translate(locale, 'regChoose') : translate(locale, 'regUnset')}</option>
        {(operators || []).map((operator) => <option key={operator.id} value={operator.id}>{operator.legalName}</option>)}
      </select>;
      break;
    case 'documentation':
      // The technical documentation this declaration refers to, offered from what is recorded for the packaging.
      control = <select {...common} value={value} onChange={update}>
        <option value="">{translate(locale, 'regChoose')}</option>
        {((choices || {}).documentation || []).map((item) => <option key={item.id} value={item.id}>{item.label}</option>)}
      </select>;
      break;
    case 'reuseSystem':
      control = <select {...common} value={value} onChange={update}>
        <option value="">{translate(locale, 'regUnset')}</option>
        {((choices || {}).reuseSystem || []).map((item) => <option key={item.id} value={item.id}>{item.label}</option>)}
      </select>;
      break;
    case 'assessment':
    case 'evidenceFile':
    case 'mandate': {
      const list = (choices || {})[field.type] || [];
      control = <select {...common} value={value} onChange={update}>
        <option value="">{translate(locale, field.type === 'assessment' ? 'regAssessmentChoose' : field.type === 'mandate' ? 'regMandateChoose' : 'regEvidenceChoose')}</option>
        {list.map((item) => <option key={item.id} value={item.id}>{item.label}</option>)}
      </select>;
      if (list.length === 0) emptyHint = translate(locale, field.type === 'assessment' ? 'regAssessmentNone' : field.type === 'mandate' ? 'regMandateNone' : (choices || {}).openUpload ? 'regEvidenceNoneUpload' : 'regEvidenceNone');
      if (list.length === 0 && field.type === 'evidenceFile' && (choices || {}).openUpload) uploadButton = <button type="button" className="quiet" data-testid="reg-upload-open" onClick={choices.openUpload}>{translate(locale, 'regEvidenceUpload')}</button>;
      else if (field.type === 'assessment') emptyHint = translate(locale, 'regAssessmentHelp');
      break;
    }
    case 'substanceResult': {
      const list = substanceResultChoices((choices || {}).substanceResults, root?.resultKind);
      control = <select {...common} value={value} onChange={update}>
        <option value="">{translate(locale, 'regResultChoose')}</option>
        {list.map((item) => <option key={item.id} value={item.id}>{item.label}</option>)}
      </select>;
      if (list.length === 0) emptyHint = translate(locale, 'regResultNone');
      break;
    }
    case 'languages':
      control = <input {...common} type="text" autoComplete="off" value={value} onChange={update} />;
      break;
    case 'uuid':
      control = <input {...common} type="text" autoComplete="off" spellCheck={false} value={value} onChange={update} />;
      break;
    default:
      control = <input {...common} type={field.inputType || 'text'} autoComplete="off" value={value} onChange={update} />;
  }
  return <div className="reg-field" data-testid={`reg-field-${field.name}`}>
    <label htmlFor={id}>{labelText}{mark}</label>
    {control}
    {emptyHint && <small className="field-help" id={`${id}-hint`} data-testid={`reg-hint-${field.name}`}>{emptyHint}</small>}
    {uploadButton}
  </div>;
}

function Fields({ locale, fields, values, root, onChange, operators, choices, idBase }) {
  const t = (key) => translate(locale, key);
  return fields.filter((field) => !field.hidden && (!field.showIf || field.showIf(root))).map((field) => {
    if (field.type === 'group') {
      return <fieldset key={field.name} className="reg-group" data-testid={`reg-group-${field.name}`}>
        <legend>{label(locale, field.name)}{field.required ? ` (${t('regRequiredMark')})` : ''}</legend>
        <Fields locale={locale} fields={field.fields} values={values[field.name] || {}} root={root} operators={operators} choices={choices}
          idBase={`${idBase}-${field.name}`} onChange={(name, value) => onChange(field.name, { ...(values[field.name] || {}), [name]: value })} />
      </fieldset>;
    }
    if (field.type === 'list') {
      const rows = values[field.name] || [];
      return <fieldset key={field.name} className="reg-group" data-testid={`reg-list-${field.name}`}>
        <legend>{label(locale, field.name)}</legend>
        {rows.map((row, index) => <fieldset key={`${field.name}-${index}`} className="reg-row">
          <legend>{fill(t('regRowN'), { n: index + 1 })}</legend>
          <Fields locale={locale} fields={field.fields} values={row} root={row} operators={operators} choices={choices}
            idBase={`${idBase}-${field.name}-${index}`}
            onChange={(name, value) => onChange(field.name, rows.map((item, at) => (at === index ? { ...item, [name]: value } : item)))} />
          <button type="button" className="quiet" data-testid={`reg-discard-${field.name}-${index}`}
            onClick={() => onChange(field.name, rows.filter((_item, at) => at !== index))}>{t('regDiscardRow')}</button>
        </fieldset>)}
        <button type="button" className="quiet" data-testid={`reg-add-${field.name}`}
          onClick={() => onChange(field.name, [...rows, emptyRow(field.fields)])}>{t('regAddRow')}</button>
      </fieldset>;
    }
    return <FieldControl key={field.name} locale={locale} field={field} value={values[field.name] ?? ''} root={root}
      operators={operators} choices={choices} idBase={idBase} onChange={(value) => onChange(field.name, value)} />;
  });
}

// What a refused or incomplete form says, in the language of the screen, and where. `role="alert"` makes a screen
// reader read it when it appears; the reference line lets a person quote it.
export function FormProblem({ t, locale, problem }) {
  if (!problem) return null;
  let message;
  if (problem.kind === 'missing') message = fill(t('regValidationMissing'), { fields: problem.fields.map((path) => pathLabel(locale, path)).join(', ') });
  else if (problem.kind === 'invalid') message = fill(t('regValidationInvalid'), { fields: problem.fields.map((path) => pathLabel(locale, path)).join(', ') });
  else if (problem.kind === 'nothing') message = t('regValidationNothing');
  else message = fill(t(problem.key), { field: problem.field ? label(locale, problem.field) : '' });
  return <div className="reg-problem" role="alert" tabIndex={-1} data-testid="reg-problem" data-problem={problem.kind}>
    <strong>{t('regErrTitle')}</strong>
    <p>{message}</p>
    {problem.kind === 'refused' && (problem.code || problem.correlationId) && <small>
      {problem.code && <>{t('regErrCode')}: <code>{problem.code}</code></>}
      {problem.code && problem.correlationId && ' · '}
      {problem.correlationId && <>{t('supportReference')}: <code>{problem.correlationId}</code></>}
    </small>}
  </div>;
}

export function RegisterForm({
  t, locale, form, values, operators, choices, problem, saving, busy, signedOut, missingTarget, correctingRow, onChange, onSubmit, onCancelCorrection, idBase, title, submitLabel, help,
}) {
  const heading = title || (correctingRow ? t('regCorrectionTitle') : t('regFormTitle'));
  const lock = lockOf({ signedOut, precondition: missingTarget && 'regLockNeedsTarget', busy: busy || saving });
  const headingId = `${idBase}-title`;
  return <section className="reg-form" aria-labelledby={headingId} data-testid={`reg-form-${idBase}`}>
    <h3 id={headingId}>{heading}</h3>
    {correctingRow && <p className="field-help" data-testid="reg-correcting">{fill(t('regCorrecting'), { id: shortId(correctingRow.id) })}</p>}
    {form.emptyBody && <p className="field-help">{t('regEmptyBodyHelp')}</p>}
    {form.patch && <p className="field-help">{t('regPatchHelp')}</p>}
    {help && <p className="field-help">{help}</p>}
    <Fields locale={locale} fields={form.fields} values={values} root={values} operators={operators} choices={choices} idBase={idBase} onChange={onChange} />
    <FormProblem t={t} locale={locale} problem={problem} />
    <div className="actions">
      <Locked t={t} id={`reg-save-${idBase}`} lock={lock} onClick={onSubmit}>{saving ? t('regSaving') : (submitLabel || t('regSave'))}</Locked>
      {correctingRow && <button type="button" className="quiet" data-testid="reg-stop-correcting" onClick={onCancelCorrection}>{t('regStopCorrecting')}</button>}
    </div>
  </section>;
}

// ---------------------------------------------------------------------------------------------------
// The panel

const ROWS_LIMIT = 100;

function useLoaded(api, request, deps, onExpired) {
  const [state, setState] = useState({ status: 'idle' });
  const [reloads, setReloads] = useState(0);
  useEffect(() => {
    if (!request) { setState({ status: 'idle' }); return undefined; }
    let active = true;
    setState((previous) => ({ status: 'loading', previous: previous.items })); // eslint-disable-line react-hooks/exhaustive-deps
    const read = request.paged ? loadAllPages(api, request.paged, { isActive: () => active }) : api(request.path);
    read.then((body) => {
      if (body?.aborted) return;
      if (active) setState({ status: 'ready', body });
    }).catch((error) => {
      if (!active) return;
      if (error?.status === 401) onExpired?.(error);
      setState({ status: 'error', error });
    });
    return () => { active = false; };
    // The request is rebuilt on every render; the caller names what actually changes it.
  }, [...deps, reloads]); // eslint-disable-line react-hooks/exhaustive-deps
  return [state, () => setReloads((value) => value + 1)];
}

export function RegistersPanel({ locale, identity, api, rawFetch, busy, onSessionEnded, focus }) {
  const t = useCallback((key) => translate(locale, key), [locale]);
  const ready = Boolean(identity);
  const can = (permission) => Boolean(identity?.permissions?.includes(permission));
  const canRead = can('read');

  const [registerId, setRegisterId] = useState('operators');
  const [packagingId, setPackagingId] = useState('');
  const [recordedTick, setRecordedTick] = useState(0);
  const [operatorId, setOperatorId] = useState('');
  const [parentId, setParentId] = useState('');
  const [systemId, setSystemId] = useState('');
  const [componentId, setComponentId] = useState('');
  const [role, setRole] = useState('all');
  const [registerQuery, setRegisterQuery] = useState('');
  const [packagingQuery, setPackagingQuery] = useState('');
  const [operatorQuery, setOperatorQuery] = useState('');
  const [systemQuery, setSystemQuery] = useState('');
  const [currentOnly, setCurrentOnly] = useState(false);
  const [extraRows, setExtraRows] = useState([]);
  const [extraCursor, setExtraCursor] = useState(undefined);
  const [downloadResult, setDownloadResult] = useState('');
  const [uploadOpen, setUploadOpen] = useState(false);

  // A link on the results or gaps list lands here: it names the register and the packaging, and `nonce` makes the same
  // link usable twice. The panel is scrolled into view so the person sees where they arrived.
  useEffect(() => {
    if (!focus?.nonce || !REGISTER_BY_ID.has(focus.registerId)) return;
    setRegisterId(focus.registerId);
    setPackagingId(focus.packagingId || '');
    setParentId('');
    if (typeof document !== 'undefined') document.getElementById('registers')?.scrollIntoView?.({ block: 'start' });
  }, [focus?.nonce]); // eslint-disable-line react-hooks/exhaustive-deps

  const register = REGISTER_BY_ID.get(registerId);
  const target = targetFor(register, { packagingId, operatorId, parentId, systemId, componentId });
  useEffect(() => { setDownloadResult(''); }, [registerId, packagingId]);
  useEffect(() => { setUploadOpen(false); }, [registerId]);
  const documentSubject = registerUsesChooser(register, 'evidenceFile') && identity?.role !== 'supplier_user' ? uploadSubject(register, { packagingId, operatorId }) : null;

  // PDF, JSON and text of the document on screen. The request is the one the API serves; the response is saved as a
  // file under the name the API would give it. A refusal is shown beside the buttons, not thrown into the page.
  const downloadDocument = rawFetch ? async (item, document) => {
    try {
      const suffix = item.format === 'pdf' ? '.pdf' : item.format === 'text' ? '.txt' : '';
      const path = `${fillRoute(register.list.route, target.params)}${suffix}?locale=${encodeURIComponent(document?.locale || locale)}${Number.isInteger(document?.version) ? `&version=${document.version}` : ''}`;
      const response = await rawFetch(path);
      if (!response.ok) throw new Error(String(response.status));
      const blob = await response.blob();
      const name = documentFilename(document, document?.locale || locale, item.extension);
      const link = window.document.createElement('a');
      link.href = URL.createObjectURL(new Blob([blob], { type: item.mime }));
      link.download = name;
      window.document.body.append(link); link.click(); link.remove();
      URL.revokeObjectURL(link.href);
      setDownloadResult(fill(translate(locale, 'regDownloadDone'), { name }));
    } catch {
      setDownloadResult(translate(locale, 'regDownloadFailed'));
    }
  } : null;

  // ---- choosers: packaging, operators and the parent entries of a child register --------------------------
  const [packagings, packagingsState] = useLoaded(api, ready && canRead ? { path: '/v2/catalog/packaging', paged: (cursor) => pagePath('/v2/catalog/packaging', { limit: CHOOSER_PAGE_LIMIT, cursor }) } : null, [ready, canRead, identity?.tenantId], onSessionEnded);
  const [operatorsLoad, reloadOperators] = useLoaded(api, ready && canRead ? { path: '/v2/economic-operators', paged: (cursor) => pagePath('/v2/economic-operators', { limit: CHOOSER_PAGE_LIMIT, cursor }) } : null, [ready, canRead, identity?.tenantId], onSessionEnded);
  const packagingItems = packagings.status === 'ready' ? packagings.body.items || [] : [];
  const operators = operatorsLoad.status === 'ready' ? operatorsLoad.body.items || [] : [];
  void packagingsState;

  const parentRegister = register.parent ? REGISTER_BY_ID.get(register.parent.register) : null;
  const parentRequest = parentRegister && packagingId && canRead ? { path: fillRoute(parentRegister.list.route, { id: packagingId }), paged: (cursor) => `${pagePath(fillRoute(parentRegister.list.route, { id: packagingId }), { limit: CHOOSER_PAGE_LIMIT, cursor })}&current=true` } : null;
  const [parents] = useLoaded(api, parentRequest, [registerId, packagingId, canRead], onSessionEnded);
  const parentItems = parents.status === 'ready' ? parents.body.items || [] : [];

  // The components a component register can be opened for: those of the approved bill of materials of the packaging.
  const componentRequest = register.scope === 'component' && packagingId && canRead ? { path: `/v2/packaging/${encodeURIComponent(packagingId)}/component-facts` } : null;
  const [componentLoad] = useLoaded(api, componentRequest, [registerId, packagingId, canRead], onSessionEnded);
  const componentIds = componentLoad.status === 'ready' ? componentLoad.body.componentIds || [] : [];

  // The technical documentation a declaration refers to: read from the API, so it survives a page reload.
  const documentationRequest = registerId === 'declaration' && packagingId && canRead ? { path: `/v2/packaging/${packagingId}/technical-documentation?locale=${encodeURIComponent(locale)}` } : null;
  const [documentationLoad] = useLoaded(api, documentationRequest, [registerId, packagingId, canRead, recordedTick], onSessionEnded);
  const documentations = documentationLoad.status === 'ready' && documentationLoad.body?.documentationId
    ? [{ id: documentationLoad.body.documentationId, label: fill(t('regDocumentationOption'), { version: documentationLoad.body.version, id: shortId(documentationLoad.body.documentationId) }) }] : [];
  // The re-use systems a declaration can name, read from the register of systems.
  const reuseSystemRequest = (registerId === 'reuse-declarations' || register.scope === 'reuseSystem') && canRead ? { path: '/v2/reuse-systems', paged: (cursor) => `${pagePath('/v2/reuse-systems', { limit: CHOOSER_PAGE_LIMIT, cursor })}&current=true` } : null;
  const [reuseSystemLoad] = useLoaded(api, reuseSystemRequest, [registerId, canRead, recordedTick], onSessionEnded);
  const reuseSystems = reuseSystemLoad.status === 'ready' ? (reuseSystemLoad.body.items || []).map((item) => ({ id: item.id, label: `${item.systemName} (${shortId(item.id)})` })) : [];
  // Recent assessments of the chosen packaging (change-log), uploaded evidence files and recorded mandates: the
  // identifiers a person used to type.
  const assessmentRequest = registerUsesChooser(register, 'assessment') && packagingId && canRead ? { path: pagePath(withQuery('/v2/assessments', { packagingId }), { limit: 50 }) } : null;
  const [assessmentLoad] = useLoaded(api, assessmentRequest, [registerId, packagingId, canRead, recordedTick], onSessionEnded);
  const evidenceRequest = registerUsesChooser(register, 'evidenceFile') && canRead ? { path: pagePath('/v2/evidence', { limit: 100 }) } : null;
  const [evidenceLoad] = useLoaded(api, evidenceRequest, [registerId, canRead, recordedTick], onSessionEnded);
  const resultRequest = (route) => (registerUsesChooser(register, 'substanceResult') && packagingId && canRead
    ? { path: pagePath(`/v2/packaging/${encodeURIComponent(packagingId)}/${route}`, { limit: 100 }) } : null);
  const [heavyMetalLoad] = useLoaded(api, resultRequest('heavy-metal-results'), [registerId, packagingId, canRead, recordedTick], onSessionEnded);
  const [pfasLoad] = useLoaded(api, resultRequest('pfas-results'), [registerId, packagingId, canRead, recordedTick], onSessionEnded);
  const fillText = (text, values) => fill(text, values);
  const choices = {
    documentation: documentations,
    reuseSystem: reuseSystems,
    assessment: assessmentLoad.status === 'ready'
      ? assessmentChoices(assessmentLoad.body.items, fillText, { option: t('regAssessmentOption'), outcome: (value) => enumLabel(locale, value) }) : [],
    evidenceFile: evidenceLoad.status === 'ready' ? evidenceChoices(evidenceLoad.body.items, fillText, { option: t('regEvidenceOption') }) : [],
    mandate: mandateChoices(operatorsLoad.status === 'ready' ? operatorsLoad.body.items : [], fillText, { option: t('regMandateOption') }),
    substanceResults: {
      heavyMetals: heavyMetalLoad.status === 'ready' ? heavyMetalLoad.body.items : [],
      pfas: pfasLoad.status === 'ready' ? pfasLoad.body.items : [],
    },
    openUpload: documentSubject ? () => { setUploadOpen(true); window.document?.getElementById('doc-upload')?.scrollIntoView?.({ block: 'nearest' }); } : null,
  };
  const chooserTruncated = [packagings, operatorsLoad, parents, reuseSystemLoad].some((load) => load.status === 'ready' && load.body?.truncated);

  // ---- the register itself -------------------------------------------------------------------------------
  const listRequest = useMemo(() => {
    if (!ready || !canRead || !target.ready || register.view === 'custom') return null;
    const base = fillRoute(register.list.route, target.params);
    if (register.view === 'document') return { path: `${base}?locale=${encodeURIComponent(locale)}` };
    if (register.view === 'record' || register.list.derive === 'history') return { path: base };
    const limit = register.list.derive ? 500 : ROWS_LIMIT;
    const filter = register.current && currentOnly ? '&current=true' : '';
    return { path: `${pagePath(base, { limit })}${filter}` };
  }, [ready, canRead, target.key, registerId, currentOnly, locale]); // eslint-disable-line react-hooks/exhaustive-deps
  const [loaded, reload] = useLoaded(api, listRequest, [ready, canRead, target.key, registerId, currentOnly, locale], onSessionEnded);
  useEffect(() => { setExtraRows([]); setExtraCursor(undefined); }, [target.key, registerId, currentOnly]);

  const view = useMemo(() => {
    if (loaded.status !== 'ready') return null;
    if (register.view === 'document') return { doc: loaded.body };
    if (register.view === 'record') return { items: [{ id: loaded.body.packagingId, ...loaded.body }], hasMore: false };
    return deriveRows(register, loaded.body, target);
  }, [loaded, registerId, target.key]); // eslint-disable-line react-hooks/exhaustive-deps
  const rows = view?.items ? [...view.items, ...extraRows] : [];
  // The cursor of the next page: the one of the first answer until "load more" has read a page, then the one of the latest page.
  const nextCursor = extraCursor === undefined ? (view?.nextCursor ?? null) : extraCursor;
  const hasMore = Boolean(nextCursor);

  const [loadingMore, setLoadingMore] = useState(false);
  const loadMore = async () => {
    setLoadingMore(true);
    try {
      const base = fillRoute(register.list.route, target.params);
      const filter = register.current && currentOnly ? '&current=true' : '';
      const body = await api(`${pagePath(base, { limit: ROWS_LIMIT, cursor: nextCursor })}${filter}`);
      setExtraRows((existing) => appendPage(existing, body.items || []));
      setExtraCursor(nextCursorOf(body));
    } catch (error) {
      if (error?.status === 401) onSessionEnded?.(error);
    } finally { setLoadingMore(false); }
  };

  // ---- the form -------------------------------------------------------------------------------------------
  const write = register.write;
  const mayWrite = ready && Boolean(write) && can(write.permission);
  const [values, setValues] = useState(() => emptyValues(write?.fields || []));
  const [problem, setProblem] = useState(null);
  const [saving, setSaving] = useState(false);
  const [recorded, setRecorded] = useState(null);
  const [correcting, setCorrecting] = useState(null);
  const [withdrawing, setWithdrawing] = useState(null);
  const [withdrawValues, setWithdrawValues] = useState({ reason: '' });

  useEffect(() => {
    setValues(emptyValues(write?.fields || []));
    setProblem(null); setRecorded(null); setCorrecting(null); setWithdrawing(null);
  }, [registerId]); // eslint-disable-line react-hooks/exhaustive-deps

  // A declaration refers to a technical documentation, and a signature to a version of the declaration. Where the
  // screen already knows the value it is offered, in the field, still editable.
  useEffect(() => {
    if (registerId === 'declaration' && documentations.length > 0 && values.documentationId === '') setValues((current) => ({ ...current, documentationId: documentations[0].id }));
    if (registerId === 'declaration-signatures' && view?.doc?.version && values.version === '') setValues((current) => ({ ...current, version: String(view.doc.version) }));
  }, [registerId, view?.doc?.version, documentations[0]?.id]); // eslint-disable-line react-hooks/exhaustive-deps

  const send = async (form, params, body) => {
    const path = fillRoute(form.route, params);
    return api(path, { method: form.method, headers: { 'content-type': 'application/json' }, body: JSON.stringify(assertSendable(form, body)) });
  };

  const submit = async () => {
    const { payload, missing, invalid } = buildPayload(write, values);
    if (write.patch && missing.includes('form')) { setProblem({ kind: 'nothing' }); return; }
    const fieldsMissing = missing.filter((path) => path !== 'form');
    if (fieldsMissing.length > 0) { setProblem({ kind: 'missing', fields: fieldsMissing }); return; }
    if (invalid.length > 0) { setProblem({ kind: 'invalid', fields: invalid }); return; }
    setSaving(true); setProblem(null); setRecorded(null);
    try {
      const result = await send(write, target.params, payload);
      setRecorded(result);
      setRecordedTick((value) => value + 1);
      setValues(emptyValues(write.fields)); setCorrecting(null);
      setExtraRows([]); setExtraCursor(undefined);
      reload();
      if (registerId === 'operators') reloadOperators();
      if (registerId === 'operator-roles' || registerId === 'operator-mandates') reloadOperators();
    } catch (error) {
      if (error?.status === 401) onSessionEnded?.(error);
      setProblem({ kind: 'refused', ...describeRefusal(error) });
    } finally { setSaving(false); }
  };

  const submitWithdrawal = async () => {
    const action = register.actions[0];
    const { payload, missing } = buildPayload(action, withdrawValues);
    if (missing.length > 0) { setProblem({ kind: 'missing', fields: missing }); return; }
    setSaving(true); setProblem(null); setRecorded(null);
    try {
      await send(action, { ...target.params, [action.rowParam]: withdrawing.id }, payload);
      setWithdrawing(null); setWithdrawValues({ reason: '' });
      setRecorded({ done: true });
      setExtraRows([]); setExtraCursor(undefined);
      reload();
    } catch (error) {
      if (error?.status === 401) onSessionEnded?.(error);
      setProblem({ kind: 'refused', ...describeRefusal(error) });
    } finally { setSaving(false); }
  };

  const chooseRegister = (id) => {
    setRegisterId(id); setParentId('');
    if (!REGISTER_BY_ID.get(id).parent) setParentId('');
  };

  const openChild = (child, row) => {
    setRegisterId(child.id); setParentId(row.id);
  };

  const rowActions = {
    onCorrect: write?.correction && mayWrite ? (row) => {
      setValues(prefillCorrection(write, row)); setCorrecting(row); setProblem(null); setRecorded(null); setWithdrawing(null);
    } : null,
    onWithdraw: mayWrite && register.actions?.length && can(register.actions[0].permission) ? (row) => {
      setWithdrawing(row); setProblem(null); setRecorded(null); setCorrecting(null);
    } : null,
    onOpenChild: openChild,
  };

  // ---- rendering ----------------------------------------------------------------------------------------------
  const shownOperators = narrowChoices(operators, operatorQuery, (item) => item.legalName, operatorId);
  const shownPackagings = narrowChoices(packagingItems, packagingQuery, (item) => `${item.name || ''} ${item.id}`, packagingId);
  const shownSystems = narrowChoices(reuseSystems, systemQuery, (item) => item.label, systemId);
  const searchBox = (id, labelKey, value, onChange, total, shown) => <label htmlFor={id} className="reg-search">{t(labelKey)}
    <input id={id} data-testid={id} type="search" value={value} onChange={(event) => onChange(event.target.value)} autoComplete="off" />
    {value && <small className="field-help" role="status" data-testid={`${id}-count`}>{fill(t('regSearchCount'), { shown, total })}</small>}
  </label>;
  const targetPicker = (() => {
    if (register.scope === 'tenant') return null;
    return <div className="form-grid reg-target">
      {register.scope === 'operator' && <>
        {searchBox('reg-operator-search', 'regSearchOperator', operatorQuery, setOperatorQuery, operators.length, shownOperators.length)}
        <label htmlFor="reg-operator">{t('regOperator')}
          <select id="reg-operator" data-testid="reg-operator" value={operatorId} onChange={(event) => setOperatorId(event.target.value)}>
            <option value="">{t('regChoose')}</option>
            {shownOperators.map((operator) => <option key={operator.id} value={operator.id}>{operator.legalName}</option>)}
          </select>
        </label></>}
      {register.scope === 'reuseSystem' && <>
        {searchBox('reg-system-search', 'regSearchSystem', systemQuery, setSystemQuery, reuseSystems.length, shownSystems.length)}
        <label htmlFor="reg-system">{t('regReuseSystem')}
          <select id="reg-system" data-testid="reg-system" value={systemId} onChange={(event) => setSystemId(event.target.value)}>
            <option value="">{t('regChoose')}</option>
            {shownSystems.map((item) => <option key={item.id} value={item.id}>{item.label}</option>)}
          </select>
        </label></>}
      {(register.scope === 'packaging' || register.scope === 'child' || register.scope === 'component') && <>
        {searchBox('reg-packaging-search', 'regSearchPackaging', packagingQuery, setPackagingQuery, packagingItems.length, shownPackagings.length)}
        <label htmlFor="reg-packaging">{t('regPackaging')}
          <select id="reg-packaging" data-testid="reg-packaging" value={packagingId} onChange={(event) => { setPackagingId(event.target.value); setParentId(''); setComponentId(''); }}>
            <option value="">{t('regChoose')}</option>
            {shownPackagings.map((item) => <option key={item.id} value={item.id}>{item.name ? `${item.name} (${item.id})` : item.id}</option>)}
          </select>
        </label></>}
      {register.scope === 'component' && <label htmlFor="reg-component">{t('regComponent')}
        <select id="reg-component" data-testid="reg-component" value={componentId} onChange={(event) => setComponentId(event.target.value)}>
          <option value="">{t('regChoose')}</option>
          {componentIds.map((id) => <option key={id} value={id}>{id}</option>)}
        </select>
      </label>}
      {register.scope === 'child' && <label htmlFor="reg-parent">{t(register.parent.register === 'authority-requests' ? 'regParentRequest' : register.parent.register === 'substances-assessments' ? 'regParentAssessment' : 'regParentMeasure')}
        <select id="reg-parent" data-testid="reg-parent" value={parentId} onChange={(event) => setParentId(event.target.value)}>
          <option value="">{t('regChoose')}</option>
          {parentItems.map((item) => <option key={item.id} value={item.id}>{`${String(item[register.parent.label] || item.id).slice(0, 80)} (${shortId(item.id)})`}</option>)}
        </select>
      </label>}
    </div>;
  })();

  const noTargetsAvailable = (() => {
    if (!ready || !canRead) return null;
    if (register.scope === 'operator' && operatorsLoad.status === 'ready' && operators.length === 0) return t('regNoOperator');
    if (register.scope === 'reuseSystem' && reuseSystemLoad.status === 'ready' && reuseSystems.length === 0) return t('regNoReuseSystem');
    if ((register.scope === 'packaging' || register.scope === 'child' || register.scope === 'component') && packagings.status === 'ready' && packagingItems.length === 0) return t('regNoPackaging');
    if (register.scope === 'component' && packagingId && componentLoad.status === 'ready' && componentIds.length === 0) return t('regNoComponent');
    if (register.scope === 'child' && packagingId && parents.status === 'ready' && parentItems.length === 0) return t('regNoParent');
    return null;
  })();

  const bodyState = (() => {
    if (!ready) return <p className="locked-hint" data-testid="reg-signed-out">{t('lockedHint')}</p>;
    if (!canRead) return <p className="table-empty" role="status" data-testid="reg-no-read">{fill(t('regReadOnlyNeeds'), { permission: permissionLabel(locale, 'read') })}</p>;
    if (noTargetsAvailable) return <p className="table-empty" role="status" data-testid="reg-no-targets">{noTargetsAvailable}</p>;
    if (!target.ready) return <p className="table-empty" role="status" data-testid="reg-select-target">{t('regSelectTarget')}</p>;
    if (register.view === 'custom') return <CustomView register={register} t={t} locale={locale} api={api} rawFetch={rawFetch} target={target} operators={operators} onSessionEnded={onSessionEnded} />;
    if (loaded.status === 'loading' || loaded.status === 'idle') return <p className="table-empty" role="status" aria-busy="true" data-testid="reg-loading">{t('regLoading')}</p>;
    if (loaded.status === 'error') {
      const info = describeRefusal(loaded.error);
      if (register.view === 'document' && info.status === 404) return <DocumentView t={t} locale={locale} register={register} state={{ doc: null }} />;
      return <div className="reg-problem" role="alert" data-testid="reg-load-error">
        <strong>{t('regErrReadTitle')}</strong>
        <p>{fill(t(info.key), { field: info.field ? label(locale, info.field) : '' })}</p>
        <small>{info.code && <>{t('regErrCode')}: <code>{info.code}</code></>}{info.correlationId && <> · {t('supportReference')}: <code>{info.correlationId}</code></>}</small>
        <button type="button" className="quiet" data-testid="reg-reload" onClick={reload}>{t('regReload')}</button>
      </div>;
    }
    if (register.view === 'document') return <DocumentView t={t} locale={locale} register={register} state={view} download={downloadDocument} downloadResult={downloadResult} />;
    if (rows.length === 0) return <p className="table-empty" role="status" data-testid="reg-empty">{t('regEmpty')}</p>;
    return <>
      <RegisterRows t={t} locale={locale} register={register} rows={rows} operators={operators} actions={rowActions} busy={busy || saving} correctingId={correcting?.id} />
      <div className="table-footer">
        <p role="status" data-testid="reg-count">{fill(t(hasMore ? 'regCountMore' : 'regCount'), { count: rows.length })}</p>
        {hasMore && <Locked t={t} id="reg-load-more" className="quiet" lock={lockOf({ busy: busy || loadingMore })} onClick={loadMore}>{t('regLoadMore')}</Locked>}
      </div>
    </>;
  })();

  const textOf = (item) => `${registerName(locale, item.id)} ${t(`rgHelp_${keyOf(item.id)}`)}`;
  const matching = filterRegisters(REGISTERS, { role, query: registerQuery, textOf });
  // The register on screen stays in the list, so narrowing the list never swaps what the person is looking at.
  useEffect(() => {
    const next = registerToShow(matching, registerId);
    if (next !== null && next !== registerId) chooseRegister(next);
  }, [role, registerQuery, locale]); // eslint-disable-line react-hooks/exhaustive-deps
  const listed = matching.some((item) => item.id === registerId) ? matching : [...matching, register];
  const groups = REGISTER_GROUPS.map((group) => ({ group, items: listed.filter((item) => item.group === group) })).filter(({ items }) => items.length > 0);
  const withdrawAction = register.actions?.[0];

  return <div className="registers" data-testid="registers">
    <p className="results-notice" data-testid="reg-notice">{t('regNotice')}</p>
    <div className="form-grid reg-navigation">
      <label htmlFor="reg-role">{t('regRoleLabel')}
        <select id="reg-role" data-testid="reg-role" value={role} onChange={(event) => setRole(event.target.value)}>
          {ROLE_FILTERS.map((item) => <option key={item} value={item}>{t(`regRole_${item}`)}</option>)}
        </select>
      </label>
      <label htmlFor="reg-register-search" className="reg-search">{t('regSearchRegister')}
        <input id="reg-register-search" data-testid="reg-register-search" type="search" value={registerQuery} onChange={(event) => setRegisterQuery(event.target.value)} autoComplete="off" />
        <small className="field-help">{t('regSearchRegisterHelp')}</small>
      </label>
      <label htmlFor="reg-register">{t('regRegister')}
        <select id="reg-register" data-testid="reg-register" value={registerId} onChange={(event) => chooseRegister(event.target.value)}>
          {groups.map(({ group, items }) => <optgroup key={group} label={t(`rgGroup_${group}`)}>
            {items.map((item) => <option key={item.id} value={item.id}>{registerName(locale, item.id)}</option>)}
          </optgroup>)}
        </select>
      </label>
    </div>
    {matching.length === 0 && <p className="table-empty" role="status" data-testid="reg-no-match">{t('regSearchNoMatch')}</p>}
    {matching.length > 0 && <p className="field-help" data-testid="reg-register-help">{t(`rgHelp_${keyOf(register.id)}`)}</p>}
    {matching.length > 0 && provisionsOf(register.id).length > 0 && <p className="field-help" data-testid="reg-register-provisions">{t('regRegisterProvisions')}: {provisionsOf(register.id).map((item) => localizeProvision(locale, item)).join(', ')}</p>}
    {matching.length > 0 && <>
    {chooserTruncated && <p className="reg-problem" role="alert" data-testid="reg-chooser-truncated">{fill(t('regChooserTruncated'), { count: CHOOSER_PAGE_LIMIT * CHOOSER_MAX_PAGES })}</p>}
    {ready && canRead && targetPicker}
    {register.current && ready && canRead && target.ready && <label className="reg-inline reg-filter">
      <input type="checkbox" data-testid="reg-current-only" checked={currentOnly} onChange={(event) => setCurrentOnly(event.target.checked)} /> {t('regCurrentOnly')}
    </label>}
    <div className="reg-body" data-testid="reg-body" aria-live="polite">{bodyState}</div>
    {registerId === 'market-quantities' && ready && canRead && <QuantityImport t={t} locale={locale} api={api} canWrite={can('packaging:write')} busy={busy} onImported={() => { setRecordedTick((value) => value + 1); setExtraRows([]); setExtraCursor(undefined); reload(); }} />}

    {ready && recorded && <p className="sign-in-status ok" role="status" data-testid="reg-recorded">
      {registerId === 'claims-reviews' ? t('regRecordedAttestation') : t('regRecorded')}
      {recorded.id && recorded.version !== undefined && <> {fill(t('regDocRecordedId'), { id: shortId(recorded.id), version: recorded.version })}</>}
    </p>}

    {withdrawing && withdrawAction && <RegisterForm t={t} locale={locale} form={withdrawAction} values={withdrawValues} operators={operators} problem={problem}
      saving={saving} busy={busy} signedOut={!ready} missingTarget={false} idBase="withdrawal"
      title={fill(t('regWithdrawing'), { text: String(withdrawing.claimText || '').slice(0, 80) })} submitLabel={t('regWithdrawSave')} help={t('regWithdrawHelp')}
      onChange={(name, value) => setWithdrawValues((current) => ({ ...current, [name]: value }))} onSubmit={submitWithdrawal}
      correctingRow={null} onCancelCorrection={() => setWithdrawing(null)} />}
    {withdrawing && <button type="button" className="quiet" data-testid="reg-cancel-withdrawal" onClick={() => setWithdrawing(null)}>{t('regCancel')}</button>}

    {ready && !withdrawing && write && (mayWrite
      ? <RegisterForm t={t} locale={locale} form={write} values={values} operators={operators} choices={choices} problem={problem} saving={saving} busy={busy}
        signedOut={!ready} missingTarget={!target.ready} correctingRow={correcting} idBase={registerId}
        help={registerId === 'declaration' ? t(documentations.length > 0 ? 'regDocumentationIdHelp' : 'regDocumentationNone') : undefined}
        onChange={(name, value) => setValues((current) => ({ ...current, [name]: value }))} onSubmit={submit}
        onCancelCorrection={() => { setCorrecting(null); setValues(emptyValues(write?.fields || [])); }} />
      : <p className="field-help" data-testid="reg-read-only">{t('regReadOnly')} {fill(t('regReadOnlyNeeds'), { permission: permissionLabel(locale, write.permission) })}</p>)}
    {ready && write && <p className="field-help" data-testid="reg-append-only">{t('regAppendOnly')}</p>}
    {ready && canRead && documentSubject && <DocumentUpload locale={locale} api={api} subject={documentSubject} canUpload={can('evidence:upload')} signedOut={!ready} busy={busy}
      open={uploadOpen} onToggle={setUploadOpen} onUploaded={() => setRecordedTick((value) => value + 1)} />}
    </>}
  </div>;
}

// Kept for the test: the form values a register starts with.
export const initialValuesFor = (id) => emptyValues(REGISTER_BY_ID.get(id).write?.fields || []);
