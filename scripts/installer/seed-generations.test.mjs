// SPDX-License-Identifier: Apache-2.0
//
// The installer's demonstration seeding, tested against a stubbed server of each generation of the HTTP interface.
//
// The installer runs `docker` and `curl`; both are replaced here. It cannot assert business outcomes (the integration test next to this file
// does that against the real product), and does not try to; what it asserts is the shape no in-process test can see — that each route is
// called with the credential of the role that holds its permission, that no evidence is reviewed before the scan says clean, that a re-run
// replays instead of uploading again, that a scan verdict which never arrives ends in a bounded, reported refusal rather than a hang, and
// that the path follows the server: `/v2` against a 2.0.0 server, `/v1` against a 1.4.0 server, never one against the other.
// The JSON expressions the installer embeds are executed for real by the `docker` stub, against the same files the shell wrote.
//
//   node --test scripts/installer/seed-generations.test.mjs
//   (OPENPPWR_INSTALLER_TEST_SHELL=git on Windows, for a checkout WSL cannot read)

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { test } from 'node:test';

const INSTALLER = resolve('scripts/installer/openppwr-installer');

// ---------------------------------------------------------------------------------------------------
// Part two — the installer's own orchestration, with docker and curl replaced.
// ---------------------------------------------------------------------------------------------------

// `OPENPPWR_INSTALLER_TEST_SHELL=git` skips WSL, for a checkout WSL cannot read (a worktree outside the drive mounts).
// The same shell selection `validate-installer.mjs` makes, for the same reason: `wsl.exe` needs `-e` or it
// wraps the command in a second shell that eats the `$`-expansions the script depends on.
const wslPath = (path) => `/mnt/${path[0].toLowerCase()}/${path.slice(3).replaceAll('\\', '/')}`;
const windowsShell = process.platform !== 'win32'
  ? null
  // WSL is used only when it can read this checkout: a distribution without the Windows drive mounted (docker-desktop) answers `exit 0` and then
  // cannot open a single file of it.
  : process.env.OPENPPWR_INSTALLER_TEST_SHELL !== 'git' && spawnSync('wsl.exe', ['-e', 'test', '-r', wslPath(INSTALLER)], { encoding: 'utf8' }).status === 0
    ? { kind: 'wsl', executable: 'wsl.exe' }
    : { kind: 'git', executable: join(process.env.ProgramFiles ?? 'C:\\Program Files', 'Git', 'usr', 'bin', 'sh.exe') };

function shellPath(path) {
  if (process.platform !== 'win32') return path;
  const match = /^([A-Za-z]):[\\/](.*)$/u.exec(path);
  assert.ok(match, `cannot map Windows path: ${path}`);
  const prefix = windowsShell.kind === 'wsl' ? `/mnt/${match[1].toLowerCase()}` : `/${match[1].toLowerCase()}`;
  return `${prefix}/${match[2].replaceAll('\\', '/')}`;
}

function sh(script) {
  const args = ['-c', script];
  if (process.platform !== 'win32') return spawnSync('sh', args, { encoding: 'utf8' });
  return windowsShell.kind === 'wsl'
    ? spawnSync(windowsShell.executable, ['-e', 'sh', ...args], { encoding: 'utf8' })
    : spawnSync(windowsShell.executable, args, { encoding: 'utf8' });
}

// `docker` and `curl`, replaced.
//
// `docker` is not a mock of the JSON work: for `seed_read` it rewrites the container path back to the host
// directory and runs the installer's own expression through a real `node`, so an expression that is wrong
// fails this test rather than being asserted against a second copy of itself. For `seed_token` it answers
// with a distinguishable token per role, which is what lets the assertions below tell which credential each
// route was called with.
//
// `curl` records every invocation and answers from canned files. `sleep` is neutralised so the bounded
// five-minute wait is exercised in full without taking five minutes.
function stubs(root) {
  const dir = shellPath(root);
  return [
    `FIX='${dir}'`,
    'docker(){',
    '  args="$*"',
    '  script=""; mount=""; prev=""',
    '  for a in "$@"; do case "$prev" in -v) mount=$a;; -e) script=$a;; esac; prev=$a; done',
    '  case "$args" in',
    '    *"/state:ro"*)',
    '      case "$script" in',
    "        *evidence_contributor*) printf 'tok-contributor';;",
    "        *evidence_reviewer*) printf 'tok-reviewer';;",
    "        *compliance_manager*) printf 'tok-manager';;",
    "        *packaging_editor*) printf 'tok-editor';;",
    "        *tenant_admin*) printf 'tok-admin';;",
    '        *) return 1;;',
    '      esac',
    '      ;;',
    '    *"/seed:ro"*)',
    '      host=${mount%%:*}',
    '      rest=${mount#*:}; cpath=${rest%%:*}',
    '      rewritten=$(printf \'%s\' "$script" | sed "s|$cpath/|./|g")',
    '      ( cd "$host" && node -e "$rewritten" )',
    '      ;;',
    '    *) return 1;;',
    '  esac',
    '}',
    'sleep(){ :; }',
    // Git for Windows mounts NTFS without ACLs, so its `install -d -m` creates the directory and then exits 1 on the mode it cannot set. The
    // installer runs on Debian; only the directory matters to these tests, and no test asserts its mode.
    ...(windowsShell?.kind === 'git' ? ['install(){ for last; do :; done; mkdir -p "$last"; }'] : []),
    'curl(){',
    '  printf \'%s\\n\' "$*" >> "$FIX/argv.log"',
    '  logged=""; prev=""; for a in "$@"; do',
    '    case "$prev" in -H) case "$a" in @*) hf=${a#@}; logged="$logged -H $(cat "$hf")"; printf \'%s\\n\' "$(stat -c %a "$hf")" >> "$FIX/header-modes.log"; echo "$hf" >> "$FIX/header-files.log"; prev=$a; continue;; esac;; esac',
    '    logged="$logged $a"; prev=$a; done',
    '  printf \'%s\\n\' "${logged# }" >> "$FIX/curl.log"',
    '  out=""; prev=""',
    '  for a in "$@"; do case "$prev" in -o) out=$a;; esac; prev=$a; done',
    '  case "$*" in',
    '    */v2/version*) if [ "$(cat "$FIX/generation")" = 2 ]; then printf 200; else printf 404; fi; return 0;;',
    '    */rule-packages/demonstration-guide-rule-package.json*) body="$FIX/reply/guide.json";;',
    '    */v2/rule-packages*) body="$FIX/reply/rule-load.json";;',
    '    */evidence-requirements*) body="$FIX/reply/requirements.json";;',
    '    *requirementId=*) body="$FIX/reply/upload.json";;',
    '    *"/review"*) body="$FIX/reply/review.json";;',
    '    */v1/assessments/run*) body="$FIX/reply/assessment.json";;',
    '    */v2/assessment-runs/*) body="$FIX/reply/assessment.json";;',
    '    */v2/assessment-runs*) body="$FIX/reply/assessment-run.json";;',
    '    */assessments*) body="$FIX/reply/assessments.json";;',
    '    */gaps*) body="$FIX/reply/gaps.json";;',
    '    */evidence*)',
    '      n=$(cat "$FIX/polls"); n=$((n + 1)); printf \'%s\' "$n" > "$FIX/polls"',
    '      if [ -f "$FIX/reply/evidence-$n.json" ]; then body="$FIX/reply/evidence-$n.json";',
    '      else body="$FIX/reply/evidence-last.json"; fi',
    '      ;;',
    '    *) return 1;;',
    '  esac',
    '  [ -f "$body" ] || return 1',
    '  if [ -n "$out" ] && [ "$out" != /dev/null ]; then cat "$body" > "$out"; fi',
    '  return 0',
    '}',
  ].join('\n');
}

// The generation of the HTTP interface the stubbed server speaks. Every test below runs once against a 1.4.0
// server (only `/v1`) and once against a 2.0.0 server (`/v2`, which answers `/v1` with 410), because the
// installer chooses the path from the running server and must work in both directions of an upgrade.
let generation = 2;
const RUN_ROUTE = () => (generation === 2 ? '/v2/assessment-runs' : '/v1/assessments/run');
const assessmentReply = () => (generation === 2
  ? { id: 'run-1', status: 'succeeded', outcomeCounts: { PASS: 16, FAIL: 1, UNKNOWN: 1, NOT_APPLICABLE: 10 } }
  : { outcomes: { PASS: 16, FAIL: 1, UNKNOWN: 1, NOT_APPLICABLE: 10 } });

async function fixture(replies) {
  const root = await mkdtemp(join(tmpdir(), 'openppwr-seed-'));
  await mkdir(join(root, 'state'), { recursive: true });
  await mkdir(join(root, 'reply'), { recursive: true });
  await writeFile(join(root, 'polls'), '0');
  await writeFile(join(root, 'generation'), String(generation));
  await writeFile(join(root, 'reply', 'assessment-run.json'), JSON.stringify({ id: 'run-1', status: 'queued' }));
  await writeFile(join(root, 'curl.log'), '');
  await writeFile(join(root, 'argv.log'), '');
  await writeFile(join(root, 'header-modes.log'), '');
  await writeFile(join(root, 'header-files.log'), '');
  for (const [name, value] of Object.entries(replies)) {
    await writeFile(join(root, 'reply', name), typeof value === 'string' ? value : JSON.stringify(value));
  }
  return root;
}

function runSeeding(root) {
  return sh([
    `OPENPPWR_INSTALL_ROOT=${shellPath(root)}`,
    'OPENPPWR_INSTALLER_LIB=1',
    `. ${shellPath(INSTALLER)}`,
    stubs(root),
    'seed_review_readiness 31114 openppwr:test',
  ].join('\n'));
}

// The register examples of the demonstration (`seed-registers.mjs`) run after the catalogue import and before anything is assessed, inside the
// `api` container, with the token in the environment only. `compose` is replaced; the script itself is tested in scripts/acme.
for (const [speaks, exit] of [[2, 0], [2, 1], [1, 0]]) test(`bootstrap-acme seeds the registers after the import and before the rule (server speaks /v${speaks}, script exit ${exit})`, async () => {
  generation = speaks;
  const root = await fixture({ 'sample.json': '{}', 'import.json': '{}' });
  try {
    await writeFile(join(root, 'env'), 'OPENPPWR_IMAGE=openppwr:test\n');
    const run = sh([
      `OPENPPWR_INSTALL_ROOT=${shellPath(root)}`,
      'OPENPPWR_INSTALLER_LIB=1',
      `. ${shellPath(INSTALLER)}`,
      stubs(root),
      `ENV_FILE="$FIX/env"`,
      `compose(){ printf 'compose %s [token=%s]\\n' "$*" "$OPENPPWR_SEED_TOKEN" >> "$FIX/order.log"; return ${exit}; }`,
      'seed_guide_rule(){ echo rule >> "$FIX/order.log"; }',
      'seed_review_readiness(){ echo assessment >> "$FIX/order.log"; }',
      'web_curl(){ case "$*" in */v2/version*) curl "$@";; *) for a; do out=$a; done; echo "{}" > "$out";; esac; }',
      'curl_secret_header(){ case "$*" in *imports*) echo import >> "$FIX/order.log";; esac; return 0; }',
      'seed_demonstration response 31114',
      'printf "after=%s\\n" "${OPENPPWR_SEED_TOKEN:-unset}"',
    ].join('\n'));
    assert.equal(run.status, 0, `${run.stdout}${run.stderr}`);
    assert.match(run.stdout, /after=unset/u, 'the token stayed in the environment of the installer');
    const order = (await readFile(join(root, 'order.log'), 'utf8')).trim().split('\n').map((line) => line.split(' ')[0]);
    assert.deepEqual(order, speaks === 2 ? ['import', 'compose', 'rule', 'assessment'] : ['import', 'assessment'], run.stderr);
    if (speaks === 1) return;
    const call = (await readFile(join(root, 'order.log'), 'utf8')).split('\n')[1];
    assert.equal(call, 'compose exec -T -e OPENPPWR_SEED_TOKEN -e OPENPPWR_DEMO_SEED_CONFIRM=yes -e OPENPPWR_SEED_API_URL=http://127.0.0.1:3000 api /nodejs/bin/node scripts/acme/seed-registers.mjs [token=tok-manager]');
    assert.equal(/demonstration_registers=not_seeded reason=seed_script_failed/u.test(run.stderr), exit !== 0, run.stderr);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

// Two suppliers, one of them holding a second requirement, so "one upload per supplier" is a claim this
// fixture can actually falsify. The identifiers share no prefix, so a substring search over the recorded
// call cannot confuse one for another.
const REQUIREMENTS = {
  items: [
    { id: 'alpha', packaging_id: 'ACME-PKG-001', supplier_id: 'ACME-SUP-001', evidence_type: 'RECYCLED_CONTENT_DECLARATION' },
    { id: 'bravo', packaging_id: 'ACME-PKG-002', supplier_id: 'ACME-SUP-002', evidence_type: 'RECYCLED_CONTENT_DECLARATION' },
    { id: 'charlie', packaging_id: 'ACME-PKG-005', supplier_id: 'ACME-SUP-001', evidence_type: 'RECYCLED_CONTENT_DECLARATION' },
  ],
};
const TWO_OPEN_GAPS = {
  items: [
    { id: 'GAP-A', packaging_id: 'ACME-PKG-002', deduplication_key: 'minimum-recycled-content', status: 'open' },
    { id: 'GAP-B', packaging_id: 'ACME-PKG-006', deduplication_key: 'recycledContentPct', status: 'open' },
  ],
};

for (const speaks of [1, 2]) test(`the installer calls each route with the credential of the role that holds its permission (server speaks /v${speaks})`, async () => {
  generation = speaks;
  const root = await fixture({
    'requirements.json': REQUIREMENTS,
    'upload.json': { id: 'evidence-1', scanStatus: 'pending' },
    'review.json': { id: 'evidence-1', reviewStatus: 'accepted' },
    'evidence-1.json': { items: [] },
    // The scan is still pending on the first poll and clean on the second: the wait is exercised, not
    // short-circuited.
    'evidence-2.json': { items: [{ id: 'evidence-1', normalized_filename: 'openppwr-seed-ACME-SUP-001.txt', version: 1, scan_status: 'pending', review_status: 'pending' }] },
    'evidence-last.json': { items: [{ id: 'evidence-1', normalized_filename: 'openppwr-seed-ACME-SUP-001.txt', version: 1, scan_status: 'clean', review_status: 'pending' }] },
    'assessments.json': { items: [] },
    'assessment.json': assessmentReply(),
    'gaps.json': TWO_OPEN_GAPS,
  });
  try {
    const run = runSeeding(root);
    assert.equal(run.status, 0, `${run.stdout}${run.stderr}`);
    assert.match(run.stdout, /BOOTSTRAP_SEED_READY /u, `${run.stdout}${run.stderr}`);
    assert.match(run.stdout, /open_gaps=2/u);
    assert.match(run.stdout, /outcomes=PASS:16,FAIL:1,UNKNOWN:1,NOT_APPLICABLE:10/u);
    assert.match(run.stdout, /scan=clean/u);

    const calls = (await readFile(join(root, 'curl.log'), 'utf8')).trim().split('\n');
    const find = (needle) => calls.filter((line) => line.includes(needle));

    // One requirement per supplier, not one per requirement: two suppliers in the fixture, two uploads.
    assert.equal(find('requirementId=').length, 2, `uploads: ${calls.join(' | ')}`);
    assert.ok(find('requirementId=alpha').length === 1 && find('requirementId=bravo').length === 1,
      'the first requirement of each supplier must be the one used');
    assert.equal(find('requirementId=charlie').length, 0, 'a supplier must not be uploaded for twice');

    // The role each route is called as. This is the assertion the whole part exists for: a seeded state
    // produced under the wrong credential is a state the audit chain records against the wrong actor.
    for (const line of find(`/v${generation}/evidence-requirements`)) assert.match(line, /Bearer tok-contributor/u);
    for (const line of find('requirementId=')) assert.match(line, /Bearer tok-contributor/u);
    for (const line of find('/review')) assert.match(line, /Bearer tok-reviewer/u);
    for (const line of find(RUN_ROUTE())) assert.match(line, /Bearer tok-manager/u);
    for (const line of find(`/v${generation}/gaps`)) assert.match(line, /Bearer tok-manager/u);

    // The path follows the server: the probe is the first call, and no route of the other generation is called.
    // Against a 2.0.0 server a single `/v1` call would be answered with 410, against 1.4.0 a `/v2` call with 404.
    assert.match(calls[0], /\/v2\/version/u, 'the generation of the server was not probed first');
    const otherGeneration = generation === 2 ? '/v1/' : '/v2/';
    assert.deepEqual(calls.filter((line) => line.includes(otherGeneration) && !line.includes('/v2/version')), [], 'a route of the other generation was called');

    // Ordering: nothing is reviewed before a clean verdict exists. The review call must come after the
    // poll that first reported clean.
    const firstReview = calls.findIndex((line) => line.includes('/review'));
    const pollsBeforeReview = calls.slice(0, firstReview).filter((line) => line.includes(`/v${generation}/evidence`) && !line.includes('requirementId=')).length;
    assert.ok(firstReview > 0, 'no review was attempted at all');
    assert.ok(pollsBeforeReview >= 3, `review ran after only ${pollsBeforeReview} evidence reads; the scan wait was skipped`);

    // The uploads are declared as text/plain, which is what makes them pass content typing.
    for (const line of find('requirementId=')) assert.match(line, /type=text\/plain/u);

    // Nothing is left behind: the work directory held the declarations and the API responses.
    assert.ok(!existsSync(join(root, 'state', 'seed-work')), 'the seeding work directory was not removed');
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

for (const speaks of [1, 2]) test(`a re-run replays: evidence already uploaded and accepted is neither uploaded nor reviewed again (server speaks /v${speaks})`, async () => {
  generation = speaks;
  const held = {
    items: [
      { id: 'evidence-1', normalized_filename: 'openppwr-seed-ACME-SUP-001.txt', version: 1, scan_status: 'clean', review_status: 'accepted' },
      { id: 'evidence-2', normalized_filename: 'openppwr-seed-ACME-SUP-002.txt', version: 1, scan_status: 'clean', review_status: 'accepted' },
    ],
  };
  const root = await fixture({
    'requirements.json': REQUIREMENTS,
    'evidence-last.json': held,
    'assessments.json': { items: [{ id: 'assessment-1' }] },
    'gaps.json': TWO_OPEN_GAPS,
  });
  try {
    const run = runSeeding(root);
    assert.equal(run.status, 0, `${run.stdout}${run.stderr}`);
    assert.match(run.stdout, /BOOTSTRAP_SEED_READY /u);
    assert.match(run.stdout, /open_gaps=2/u);
    assert.match(run.stdout, /outcomes=replayed/u, 'a replay must not re-run the assessment');

    const calls = (await readFile(join(root, 'curl.log'), 'utf8')).trim().split('\n');
    assert.equal(calls.filter((line) => line.includes('requirementId=')).length, 0, 'a replay uploaded again');
    assert.equal(calls.filter((line) => line.includes('/review')).length, 0, 'a replay reviewed again');
    assert.equal(calls.filter((line) => line.includes(RUN_ROUTE())).length, 0, 'a replay ran the assessment again');
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

for (const speaks of [1, 2]) test(`a scan verdict that never arrives is bounded, reported, and never reviewed anyway (server speaks /v${speaks})`, async () => {
  generation = speaks;
  const root = await fixture({
    'requirements.json': REQUIREMENTS,
    'upload.json': { id: 'evidence-1', scanStatus: 'pending' },
    'evidence-1.json': { items: [] },
    'evidence-last.json': { items: [{ id: 'evidence-1', normalized_filename: 'openppwr-seed-ACME-SUP-001.txt', version: 1, scan_status: 'pending', review_status: 'pending' }] },
    'gaps.json': TWO_OPEN_GAPS,
  });
  try {
    const run = runSeeding(root);
    // Non-fatal by design: bootstrap cannot be run a second time, so a failure here must report and let the
    // deployment continue rather than dead-end it.
    assert.equal(run.status, 0, `${run.stdout}${run.stderr}`);
    assert.match(run.stderr, /BOOTSTRAP_WARN demonstration_state=catalogue_only reason=scan_not_clean_after_300s/u);
    assert.doesNotMatch(run.stdout, /BOOTSTRAP_SEED_READY/u);

    const calls = (await readFile(join(root, 'curl.log'), 'utf8')).trim().split('\n');
    assert.equal(calls.filter((line) => line.includes('/review')).length, 0,
      'evidence was reviewed without a clean scan verdict');
    assert.equal(calls.filter((line) => line.includes(RUN_ROUTE())).length, 0);
    // The wait really is bounded, and it really did wait: 60 attempts, and then it stopped.
    const polls = Number((await readFile(join(root, 'polls'), 'utf8')).trim());
    assert.equal(polls, 61, `expected 1 pre-upload read and 60 bounded polls, got ${polls}`);
    assert.ok(!existsSync(join(root, 'state', 'seed-work')), 'an abandoned attempt left its work directory behind');
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

// The probe every other call depends on: `/v2/version` answering 200 is a 2.0.0 server, anything else (404 from 1.4.0, a refused connection, a
// proxy error page) is treated as the older interface, so a server that cannot be read gets the older, not the newer, request.
for (const [label, curlBody, expected] of [
  ['a 2.0.0 server', "printf 200", '2'],
  ['a 1.4.0 server (404 on /v2)', "printf 404", '1'],
  ['a server that answers 410 on /v2', "printf 410", '1'],
  ['a server that does not answer', "printf 000; return 7", '1'],
]) {
  test(`the installer reads the generation of the server from /v2/version: ${label}`, async () => {
    const root = await mkdtemp(join(tmpdir(), 'openppwr-generation-'));
    try {
      const run = sh([
        `OPENPPWR_INSTALL_ROOT=${shellPath(root)}`,
        'OPENPPWR_INSTALLER_LIB=1',
        `. ${shellPath(INSTALLER)}`,
        `curl(){ ${curlBody}; }`,
        'api_generation 31114',
      ].join('\n'));
      assert.equal(run.status, 0, `${run.stdout}${run.stderr}`);
      assert.equal(run.stdout.trim(), expected);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
}

// 2.0.0 installs no rule and a run with no rule in force is refused, so the seeding loads the rule of the guide first, as the administrator,
// from the file the deployment serves (the evidence requirements only exist once it is loaded). Without the file or with the load refused it
// reports a catalogue-only demonstration and names the repair, and it never reaches the evidence step.
function runGuideRule(root) {
  return sh([
    `OPENPPWR_INSTALL_ROOT=${shellPath(root)}`,
    'OPENPPWR_INSTALLER_LIB=1',
    `. ${shellPath(INSTALLER)}`,
    stubs(root),
    'seed_guide_rule 31114 openppwr:test',
  ].join('\n'));
}

test('the guide rule is downloaded from the web service and loaded as the administrator, and the file is removed', async () => {
  generation = 2;
  const root = await fixture({ 'guide.json': { packageId: 'openppwr-demonstration-guide' }, 'rule-load.json': { imported: true } });
  try {
    const run = runGuideRule(root);
    assert.equal(run.status, 0, `${run.stdout}${run.stderr}`);
    assert.match(run.stdout, /BOOTSTRAP_SEED_RULE package=openppwr-demonstration-guide route=\/v2\/rule-packages/u);
    const calls = (await readFile(join(root, 'curl.log'), 'utf8')).trim().split('\n');
    assert.ok(calls[0].includes('/rule-packages/demonstration-guide-rule-package.json'), calls[0]);
    assert.ok(calls[1].includes('/v2/rule-packages') && calls[1].includes('Bearer tok-admin'), calls[1]);
    assert.ok(!existsSync(join(root, 'state', 'demonstration-guide-rule-package.json')), 'the downloaded rule file was left behind');
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('control: a rule that is not served, or a load that is refused, ends in a catalogue-only warning with the repair named', async () => {
  generation = 2;
  for (const [replies, reason] of [[{ 'rule-load.json': { imported: true } }, 'guide_rule_not_served'], [{ 'guide.json': { packageId: 'x' } }, 'guide_rule_refused']]) {
    const root = await fixture(replies);
    try {
      const run = runGuideRule(root);
      assert.equal(run.status, 1, `${run.stdout}${run.stderr}`);
      assert.match(run.stderr, new RegExp(`BOOTSTRAP_WARN demonstration_state=catalogue_only reason=${reason} repair=load-the-guide-rule-from-the-workbench`, 'u'));
      assert.doesNotMatch(run.stdout, /BOOTSTRAP_SEED_RULE/u);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  }
});

// S20b-10: a credential is never an argument of curl (visible in `ps` and /proc/<pid>/cmdline). Every authenticated call hands it over in a header file of mode 0600
// that is gone after the call. Measured on the argv the stub received (raw, before the stub expands the header file for the older assertions).
test('no credential is an argument of curl: the header goes through a file of mode 0600 that does not outlive the call', async () => {
  generation = 2;
  const root = await fixture({ 'guide.json': { packageId: 'openppwr-demonstration-guide' }, 'rule-load.json': { imported: true } });
  try {
    const run = runGuideRule(root);
    assert.equal(run.status, 0, `${run.stdout}${run.stderr}`);
    const argv = await readFile(join(root, 'argv.log'), 'utf8');
    assert.ok(argv.includes('/v2/rule-packages'), 'positive control: the authenticated call was made');
    assert.ok(!/tok-|Bearer|authorization:/iu.test(argv), `a credential is in the argument list:\n${argv}`);
    const modes = (await readFile(join(root, 'header-modes.log'), 'utf8')).trim().split('\n').filter(Boolean);
    assert.ok(modes.length >= 1, 'positive control: the header file was read by the stub'); if (process.platform !== 'win32') assert.ok(modes.every((m) => m === '600'), `header file modes: ${modes.join(',')}`); // NTFS reports 644 for every file; the mode is measured on Linux (the installer test shell of the release run)
    for (const file of (await readFile(join(root, 'header-files.log'), 'utf8')).trim().split('\n').filter(Boolean)) assert.ok(!existsSync(file), `header file left behind: ${file}`);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('control: a credential in a curl argument is what the check above catches, and no call of the installer carries one', async () => {
  const source = await readFile(INSTALLER, 'utf8');
  const offending = (text) => text.split('\n').filter((line) => /-H\s+"?(?:Authorization|x-openppwr-bootstrap-token):/iu.test(line) && !/^\s*#/u.test(line));
  assert.deepEqual(offending(source), [], 'a call of the installer puts a credential in the arguments of curl');
  assert.equal(offending(source + '\n  curl -H "Authorization: Bearer $x" http://x').length, 1, 'the check must see a planted credential');
});
