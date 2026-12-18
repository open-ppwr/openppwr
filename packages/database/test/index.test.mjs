// The unit tests this package did not have.
//
// `packages/database` shipped with `build`, `lint`, `typecheck` and `test:integration` and no `test:unit`.
// The aggregate scripts use `--if-present`, so a workspace with no unit tests does not fail the gate — it
// is skipped, silently, and a package holding the credential hashing, the deadline parsing and the token
// hashing had none. That is the trap: a missing test suite is invisible, not red.
//
// Everything here runs without a database. The integration tests already own the parts that need one; what
// was missing is the pure functions, and those are the ones whose contracts are easiest to break by
// accident and hardest to notice.

import assert from 'node:assert/strict';
import test from 'node:test';

import { SESSION_TTL_MS, createPool, databaseDeadlines, hashPassword, tokenHash, verifyPassword } from '../src/index.mjs';
import { migrationConnectTimeoutMs } from '../src/migrate.mjs';

test('a token hash is deterministic, full length, and different for different tokens', () => {
  const hash = tokenHash('operator-token');
  assert.match(hash, /^[a-f0-9]{64}$/u, 'a truncated hash is a smaller search space, silently');
  assert.equal(hash, tokenHash('operator-token'));
  assert.notEqual(hash, tokenHash('operator-token '), 'a trailing space is a different credential');
  assert.notEqual(hash, tokenHash('Operator-token'));
});

test('the token hash does not contain the token', () => {
  // Obvious, and worth pinning: a hash that carried its input would put credentials in every row that
  // stores one, and nothing else in this package would notice.
  assert.doesNotMatch(tokenHash('secret-credential'), /secret-credential/u);
});

test('two hashes of one password differ, because the salt differs', () => {
  const first = hashPassword('correct horse battery staple');
  const second = hashPassword('correct horse battery staple');
  assert.notEqual(first.passwordSalt, second.passwordSalt);
  assert.notEqual(first.passwordHash, second.passwordHash, 'equal hashes would mean the salt is not reaching the derivation');
  assert.match(first.passwordSalt, /^[a-f0-9]{32}$/u);
});

test('a password verifies against its own hash and salt, and against nothing else', () => {
  const { passwordHash, passwordSalt } = hashPassword('correct horse battery staple');
  assert.equal(verifyPassword('correct horse battery staple', passwordHash, passwordSalt), true);
  assert.equal(verifyPassword('correct horse battery stapl', passwordHash, passwordSalt), false);
  assert.equal(verifyPassword('correct horse battery staple', passwordHash, 'ff'.repeat(16)), false, 'the wrong salt must not verify');
  assert.equal(verifyPassword('correct horse battery staple', hashPassword('other').passwordHash, passwordSalt), false);
});

test('a malformed stored hash is a mismatch, not an exception', () => {
  // Stated in the source as the property: a length mismatch is reported as a mismatch rather than thrown,
  // so a corrupted row cannot be told apart from a wrong password by the shape of the failure.
  const { passwordSalt } = hashPassword('password');
  assert.equal(verifyPassword('password', 'deadbeef', passwordSalt), false);
  assert.equal(verifyPassword('password', '', passwordSalt), false);
  assert.equal(verifyPassword('', 'deadbeef', passwordSalt), false);
  assert.equal(verifyPassword('password', 'deadbeef', ''), false);
  assert.equal(verifyPassword(undefined, undefined, undefined), false);
});

test('a deadline that is absent is unbounded, and reported as null rather than as zero', () => {
  assert.deepEqual(databaseDeadlines({}), { checkoutMs: null, interactiveStatementMs: null, extendedStatementMs: null });
  assert.deepEqual(databaseDeadlines({ OPENPPWR_DB_CHECKOUT_TIMEOUT_MS: '   ' }).checkoutMs, null);
});

test('a deadline that is present is read, whitespace and all', () => {
  const deadlines = databaseDeadlines({
    OPENPPWR_DB_CHECKOUT_TIMEOUT_MS: '5000',
    OPENPPWR_DB_INTERACTIVE_STATEMENT_TIMEOUT_MS: ' 2500 ',
    OPENPPWR_DB_EXTENDED_STATEMENT_TIMEOUT_MS: '60000',
  });
  assert.deepEqual(deadlines, { checkoutMs: 5000, interactiveStatementMs: 2500, extendedStatementMs: 60_000 });
  assert.equal(Object.isFrozen(deadlines), true, 'a caller must not be able to raise its own deadline after the fact');
});

test('a deadline written the way a person writes one is refused, not ignored', () => {
  // The reason this refuses instead of falling back: a deadline silently discarded because it was written
  // `30s` is worse than no deadline, because the operator believes they have one.
  for (const raw of ['30s', '2.5', '0', '-1', 'none', '1_000', 'Infinity']) {
    assert.throws(
      () => databaseDeadlines({ OPENPPWR_DB_INTERACTIVE_STATEMENT_TIMEOUT_MS: raw }),
      (error) => error.message.includes('OPENPPWR_DB_INTERACTIVE_STATEMENT_TIMEOUT_MS') && error.message.includes(JSON.stringify(raw)),
      `accepted ${raw}`,
    );
  }
  // `1e3` is accepted, and that is correct rather than an oversight: it is a positive whole number of
  // milliseconds, spelled unusually. The refusal targets values that would be silently misread, not values
  // that are merely written in a form a person would not choose.
  assert.equal(databaseDeadlines({ OPENPPWR_DB_INTERACTIVE_STATEMENT_TIMEOUT_MS: '1e3' }).interactiveStatementMs, 1000);
});

test('the migration connect timeout has a default, unlike the statement deadlines', () => {
  // Deliberately different: a migration may hold a lock or build an index for a long time, so there is no
  // statement timeout at all — but a connection that never opens is a hang with no remedy.
  assert.equal(migrationConnectTimeoutMs({}), 30_000);
  assert.equal(migrationConnectTimeoutMs({ OPENPPWR_DB_CONNECT_TIMEOUT_MS: '' }), 30_000);
  assert.equal(migrationConnectTimeoutMs({ OPENPPWR_DB_CONNECT_TIMEOUT_MS: '5000' }), 5000);
  assert.throws(() => migrationConnectTimeoutMs({ OPENPPWR_DB_CONNECT_TIMEOUT_MS: '30s' }), /positive whole number/u);
  assert.throws(() => migrationConnectTimeoutMs({ OPENPPWR_DB_CONNECT_TIMEOUT_MS: '0' }), /positive whole number/u);
});

test('the session lifetime is twelve hours, stated in milliseconds', () => {
  assert.equal(SESSION_TTL_MS, 12 * 60 * 60 * 1000);
});

test('an error on an idle pooled client is reported by the pool handler, not thrown as an uncaught exception', async (t) => {
  // Without a listener, `pool.emit('error', ...)` throws — which is what an idle-client failure (database
  // restart, SQLSTATE 57P01) did to the process. `createPool` opens no connection until the first query, so
  // this needs no database.
  const lines = [];
  t.mock.method(console, 'error', (line) => { lines.push(String(line)); });
  const pool = createPool('postgres://reader:never-logged@db.internal.example:5432/openppwr');
  t.after(() => pool.end());
  assert.ok(pool.listenerCount('error') >= 1, 'the pool must have an error listener');
  const failure = Object.assign(new Error('terminating connection due to administrator command (host db.internal.example, role reader)'), { code: '57P01' });
  assert.doesNotThrow(() => pool.emit('error', failure, {}));
  assert.equal(lines.length, 1);
  assert.deepEqual(JSON.parse(lines[0]), { level: 'warn', event: 'database_pool_idle_client_error', code: '57P01' });
  for (const secret of ['db.internal.example', 'reader', 'never-logged', 'terminating connection']) {
    assert.ok(!lines[0].includes(secret), `the log line must not carry "${secret}"`);
  }
});

test('an idle-client error without a usable SQLSTATE is reported with a closed code', async (t) => {
  const lines = [];
  t.mock.method(console, 'error', (line) => { lines.push(String(line)); });
  const pool = createPool('postgres://reader:x@127.0.0.1:1/openppwr');
  t.after(() => pool.end());
  pool.emit('error', new Error('socket hang up'), {});
  pool.emit('error', Object.assign(new Error('x'), { code: 'not a code with spaces and /slashes' }), {});
  assert.deepEqual(lines.map((line) => JSON.parse(line).code), ['UNKNOWN', 'UNKNOWN']);
});
