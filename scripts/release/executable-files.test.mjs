import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

// Both files are started by path: the installer by an operator, the mirror check by the release workflow. Git on Windows
// does not take the executable mode from the disk, so a tree rebuilt there loses it without a word. It happened to
// v1.2.0 (the Docker Hub step stopped with "Permission denied") and, for the installer, to v1.1.1.
const EXECUTABLE = ['scripts/installer/openppwr-installer', 'scripts/release/verify-registry-mirror.sh'];
const root = fileURLToPath(new URL('../../', import.meta.url));

const notExecutable = (listing) => EXECUTABLE.filter((path) => !new RegExp(`^100755 [0-9a-f]+ 0\\t${path.replaceAll('.', '\\.')}$`, 'mu').test(listing));

test('the files that are started by path are executable in the repository', (context) => {
  const listed = spawnSync('git', ['ls-files', '-s', '--', ...EXECUTABLE], { cwd: root, encoding: 'utf8' });
  if (listed.status !== 0 || !listed.stdout.trim()) {
    context.skip('not a git checkout: an extracted archive carries no index to read');
    return;
  }
  assert.deepEqual(notExecutable(listed.stdout), []);
});

test('negative control: a file recorded without the mode is reported', () => {
  const hash = 'a'.repeat(40);
  assert.deepEqual(notExecutable(`100644 ${hash} 0\t${EXECUTABLE[0]}\n100755 ${hash} 0\t${EXECUTABLE[1]}\n`), [EXECUTABLE[0]]);
});
