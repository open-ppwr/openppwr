// The two services of a background run, driven by a test the way the product runs them: the assessor computes and proposes, the verifier computes again and
// promotes. One `tick` is one pass of the assessor, or, when it has nothing to do, one pass of the verifier. A test that drives until `tick` returns nothing has
// seen the run through verification. The returned object is the assessor (its `state`, `planChunks`, `runChunk`, ...) with the verifier beside it.
import { createAssessor } from '../src/assessor.mjs';
import { createVerifier } from '../src/verifier.mjs';
import { freezeReviewSnapshot } from '../src/dossier-service.mjs';

const logger = (name) => (level, event, fields) => { if (level !== 'info') console.error(name, level, event, JSON.stringify(fields)); };

export function createRunServices({ assessorPool, verifierPool, freeze = freezeReviewSnapshot, verifierOptions = {}, ...assessorOptions }) {
  const assessor = createAssessor({ pool: assessorPool, heartbeatMs: 3_600_000, log: logger('ASSESSOR_LOG'), ...assessorOptions });
  const verifier = createVerifier({
    pool: verifierPool, freeze, heartbeatMs: 3_600_000, log: logger('VERIFIER_LOG'),
    ...(assessorOptions.selection ? { selection: assessorOptions.selection } : {}), ...(assessorOptions.verifySnapshots === undefined ? {} : { verifySnapshots: assessorOptions.verifySnapshots }), ...verifierOptions,
  });
  const tick = async (...args) => (await assessor.tick(...args)) ?? (await verifier.tick(...args));
  return { ...assessor, assessor, verifier, tick };
}
