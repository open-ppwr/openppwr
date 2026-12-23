// SPDX-License-Identifier: Apache-2.0
//
// The status of each edition of OpenPPWR, in one place.
//
// The home page, the product-family list, the pricing page, the roadmap, the page metadata and the documentation all name an
// edition together with its status. Each used to carry its own copy of the word, and the copies drifted: Community stayed "Beta" for
// four stable releases. A status is now a key here, a label in `STATUS_LABELS`, and nothing else. `test/edition-status.test.mjs`
// reads every text of the site in the three languages and fails when an edition is named with any other status.
//
// What each status means is published on the roadmap. No date, price or service level belongs here.

export const EDITIONS = Object.freeze(['community', 'cloud', 'connect', 'regulatory', 'enterprise', 'services']);

export const EDITION_STATUS = Object.freeze({
  community: 'available', // stable releases 1.0.0, 1.1.1, 1.2.0, 1.3.0 and 1.4.0; public repository and image
  cloud: 'planned', // no code, no customer installation and no onboarding process
  connect: 'earlyAccess', // a SAP connector exists as private code, checked in a laboratory on synthetic data; never run on a live SAP system or at a customer
  regulatory: 'awaitingLegalReview', // a maintained pack does not exist until a named legal review has taken place
  enterprise: 'planned', // no code
  services: 'available',
});

export const STATUS_LABELS = Object.freeze({
  en: { available: 'Available', earlyAccess: 'Early access', planned: 'Planned', awaitingLegalReview: 'Awaiting legal review', preview: 'Preview' },
  pl: { available: 'Dostępne', earlyAccess: 'Wczesny dostęp', planned: 'Planowane', awaitingLegalReview: 'Czeka na przegląd prawny', preview: 'Preview' },
  de: { available: 'Verfügbar', earlyAccess: 'Früher Zugang', planned: 'Geplant', awaitingLegalReview: 'Wartet auf rechtliche Prüfung', preview: 'Vorschau' },
});

export const editionStatus = (edition) => EDITION_STATUS[edition];
export const editionLabel = (locale, edition) => STATUS_LABELS[locale]?.[EDITION_STATUS[edition]] ?? STATUS_LABELS.en[EDITION_STATUS[edition]];
