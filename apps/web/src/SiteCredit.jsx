// SPDX-License-Identifier: Apache-2.0
//
// The credit line of the footer of every surface: who develops the product. The words are the same in every language and are not translated
// (decision D-AI-112), so they are a constant here and not an entry of the dictionaries. A plain link: no logo, no script, and no request to
// another server until the link is followed.

export const CREDIT_TEXT = 'Developed by Attentus sp. z o.o.';
export const CREDIT_URL = 'https://attentus.pl/en/';

export function SiteCredit() {
  return <p className="site-credit" lang="en"><a href={CREDIT_URL} rel="noopener">{CREDIT_TEXT}</a></p>;
}
