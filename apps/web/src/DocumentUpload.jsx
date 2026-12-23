// SPDX-License-Identifier: Apache-2.0
//
// Upload of a document straight to a packaging or an economic operator (see `document-upload-logic.js`).
//
// Shown under a register that holds entries which cite a file. It is opened by the button beside the empty file chooser of the form and
// stays available when the list is not empty. The chosen file, the kind and the description are the only inputs; the subject is the
// packaging or operator already selected in the register, so nothing is typed twice.

import { useState } from 'react';
import { Locked, lockOf } from './Locked.jsx';
import { translate } from './i18n.js';
import { describeRefusal, shortId } from './registers-logic.js';
import {
  DOCUMENT_KIND_SUGGESTIONS, DOCUMENT_DESCRIPTION_MAX, buildDocumentForm, documentProblem, normaliseKind, uploadPath, uploadRefusalKey,
} from './document-upload-logic.js';

const fill = (text, values) => Object.entries(values).reduce((out, [key, value]) => out.replaceAll(`{${key}}`, String(value)), text);

export function DocumentUpload({ locale, api, subject, canUpload, signedOut, busy, onUploaded, open, onToggle }) {
  const t = (key) => translate(locale, key);
  const [kind, setKind] = useState('');
  const [description, setDescription] = useState('');
  const [expiresAt, setExpiresAt] = useState('');
  const [file, setFile] = useState(null);
  const [fileKey, setFileKey] = useState(0);
  const [saving, setSaving] = useState(false);
  const [problem, setProblem] = useState(null);
  const [stored, setStored] = useState(null);

  const missingSubject = !subject || !subject.id;
  const lock = lockOf({
    signedOut,
    permission: !signedOut && !canUpload ? 'evidence:upload' : null,
    precondition: missingSubject ? 'regLockNeedsTarget' : (!file ? 'docLockNeedsFile' : (kind === '' ? 'docLockNeedsKind' : null)),
    busy: busy || saving,
  });

  const submit = async () => {
    const found = documentProblem({ file, kind, description });
    if (found) { setProblem({ key: found }); return; }
    setSaving(true); setProblem(null); setStored(null);
    try {
      const result = await api(uploadPath(subject), { method: 'POST', body: buildDocumentForm({ kind, description, expiresAt, file }) });
      setStored(result);
      setFile(null); setFileKey((value) => value + 1); setDescription(''); setExpiresAt('');
      onUploaded?.(result);
    } catch (error) {
      const info = describeRefusal(error);
      setProblem({ key: uploadRefusalKey(info.code) || info.key, code: info.code, correlationId: info.correlationId });
    } finally { setSaving(false); }
  };

  return <details className="reg-upload" id="doc-upload" data-testid="doc-upload" open={open} onToggle={(event) => onToggle?.(event.currentTarget.open)}>
    <summary data-testid="doc-upload-summary">{t('docTitle')}</summary>
    <p className="field-help">{t(subject?.kind === 'operator' ? 'docHelpOperator' : 'docHelpPackaging')}</p>
    <div className="form-grid">
      <label htmlFor="doc-file">{t('docFile')}
        <input key={fileKey} id="doc-file" data-testid="doc-file" type="file" accept=".pdf,.png,.jpg,.jpeg,.txt,.csv" onChange={(event) => { setFile(event.target.files?.[0] || null); setProblem(null); }} />
        <small className="field-help">{t('docFileHelp')}</small>
      </label>
      <label htmlFor="doc-kind">{t('docKind')}
        <input id="doc-kind" data-testid="doc-kind" type="text" list="doc-kind-list" autoComplete="off" spellCheck={false} value={kind}
          onChange={(event) => { setKind(normaliseKind(event.target.value)); setProblem(null); }} />
        <datalist id="doc-kind-list">{DOCUMENT_KIND_SUGGESTIONS.map((item) => <option key={item} value={item} />)}</datalist>
        <small className="field-help">{t('docKindHelp')}</small>
      </label>
      <label htmlFor="doc-description">{t('docDescription')}
        <input id="doc-description" data-testid="doc-description" type="text" maxLength={DOCUMENT_DESCRIPTION_MAX} autoComplete="off" value={description} onChange={(event) => setDescription(event.target.value)} />
      </label>
      <label htmlFor="doc-expires">{t('docExpires')}
        <input id="doc-expires" data-testid="doc-expires" type="date" value={expiresAt} onChange={(event) => setExpiresAt(event.target.value)} />
      </label>
    </div>
    {problem && <p className="reg-problem" role="alert" data-testid="doc-problem">{t(problem.key)}
      {problem.code && <small> <code>{problem.code}</code></small>}{problem.correlationId && <small> · {t('supportReference')}: <code>{problem.correlationId}</code></small>}</p>}
    <div className="actions"><Locked t={t} id="doc-upload-save" lock={lock} onClick={submit}>{saving ? t('docUploading') : t('docUpload')}</Locked></div>
    {stored && <p className="sign-in-status ok" role="status" data-testid="doc-stored">{fill(t('docStored'), { id: shortId(stored.id), kind: stored.documentKind || '', version: stored.version ?? '' })}</p>}
  </details>;
}
