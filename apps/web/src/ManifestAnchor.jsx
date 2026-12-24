// SPDX-License-Identifier: Apache-2.0
//
// The fingerprint of the checksum manifest of a dossier, shown where the archive is downloaded. Whoever receives the archive can compare it with
// a fingerprint kept apart from the archive: the file alone cannot prove where it came from, because whoever changes it can change the
// fingerprint inside it too. Nothing here says that anything complies with a regulation.
import React, { useState } from 'react';
import { verifyCommand } from './manifest-anchor-logic.js';

export function ManifestAnchor({ t, anchor }) {
  const [copied, setCopied] = useState(false);
  if (!anchor || !anchor.manifestSha256) return null;
  const copy = async () => {
    try { await navigator.clipboard.writeText(anchor.manifestSha256); setCopied(true); } catch { setCopied(false); }
  };
  return (
    <section className="manifest-anchor" data-testid="manifest-anchor" aria-labelledby="manifest-anchor-title">
      <h3 id="manifest-anchor-title">{t('manifestTitle')}</h3>
      <p>{t('manifestPurpose')}</p>
      <p><code data-testid="manifest-sha256">{anchor.manifestSha256}</code>{' '}
        <button type="button" className="quiet" data-testid="manifest-copy" onClick={copy}>{copied ? t('manifestCopied') : t('manifestCopy')}</button></p>
      <p className="field-help">{t('manifestKeepApart')}</p>
      <details><summary>{t('manifestCheckTitle')}</summary><pre data-testid="manifest-command">{verifyCommand(anchor)}</pre></details>
    </section>
  );
}
